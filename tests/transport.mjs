import { command } from "../nexus/socket.mjs";
import { api } from "../nexus/api.mjs";
import { database } from "./db.mjs";
import { scarcity } from "../nexus/economy.mjs";
import { randomUUID as uuid, createHash } from "node:crypto";
import assert from "node:assert/strict";
const DB = database(),
  q = (s) => DB.raw.prepare(s),
  u = uuid(),
  token = uuid(),
  key = uuid(),
  origin = "https://example.org";
q(
  "insert into users(id,created,age,mode,seen) values(?,unixepoch()-200000,1,'ask',0)",
).run(u);
q("insert into sessions values(?,?,unixepoch()+600)").run(
  createHash("sha256").update(token).digest("hex"),
  u,
);
q(
  "insert into movements values(?,'mint',?,10000000,'grant',null,null,unixepoch(),null)",
).run(uuid(), u);
q("insert into market values(1,unixepoch(),1,1)").run();
const headers = new Headers({
  Origin: origin,
  cookie: "__Host-ne3xs=" + token,
});
const payload = JSON.stringify({
  body: "An independent question",
  lang: "ja",
  tag: "",
  kind: "adaptive",
  n: 3,
  priority: 0,
  bounty: 0,
  context: [],
  days: 1,
  fee: 3,
});
for (const path of [
  "logout",
  "admin",
  "../prompt",
  "finish",
  "rtc/invite",
  "tip",
])
  assert.equal(command(origin, headers, path, payload, key, 1), null);
assert.equal(command(origin, headers, "prompt", payload, key, 0), null);
assert.equal(
  command("https://different.test", headers, "prompt", payload, key, 1),
  null,
);
const ws = () => command(origin, headers, "prompt", payload, key, 1);
const http = () =>
  new Request(origin + "/api/prompt", {
    method: "POST",
    headers: ws().headers,
    body: payload,
  });
const results = await Promise.all([ws(), http()].map((r) => api(r, { DB })));
assert.deepEqual(
  results.map((r) => r.status),
  [200, 200],
);
assert.deepEqual(await results[0].json(), await results[1].json());
assert.equal(q("select count(*) n from prompts").get().n, 1);
assert.equal(q("select available_micro_emp n from wallets").get().n, 7000000);
assert.equal(
  q("select length(id) n from movements where kind='question'").get().n,
  22,
);
assert.equal(q("select sum(delta_micro_emp) n from ledger_entries").get().n, 0);
q("update user_events set at=unixepoch()-120").run();
const cursor = q("select max(id) id from user_events").get().id;
const read = await api(
  new Request(origin + "/api/sync/events?cursor=" + cursor, {
    headers: ws().headers,
  }),
  { DB },
);
assert.equal((await read.json()).prompts.length, 1);
assert.equal(q("select count(*) n from user_events").get().n, 0);
q("delete from sessions").run();
assert.equal((await api(ws(), { DB })).status, 401);
assert.equal(scarcity({ waiting: 3, slots: 0 }), 20);
assert.equal(scarcity({ waiting: 3, slots: 6 }), 0);
console.log(
  "PASS command isolation, revoked session, WS/HTTP race, compact debit, event ACK, scarcity",
);
for (const action of ["invite","accept","describe","end","join","ack","list"]) {
  const method=action==="list"?"GET":"POST";
  const result=await api(new Request(origin+"/api/rtc/"+action,{
    method,headers:{Origin:origin,"X-NE3XS-Client":"1"}
  }),{ DB });
  assert.equal(result.status,403);
  assert.equal((await result.json()).error,"FEATURE_DISABLED");
}
assert.equal(q("select count(*) n from sqlite_master where name='peer_links'").get().n,1);
assert.equal(q("pragma integrity_check").get().integrity_check,"ok");
console.log("PASS retired endpoints, rollback-compatible schema");
