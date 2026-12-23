if (!process.env.OLD_SITE || !global.gc)
  throw Error(
    "Set OLD_SITE to the absolute path of the built comparison site and run node --expose-gc tests/paired.mjs",
  );
const here = process.cwd();
for (const n of [100, 300, 500]) {
  process.argv[2] = String(n);
  for (const t of ["routebench", "replyload"]) {
    for (let i = 0; i < Number(process.env.ROUNDS || 6); i++) {
      for (const v of i % 2 ? ["new", "old"] : ["old", "new"]) {
        process.env.BASELINE =
          (v === "old" ? process.env.OLD_SITE : here) + "/dist/worker.mjs";
        process.stdout.write(v + " ");
        await import(here + "/tests/" + t + ".mjs?v=" + v + i + n);
        global.gc();
      }
    }
  }
}
