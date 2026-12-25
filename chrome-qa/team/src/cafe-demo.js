export async function loginCafe(signal,proof){
  const start=await callCafe('begin',{},24000,signal,proof);
  return callCafe('login',{state:start.state,proof:start.proof,code:'SIMULATION'},24000,signal,proof);
}
