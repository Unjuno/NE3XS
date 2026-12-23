import { api, DB, persons } from "./handoff-fixture.mjs";
if(process.env.SHORT_DEMO==='1') DB.raw.exec(`CREATE TEMP TRIGGER demo_clock AFTER UPDATE OF recipient ON opinion_queue
 WHEN new.recipient is not null BEGIN UPDATE opinion_queue SET deadline=unixepoch()+16 WHERE p=new.p; END`);
console.log(JSON.stringify(persons.map(x=>x.token)));
import { createInterface } from "node:readline";
for await (let line of createInterface({ input: process.stdin })) {
  const { url, headers, method, body } = JSON.parse(line);
  const res = await api(
    new Request(url, { method, headers, body: body ?? undefined }),
    { DB },
  );
  console.log(
    JSON.stringify({
      demo:process.env.SHORT_DEMO==='1'?DB.raw.prepare('select deadline,unixepoch() clock,(select at from assignments where p=o.p and u=o.recipient) assigned from opinion_queue o').get():undefined,
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: await res.text(),
    }),
  );
}
