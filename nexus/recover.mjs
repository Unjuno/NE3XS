// Offline only. Return a verified snapshot; never overwrite live balances.
import {digest} from './replica.mjs';
export async function verifiedRows(head,segments,key){
  const k=await crypto.subtle.importKey("raw",key,"AES-GCM",false,["decrypt"]);
  let raw="NE3XS/raw/v1",previous=0;
  const result=[];
  for(const {payload,upto} of segments){
    const bytes=Uint8Array.from(payload.match(/../g),v=>parseInt(v,16));
    const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12)},k,bytes.slice(12));
    for(const row of JSON.parse(new TextDecoder().decode(clear))){
      if(row.length!==10 || row[0]<=previous || ![row[2],row[3]].includes(head.u)) throw Error("INVALID_SEGMENT");
      previous=row[0];
      raw=await digest(JSON.stringify([raw,row]));
      result.push(row);
    }
    if(previous!==upto)throw Error("INVALID_CURSOR");
  }
  if(raw!==head.raw_hash || previous!==head.cursor_id || result.length!==head.seq)throw Error("ARCHIVE_MISMATCH");
  return result;
}
