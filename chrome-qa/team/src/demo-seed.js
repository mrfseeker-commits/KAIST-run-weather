// The preview uses a geometric drawing and synthetic unit vectors only.
// Feed the real matching function. No facial image, model or account is used.
$('simulate').onclick=async()=>{
  if(busy||!await verifyNow())return;
  image.width=720;image.height=360;const ctx=image.getContext('2d');
  ctx.fillStyle='#deeee3';ctx.fillRect(0,0,720,360);
  const detected=[];
  for(let i=0;i<3;i++){
    const x=132+i*228;
    ctx.fillStyle=['#006855','#bb5624','#476988'][i];
    ctx.beginPath();ctx.arc(x,152,50,0,2*Math.PI);ctx.fill();
    ctx.fillRect(x-64,214,128,120);
    ctx.fillStyle='white';ctx.font='bold 32px sans-serif';ctx.fillText(String(i+1),x-10,280);
    detected.push({box:[x-50,102,100,100],vec:Array.from({length:128},(_,j)=>Number(i===j))});
  }
  const labels=matchFaces(detected,gallery);
  selected=true;extras=[];faces=detected.map((d,i)=>({...d,name:labels[i]}));
  const thumb=$('thumb');thumb.width=160;thumb.height=80;
  thumb.getContext('2d').drawImage(image,0,0,160,80);
  if(!training.value.trim())training.value='가상 훈련 · 오늘의 출석';
  $('status').textContent='가상 얼굴 비교를 마쳤습니다.';
  render();
};
