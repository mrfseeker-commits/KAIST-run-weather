// Supplementary pictures never enter the face detector or persistent storage.
const jpegHeader='data:image/jpeg;base64,';
const limit=4,maxChars=1100000;
const element=tag=>document.createElement(tag);

async function picture(file){
  if(!file.size||file.type&& !/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type))throw Error();
  const canvas=element('canvas');
  const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
  try{
    // Re-encode pixels only, without source metadata or a file name.
    for(const [edge,quality] of [[1600,.88],[1600,.76],[1280,.76],[1024,.67]]){
      const scale=Math.min(1,edge/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
      if(!blob||blob.size>maxChars*3/4)continue;
      const url=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=reader.onabort=()=>reject(Error());
        reader.readAsDataURL(blob);
      });
      if(url.startsWith(jpegHeader+'/9j/')&&url.length-jpegHeader.length<=maxChars)return url.slice(jpegHeader.length);
    }
    throw Error();
  }finally{bitmap.close();canvas.width=canvas.height=1}
}

export function createAlbum({onChange,notice}){
  const $=id=>document.getElementById(id);
  const panel=$('supplementary'),picker=$('extraLibrary'),add=$('addPhotos');
  const list=$('extraList'),preview=$('extraPreview'),status=$('extraStatus');
  let pending=false,blocked=false,generation=0;
  const photos=[];
  function show(text='',problem=false){
    status.className=problem?'error':'';
    status.textContent=text;
  }
  function controls(){
    add.disabled=pending||blocked||photos.length>=limit;
    picker.disabled=add.disabled;
    list.querySelectorAll('button').forEach(button=>{
      button.disabled=pending||blocked||button.dataset.edge==='true';
    });
  }
  function draw(){
    list.replaceChildren();preview.replaceChildren();
    $('extraCount').textContent=photos.length+' / '+limit+'장';
    photos.forEach((data,i)=>{
      const label='보조 사진 '+(i+1),row=element('div'),num=element('span'),img=element('img');
      num.textContent=String(i+1);
      img.src=jpegHeader+data;img.alt=label;
      row.append(num,img);
      preview.append(img.cloneNode());
      function control(text,verb,delta){
        const button=element('button'),to=i+delta;
        button.textContent=text;button.className=delta?'light':'danger';
        button.setAttribute('aria-label',label+' '+verb);
        button.dataset.edge=String(to<0||to>=photos.length);
        button.onclick=()=>{
          if(button.disabled||!row.isConnected)return;
          if(delta)[photos[i],photos[to]]=[photos[to],photos[i]];
          else photos.splice(i,1);
          draw();show();onChange();
          if(delta)notice(label+'을 '+(to+1)+'번으로 옮겼습니다.');
        };
        row.append(button);
      }
      if(photos.length>1){
        control('↑','위로',-1);control('↓','아래로',1);
      }
      control('삭제','삭제',0);
      list.append(row);
    });
    controls();
  }
  add.onclick=()=>{if(!add.disabled)picker.click()};
  picker.onchange=async()=>{
    const files=Array.from(picker.files||[]);picker.value='';
    if(!files.length||pending||blocked||panel.hidden)return;
    const run=++generation,room=limit-photos.length,batch=files.slice(0,room);
    let failed=0,duplicates=0;
    pending=true;controls();onChange();
    try{
      // Process one bitmap at a time to cap peak memory usage on phones.
      for(const [index,file] of batch.entries()){
        show('사진 준비 중 · '+(index+1)+' / '+batch.length);
        let data;
        try{data=await picture(file)}catch{failed++}
        if(run!==generation)return;
        if(!data)continue;
        if(photos.includes(data)){duplicates++;continue}
        photos.push(data);
      }
      const notes=[];
      if(files.length>room)notes.push('보조 사진은 4장까지 첨부할 수 있어 마지막 '+(files.length-room)+'장은 제외했습니다.');
      if(duplicates)notes.push('중복 사진 '+duplicates+'장을 제외했습니다.');
      if(failed)notes.push(failed+'장을 열 수 없습니다. JPG로 저장한 후 다시 선택하세요.');
      show(notes.join(' '),notes.length>0);
    }finally{
      if(run===generation){pending=false;draw();onChange()}
    }
  };
  return {
    get pending(){return pending},
    photos:()=>photos.slice(),
    render(state){
      panel.hidden=!state.selected;
      preview.hidden=!state.selected;
      blocked=!!state.blocked;
      controls();
    },
    reset(){
      generation++;pending=false;photos.length=0;picker.value='';
      show();draw();onChange();
    }
  };
}
