// Exercise the actual built Worker against a disposable SQLite database.
import worker from "../dist/worker.mjs";
import { database } from "./db.mjs";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
for (const n of [50, 500, 2000])
  for (let trial = 0; trial < 5; trial++) {
    const DB = database(),
      q = (s) => DB.raw.prepare(s);
    function actor(mode, credit = 0) {
      const user = randomUUID(),
        token = randomUUID();
      q(
        "insert into users(id,created,age,mode,seen) values(?,unixepoch(),1,?,unixepoch())",
      ).run(user, mode);
      q("insert into sessions values(?,?,unixepoch()+600)").run(
        createHash("sha256").update(token).digest("hex"),
        user,
      );
      if (credit)
        q(
          "insert into movements values(?,'mint',?,?,'grant',null,null,unixepoch(),null)",
        ).run(randomUUID(), user, credit * 1e6);
      return async (
        path = "sync/events",
        body,
        status = 200,
        key = randomUUID(),
      ) => {
        const res = await worker.fetch(
          new Request("https://example.org/api/" + path, {
            method: body ? "POST" : "GET",
            headers: {
              cookie: "__Host-ne3xs=" + token,
              Origin: "https://example.org",
              "X-NE3XS-Client": "1",
              "Idempotency-Key": key,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
          { DB },
        );
        const v = await res.json();
        assert.equal(res.status, status, JSON.stringify(v));
        return v;
      };
    }
    const ask = actor("ask"),
      answer = actor("answer");
    const size = () => {
      const page = q("pragma page_size").get().page_size;
      const pages = q("pragma page_count").get().page_count;
      const free = q("pragma freelist_count").get().freelist_count;
      return [(pages - free) * page, pages * page];
    };
    const start = size()[0];
    let ref = {};
    for (let i = 1; i <= 20; i++) {
      const { id } = await ask("prompt", {
        lang: "ja",
        body: "山".repeat(n),
        kind: "adaptive",
        n: 3,
        tag: "",
        context: [],
        days: 1,
        bounty: 0,
        priority: 0,
        ...ref,
      });
      await answer("reply", { body: "海".repeat(n), p: id, ask: 0 });
      const selected = (await ask()).replies.find((r) => r.p === id);
      ref = {
        parent: id,
        follow: selected.id,
        inherit: true,
        plan: { tier: 0, pins: i > 1 ? [1] : [], price: 0 },
      };
    }
    const peak = size()[0] - start;
    assert.equal(
      q("select count(*) n from prompts where context!='[]'").get().n,
      0,
    );
    assert.equal(
      q("select count(*) n from context_plans where overflow!='[]'").get().n,
      0,
    );
    async function gc() {
      DB.raw.exec("update users set seen=0;delete from config where k='gc'");
      return await ask();
    }
    q("update prompts set expires=unixepoch()-90000 where id!=?").run(
      ref.parent,
    );
    const v = await gc();
    assert.equal(v.prompts.length, 1);
    assert.ok(JSON.parse(v.prompts[0].context)[0].startsWith("山"));
    assert.ok(!JSON.stringify(v).includes("dagRefs"));
    DB.raw.exec("update prompts set expires=unixepoch()-90000");
    await gc();
    for (const t of ["prompts", "responses"])
      assert.equal(q("select sum(length(body)) n from " + t).get().n, 0);
    DB.raw.exec("update prompts set expires=unixepoch()-31*86400");
    await gc();
    assert.equal(q("select count(*) n from prompts").get().n, 0);
    assert.equal(q("select sum(answered) n from retired_stats").get().n, 20);
    console.log(n, trial, peak, size()[0] - start, size()[1] - start);
    DB.raw.close();
  }
