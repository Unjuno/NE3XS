// The snapshot digest remains usable for normal HTTP conditional reads.
// The additional proof is usable across Workers sharing the same DB secret.
const enc = new TextEncoder();
const payload = (tag, until, cursor, stamp) =>
  enc.encode(JSON.stringify(["ne3xs/handoff/v1",tag,until,cursor,stamp]));
function key(secret,usage) {
  return crypto.subtle.importKey("raw",enc.encode(secret),
    {name:"HMAC",hash:"SHA-256"},false,[usage]);
}
export async function issue(secret,tag,point,now) {
  if(!point.stamp || point.until<=now || point.waitFor!==null) return tag;
  const bytes=await crypto.subtle.sign("HMAC",await key(secret,"sign"),
    payload(tag,point.until,point.cursor,point.stamp));
  return [tag,point.until,btoa(String.fromCharCode(...new Uint8Array(bytes)))].join(".");
}
export async function resume(secret,token,now,ack,stamp) {
  if(typeof token!=="string" || token.length>122) return;
  const parts=/^([0-9a-f]{64})\.([0-9]{1,10})\.([A-Za-z0-9+/]{43}=)$/.exec(token);
  if(!parts) return;
  const [,tag,expiry,sig]=parts,until=Number(expiry);
  if(until<=now || until>now+7 || !Number.isSafeInteger(ack) || ack<0) return;
  const bytes=Uint8Array.from(atob(sig),c=>c.charCodeAt(0));
  if(await crypto.subtle.verify("HMAC",await key(secret,"verify"),bytes,
      payload(tag,until,ack,stamp))) return {stamp,cursor:ack,until,waitFor:null};
}
