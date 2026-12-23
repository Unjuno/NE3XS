import assert from 'node:assert/strict';
import {remember,resume} from '../nexus/handoff.mjs';
const tag='a'.repeat(64), p={stamp:'v1',cursor:3,until:15,waitFor:null};
remember('A',tag,p,10);
const hit=resume('A',tag,11,3,'v1');
assert.deepEqual(hit,p);
hit.cursor=4;
assert.deepEqual(resume('A',tag,12,3,'v1'),p);
for(const args of [['B',tag,11,3,'v1'],['A',tag,15,3,'v1'],['A',tag,11,2,'v1'],['A',tag,11,3,'v2'],['A','broken',11,3,'v1']])assert.equal(resume(...args),undefined);
for(let i=0;i<512;i++)remember(String(i),tag,p,10);
assert.equal(resume('A',tag,11,3,'v1'),undefined);
const {api,DB,q,a,b}=await import('./handoff-fixture.mjs');
async function read(who,ack,tag){
  const headers={cookie:'__Host-ne3xs='+who.token,'X-NE3XS-Client':'1',Origin:'https://example.org'};
  if(!tag) headers['X-NE3XS-Revision']='-';
  const response=await api(new Request('https://example.org/api/sync/events?cursor='+ack,{headers}),tag?{DB,stream:{},handoff:tag}:{DB});
  return {status:response.status,...await response.json()};
}
q("update users set seen=unixepoch() where id=?").run(a.u);
const first=await read(a,0);
const ack=first.events.at(-1)?.id||0;
assert.equal((await read(a,ack,first.revision)).unchanged,true);
assert.ok((await read(b,ack,first.revision)).replies);
q("update users set stream_rev=stream_rev+1 where id=?").run(a.u);
assert.ok((await read(a,ack,first.revision)).replies);
q("delete from sessions where u=?").run(a.u);
assert.equal((await read(a,ack,first.revision)).status,401);
