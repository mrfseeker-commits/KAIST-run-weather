// CPU-side input and output for YuNet 2023mar and SFace 2021dec.
// The host owns the two ONNX sessions. No storage, network or DOM access.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
// OpenCV rounds half-integers to the nearest even integer.
const nearest = x => {
  const r=Math.round(x);
  return r-x===.5 && (r&1) ? r-1 : r;
};
const unit = xs => {
  const length = Math.hypot(...xs);
  if (!(length > 1e-8 && Number.isFinite(length))) throw Error("얼굴 특징을 읽지 못했습니다.");
  return Array.from(xs, x => x / length);
};
function dispose(results) {
  for (const tensor of Object.values(results)) tensor.dispose?.();
}

// Bilinear resize, zero-padded on the bottom and right, plain float BGR CHW.
function resize(pixels, scale, w, h, pw, ph) {
  const {data, width, height} = pixels;
  const area = pw * ph, image = new Float32Array(area * 3);
  const xs = new Int32Array(w), fx = new Uint16Array(w);
  for (let x = 0; x < w; x++) {
    const sx = clamp(Math.fround((x + .5) / scale - .5), 0, width - 1);
    xs[x] = Math.min(width - 2, Math.floor(sx));
    fx[x] = nearest((sx - xs[x])*2048);
  }
  for (let y = 0; y < h; y++) {
    const sy = Math.fround((y + .5) / scale - .5);
    const iy = Math.floor(sy), v = nearest((sy-iy)*2048);
    const y0 = clamp(iy,0,height-1), y1 = clamp(iy+1,0,height-1);
    for (let x = 0; x < w; x++) {
      const u = fx[x], pos = y * pw + x;
      const s = 4 * (y0 * width + xs[x]), t = 4 * (y1 * width + xs[x]);
      for (let c = 0; c < 3; c++) {
        // Match the 11-bit fixed-point weights in OpenCV INTER_LINEAR.
        const top = (data[s+c] * (2048-u) + data[s+c+4] * u) >> 4;
        const bot = (data[t+c] * (2048-u) + data[t+c+4] * u) >> 4;
        image[(2-c)*area + pos] = (((top*(2048-v))>>16) + ((bot*v)>>16) + 2)>>2;
      }
    }
  }
  return image;
}

// CLAHE of luma only. Match the 12 x 12 tiles of the desktop enhancer.
function contrast(image, w, h, pw, area) {
  const padded = w % 12 || h % 12;
  const tw = Math.floor(w/12) + (padded ? 1 : 0);
  const th = Math.floor(h/12) + (padded ? 1 : 0);
  const clip = Math.max(1, Math.floor(2.6 * tw * th / 256));
  const rate = Math.fround(255 / (tw*th));
  const lut = new Int32Array(144*256);
  const luma = new Uint8Array(area);
  for (let y=0; y<h; y++) for (let i=y*pw; i<y*pw+w; i++) {
    luma[i] = (image[i]*1868 + image[i+area]*9617 + image[i+2*area]*4899 + 8192) >> 14;
  }
  for (let y=0; y<th*12; y++) {
    const row = (y<h ? y : 2*h-y-2) * pw, tile = Math.floor(y/th)*12;
    for (let x=0; x<tw*12; x++) {
      const idx = row + (x<w ? x : 2*w-x-2);
      lut[(tile+Math.floor(x/tw))*256 + luma[idx]]++;
    }
  }
  for (let i=0; i<lut.length; i+=256) {
    let excess = 0, sum = 0;
    for (let j=i; j<i+256; j++) {
      if (lut[j]>clip) { excess += lut[j]-clip; lut[j] = clip; }
    }
    const add = excess >> 8, remainder = excess % 256;
    const step = Math.floor(256 / remainder);
    for (let j=0; j<remainder; j++) lut[i + step*j]++;
    for (let j=i; j<i+256; j++) {
      sum += lut[j] + add;
      lut[j] = nearest(Math.fround(sum * rate));
    }
  }
  for (let y=0; y<h; y++) {
    const ty = y/th-.5, iy = Math.floor(ty), v = ty-iy;
    const t = Math.max(0, iy)*12*256, b = Math.min(11, iy+1)*12*256;
    for (let x=0; x<w; x++) {
      const i = y*pw+x, src = luma[i];
      const tx = x/tw-.5, ix = Math.floor(tx), u = tx-ix;
      const l = Math.max(0, ix)*256+src, r = Math.min(11, ix+1)*256+src;
      const hi = lut[t+l]*(1-u) + lut[t+r]*u;
      const lo = lut[b+l]*(1-u) + lut[b+r]*u;
      const y2 = nearest(Math.fround(hi*(1-v)+lo*v));
      const cb = clamp(((image[i]-src)*9241+8192)>>14,-128,127);
      const cr = clamp(((image[i+2*area]-src)*11682+8192)>>14,-128,127);
      image[i] = clamp(y2+((cb*29049+8192)>>14),0,255);
      image[i+area] = clamp(y2+((-cb*5636-cr*11698+8192)>>14),0,255);
      image[i+2*area] = clamp(y2+((cr*22987+8192)>>14),0,255);
    }
  }
}
function overlap(a,b) {
  const dx = Math.min(a[0]+a[2], b[0]+b[2])-Math.max(a[0],b[0]);
  const dy = Math.min(a[1]+a[3], b[1]+b[3])-Math.max(a[1],b[1]);
  if (dx<=0 || dy<=0) return 0;
  return dx*dy / (a[2]*a[3]+b[2]*b[3]-dx*dy);
}
function decode(outputs, pw, ph, scale) {
  const candidates = [];
  for (const stride of [8,16,32]) {
    const cls = outputs['cls_'+stride].data, obj = outputs['obj_'+stride].data;
    const rect = outputs['bbox_'+stride].data, points = outputs['kps_'+stride].data;
    const cols = pw / stride, n = cols * (ph / stride);
    if (cls.length!==n || obj.length!==n || rect.length!==4*n || points.length!==10*n)
      throw Error("얼굴 검출 모델의 출력 크기가 맞지 않습니다.");
    for (let i=0; i<n; i++) {
      const score = Math.sqrt(clamp(cls[i],0,1) * clamp(obj[i],0,1));
      if (!(score>=.63)) continue;
      const x=i%cols, y=Math.floor(i/cols), s=stride/scale;
      const cx=(x+rect[4*i])*s, cy=(y+rect[4*i+1])*s;
      const w=Math.exp(rect[4*i+2])*s, h=Math.exp(rect[4*i+3])*s;
      const face=[cx-.5*w,cy-.5*h,w,h];
      for (let j=0; j<10; j++) face.push(((j%2 ? y : x) + points[10*i+j])*s);
      face.push(score);
      if (face.every(Number.isFinite)) candidates.push(face);
    }
  }
  const kept = [];
  for (const face of candidates.sort((a,b)=>b[14]-a[14]).slice(0,5000))
    if (!kept.some(a=>overlap(a,face)>.3)) kept.push(face);
  return kept.filter(a=>a[2]>=14 && a[3]>=18);
}
async function find(ort, det, pixels, scale, boost) {
  const w=nearest(pixels.width*scale), h=nearest(pixels.height*scale);
  const pw=Math.ceil(w/32)*32, ph=Math.ceil(h/32)*32;
  const img = resize(pixels,scale,w,h,pw,ph);
  if (boost) contrast(img,w,h,pw,pw*ph);
  const input = new ort.Tensor('float32',img,[1,3,ph,pw]);
  let out;
  try {
    out = await det.run({input});
    return decode(out,pw,ph,scale);
  } finally { input.dispose?.(); if (out) dispose(out); }
}
const centerX = f => f[0]+f[2]*.5;
const centerY = f => f[1]+f[3]*.5;
function merge(all) {
  const groups = [];
  for (const face of all.sort((a,b)=>b[14]-a[14])) {
    const group=groups.find(([f])=>Math.hypot(centerX(f)-centerX(face),centerY(f)-centerY(face)) < .35*(f[2]+face[2]));
    if (group) group.push(face); else groups.push([face]);
  }
  return groups.filter(([a,b])=>a[14]>=.77 || (b && a[14]>=.68))
    .map(group=>group[0].slice(0,14).map((_,j)=>group.reduce((s,f)=>s+f[j],0)/group.length))
    .sort((a,b)=>centerX(a)-centerX(b));
}

// Least-squares similarity fit to the five OpenCV SFace landmarks.
// Sample the original image directly into unnormalized 112 x 112 RGB planes.
const target = [38.2946,51.6963,73.5318,51.5014,56.0252,71.7366,41.5493,92.3655,70.7299,92.2041];
function aligned({data, width:w, height:h}, f) {
  let x0=0,y0=0,u0=0,v0=0;
  for (let j=0;j<10;j+=2) {
    x0+=f[j+4]/5; y0+=f[j+5]/5; u0+=target[j]/5; v0+=target[j+1]/5;
  }
  let a=0,b=0,z=0;
  for (let j=0;j<10;j+=2) {
    const x=f[4+j]-x0, y=f[5+j]-y0, u=target[j]-u0, v=target[j+1]-v0;
    a+=x*u+y*v; b+=x*v-y*u; z+=x*x+y*y;
  }
  const k=z/(a*a+b*b);
  if (!Number.isFinite(k) || k<=0) return null;
  a*=k; b*=k;
  const plane=112*112, tile=new Float32Array(plane*3);
  for (let v=0;v<112;v++) for (let u=0;u<112;u++) {
    const x=Math.round((x0+a*(u-u0)+b*(v-v0))*32)/32;
    const y=Math.round((y0-b*(u-u0)+a*(v-v0))*32)/32;
    const ix=Math.floor(x), iy=Math.floor(y), fx=x-ix, fy=y-iy;
    const p=(iy*w+ix)*4;
    for (let c=0;c<3;c++) {
      const q=p+c, r=q+4*w;
      const tl=(ix>=0 && ix<w && iy>=0 && iy<h) ? data[q] : 0;
      const tr=(ix>=-1 && ix<w-1 && iy>=0 && iy<h) ? data[q+4] : 0;
      const bl=(ix>=0 && ix<w && iy>=-1 && iy<h-1) ? data[r] : 0;
      const br=(ix>=-1 && ix<w-1 && iy>=-1 && iy<h-1) ? data[r+4] : 0;
      tile[c*plane+v*112+u]=Math.round((tl*(1-fx)+tr*fx)*(1-fy)+(bl*(1-fx)+br*fx)*fy);
    }
  }
  return tile;
}
async function embed(ort, rec, tile) {
  const data = new ort.Tensor('float32',tile,[1,3,112,112]);
  let out;
  try {
    out=await rec.run({data});
    if (out.fc1.data.length!==128) throw Error("얼굴 비교 모델의 출력 크기가 맞지 않습니다.");
    return unit(out.fc1.data);
  } finally { data.dispose?.(); if (out) dispose(out); }
}
export async function detectFaces(ort, detSession, recSession, pixels, progress=()=>{}) {
  const {width:w,height:h,data}=pixels;
  if (!Number.isInteger(w) || !Number.isInteger(h) || data.length!==4*w*h) throw Error("사진 크기를 확인해 주세요.");
  progress(0);
  if (w<14 || h<18) {progress(1); return [];}
  // Bound peak tensor sizes on tall mobile camera frames.
  const limit=Math.min(4800/h, Math.sqrt(4040000/(w*h)));
  const scales=[Math.min(1,1350/w,limit),Math.min(2,2320/w,limit),Math.min(1.5,1990/w,limit)];
  const all=[];
  for (let i=0;i<3;i++) {
    if (Math.min(w,h)*scales[i]>=14 && (i!==1 || scales[1]!==scales[0]))
      all.push(...await find(ort,detSession,pixels,scales[i],i===2));
    progress((i+1)*.2);
  }
  const faces=merge(all), result=[];
  for (let i=0;i<faces.length;i++) {
    const f=faces[i], tile=aligned(pixels,f);
    if (!tile) continue;
    const v=await embed(ort,recSession,tile);
    for (let j=0; j<tile.length; j+=112) tile.subarray(j,j+112).reverse();
    const flip=await embed(ort,recSession,tile);
    const vec=unit(v.map((x,j)=>x+flip[j]));
    const x=clamp(Math.round(f[0]),0,w-1), y=clamp(Math.round(f[1]),0,h-1);
    const box=[x,y,clamp(Math.round(f[0]+f[2])-x,1,w-x),clamp(Math.round(f[1]+f[3])-y,1,h-y)];
    result.push({box,vec});
    if (i+1<faces.length) progress(.6+.4*(i+1)/faces.length);
  }
  progress(1);
  return result;
}

// Cosine against each member's best normalized reference. Reject uncertain
// names and keep only the strongest face when two slots claim the same name.
export function matchFaces(faces,gallery) {
  const {threshold=.45,margin=.07,references={}}=gallery;
  const members=Object.entries(references), used=new Set(), names=Array(faces.length).fill('');
  const sorted=faces.map(({vec},i)=>{
    let best=-Infinity, second=-Infinity, name='';
    for (const [member,refs] of members) {
      let score=-Infinity;
      for (const ref of refs) {
        let dot=0;
        for (let j=0;j<128;j++) dot+=vec[j]*ref[j];
        if (dot>score) score=dot;
      }
      if (score>best) {second=best; best=score; name=member;}
      else if (score>second) second=score;
    }
    return {i,best,second,name};
  }).sort((a,b)=>b.best-a.best);
  for (const {i,best,second,name} of sorted) {
    if (name && best>=threshold && best-second>=margin && !used.has(name)) {
      used.add(name); names[i]=name;
    }
  }
  return names;
}
