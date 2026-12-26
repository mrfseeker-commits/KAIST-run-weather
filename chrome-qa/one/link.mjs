async function linkCheck(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('ym1:'+value));
  return Array.from(new Uint8Array(bytes,0,8),n=>n.toString(16).padStart(2,'0')).join('');
}
