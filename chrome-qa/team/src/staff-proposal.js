const at=generation;
  const isCurrent=()=>session.isActive()&&generation===at&&faces[i]===f&&sheet.open&&panel.contains(a);
  const proposal=proposalPanel({face:f,faces,image,gallery,input:a,isCurrent,submit:async payload=>{
    if(!isCurrent()||!await verifyNow()||!isCurrent())throw Error('명단이 바뀌었습니다. 다시 인식해 주세요.');
    return session.propose(payload);
  }});
  async function attend(){
    const name=validated();
    a.disabled=true;
    try{
      const sent=await proposal.sendIfAgreed(name);
      if(!isCurrent())return;
      set(name);
      if(sent)notice('개선 요청을 보냈습니다. 승인 전에는 회원 자료가 바뀌지 않습니다.');
    }finally{a.disabled=false}
  }
  view((i+1)+'번 얼굴 확인',portrait(f),a,picker(a,other),proposal,
