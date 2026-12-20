const $ = (s) => document.querySelector(s),
  all = (s) => [...document.querySelectorAll(s)],
  escapeHtml = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"),
  e = escapeHtml;
let en = localStorage.locale === "en",
  t = (a, b) => (en ? b : a),
  theme = localStorage.theme || "auto",
  data = null,
  mode = "ask",
  active = "",
  selected = [],
  sort = "time",
  timer,
  busy = false,
  cb,
  archive = [],
  local,
  scope = "",
  cursor = 0,
  offline = false;
const paths = {
  panel: "M4 4H20V20H4ZM10 4V20",
  plus: "M12 4V20M4 12H20",
  ask: "M4 4H20V17H10L4 21Z",
  answer: "M4 20L9 19L21 7L17 3L5 15ZM14 6L18 10",
  idle: "M8 5V19M16 5V19",
  moon: "M20 15A9 9 0 1 1 9 3A9 9 0 0 0 20 15Z",
  up: "M12 20V4M5 11L12 4L19 11",
  x: "M6 6L18 18M18 6L6 18",
  wallet: "M4 6H20V20H4V5L17 2V6M20 11H14V15H20",
  settings: "M3 7H9M13 7H21M3 17H13M17 17H21M9 5H13V9H9ZM13 15H17V19H13Z",
  down: "M6 9L12 15L18 9",
  route:
    "M5 18V8Q5 5 8 5H17M14 2L17 5L14 8M5 11H13Q18 11 18 16V21M15 18L18 21L21 18",
  bulb: "M9 21H15M9 17C9 13 5 13 5 9A7 7 0 0 1 19 9C19 13 15 13 15 17Z",
  code: "M7 7L2 12L7 17M17 7L22 12L17 17M14 4L10 20",
  compare: "M4 6H20L16 2M20 18H4L8 22M4 6V11M20 18V13",
};
const icon = (k) =>
  '<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[k] +
  '"/></svg>';
all("[data-i]").forEach((x) => (x.innerHTML = icon(x.dataset.i)));
const emp = (n) =>
  Number(n / 1e6).toLocaleString(en ? "en" : "ja", {
    maximumFractionDigits: 6,
  }) + " EMP";
let cfg = {
    kind: "adaptive",
    n: 3,
    lang: en ? "en" : "ja",
    priority: 0,
    days: 1,
    bounty: 0,
    tag: "",
  },
  ask = 0,
  draft = $("textarea"),
  dialog = $("dialog");
function paint() {
  document.body.classList.toggle(
    "dark",
    theme === "dark" ||
      (theme === "auto" && matchMedia("(prefers-color-scheme:dark)").matches),
  );
  const ctx = $("canvas").getContext("2d"),
    night = document.body.classList.contains("dark");
  ctx.clearRect(0, 0, 640, 340);
  ctx.save();
  const spectrum = ctx.createLinearGradient(40, 60, 594, 236);
  (night
    ? ["#9bdeff", "#25dad6", "#a9ffd7", "#6fe097", "#bafa59"]
    : ["#335aca", "#00a0b0", "#007258", "#26b376", "#a8ce2e"]
  ).forEach((c, i) => spectrum.addColorStop(i / 4, c));
  ctx.strokeStyle = spectrum;
  ctx.fillStyle = spectrum;
  for (let i = 0; i < 126; i++) {
    const u = i / 125;
    ctx.beginPath();
    for (let j = 0; j <= 250; j++) {
      const v = j / 250,
        theta = 2 * Math.PI * v;
      const x =
        320 +
        Math.cos(theta) * (192 + 74 * Math.sin(u * Math.PI)) +
        Math.sin(2 * theta + u * 3) * 28;
      const y =
        170 +
        Math.sin(2 * theta + u * 1.65 - 0.8) * (60 + 55 * u) +
        Math.cos(theta) * 35 * (1 - 2 * u) +
        16 * Math.sin(3 * theta + u * 6);
      ctx.lineTo(x, y);
      if (j % 23 === 0 && i % 9 === 0) {
        ctx.globalAlpha = 0.82;
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
    }
    ctx.globalAlpha = 0.32 + 0.25 * Math.cos(2 * Math.PI * u) ** 2;
    ctx.lineWidth = 1.35;
    ctx.stroke();
  }
  ctx.restore();
}
function notice(s) {
  let o = $("output");
  (dialog.open ? $("#sheet") : document.body).append(o);
  o.hidden = false;
  o.textContent = s;
  clearTimeout(timer);
  timer = setTimeout(() => (o.hidden = true), 4200);
}
const errors = {
  TRANSFER_LOCKED: t(
    "送金は登録24時間後、または初報酬後に可能です",
    "Transfers unlock after 24 hours or your first award",
  ),
  INSUFFICIENT_EMP: t("EMPが不足しています", "Insufficient EMP"),
  CONFLICT: t(
    "操作できません。連投は5秒間隔、評価は1回までです。",
    "Check the limits. Replies every 5s, one rating only.",
  ),
  QUEUE_SATURATED: t("混雑中です。少し待ってください", "Busy. Retry shortly."),
  LOGIN: t("再ログインしてください", "Sign in again"),
};
async function api(path, payload) {
  let headers = { "X-NE3XS-Client": "1" },
    init = { headers };
  if (payload) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = crypto.randomUUID();
    init.method = "POST";
    init.body = JSON.stringify(payload);
  }
  let res = await fetch("/api/" + path, init),
    v = await res.json();
  if (!res.ok) {
    let err = new Error(errors[v.error] || v.error);
    err.code = v.error;
    throw err;
  }
  return v;
}
const btn = (action, label, id = "") =>
  '<button type="button" data-a="' +
  action +
  '" data-id="' +
  e(id) +
  '">' +
  label +
  "</button>";
const input = (label, name, value, type = "text", extra = "") =>
  "<label>" +
  label +
  '<input name="' +
  name +
  '" type="' +
  type +
  '" value="' +
  e(value) +
  '" ' +
  extra +
  "></label>";
const select = (label, n, arr, v) =>
  "<label>" +
  label +
  '<select name="' +
  n +
  '">' +
  arr
    .map(
      ([k, l]) =>
        '<option value="' +
        k +
        '" ' +
        (k == v ? "selected" : "") +
        ">" +
        l +
        "</option>",
    )
    .join("") +
  "</select></label>";
function sheet(title, body, submit, fn) {
  $("#sheet h2").textContent = title;
  $("#fields").innerHTML = body;
  $("#apply").disabled = false;
  $("#apply").hidden = !submit;
  $("#apply").textContent = submit || "";
  cb = fn;
  dialog.showModal();
}
$("#x").onclick = () => dialog.close();
$("#sheet").onsubmit = async (ev) => {
  ev.preventDefault();
  if (!cb) return;
  $("#apply").disabled = true;
  try {
    await cb(Object.fromEntries(new FormData(ev.target)));
    dialog.close();
  } catch (err) {
    notice(err.message);
  } finally {
    $("#apply").disabled = false;
  }
};
async function auth(kind) {
  if (!window.PublicKeyCredential?.parseCreationOptionsFromJSON)
    throw Error(
      t(
        "最新のパスキー対応ブラウザを使用してください",
        "Update your browser for passkey support",
      ),
    );
  let a = await api("options", {
    kind,
    age: kind === "signup" && !!$("#age")?.checked,
  });
  let credential =
    kind === "login"
      ? await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(a.options),
        })
      : await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
            a.options,
          ),
        });
  await api("finish", {
    credential: credential.toJSON(),
    challenge: a.challenge,
  });
  await sync(true);
}
function signin() {
  sheet(
    t("NE3XSに参加", "Join NE3XS"),
    "<p>" +
      t(
        "無料・18歳以上。人間に質問し、回答でEMPを獲得できます。",
        "Free for adults. Ask people or earn EMP by answering.",
      ) +
      "</p>" +
      btn("login", t("パスキーでログイン", "Sign in with a passkey")) +
      '<hr><label><input required id="age" type="checkbox"> ' +
      t("18歳以上で、利用条件に同意します", "I am 18+ and accept the terms") +
      "</label>" +
      terms(),
    t("パスキーを作成", "Create a passkey"),
    () => auth("signup"),
  );
}
function terms() {
  return (
    "<details><summary>" +
    t("利用条件とプライバシー", "Terms and privacy") +
    "</summary><p>" +
    t(
      "試験運用。投稿と選択した文脈は配信相手に共有されます。個人情報、違法投稿、嫌がらせ、なりすましは禁止。問題は投稿の通報ボタンから。通報時に対象投稿を最大30日保存し、担当者が確認します。本文の削除処理は受付期限の24時間後から。端末履歴は設定から消去できます。認証・取引記録はサービス運用中保持します。EMPは無償、換金不可。",
      "Test service. Recipients see posts and selected context. No personal data, illegal content, harassment or impersonation. Report a post for review. Report snapshots retained up to 30 days. Text cleanup begins 24h after expiry. Clear device history in settings. Authentication and transaction records retained during operation. EMP has no cash value.",
    ) +
    "</p></details>"
  );
}
let dbp = new Promise((resolve, reject) => {
  let r = indexedDB.open("ne3xs_local_v1", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("archive");
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function cache(save, generation = syncGeneration) {
  if (!scope) return;
  const accountScope = scope,
    saved = archive;
  let db = await dbp,
    store = db
      .transaction("archive", save ? "readwrite" : "readonly")
      .objectStore("archive");
  if (save) store.put(saved, accountScope);
  else {
    const result = await new Promise((resolve, reject) => {
      let r = store.get(accountScope);
      r.onerror = () => reject(r.error);
      r.onsuccess = () => resolve(r.result || []);
    });
    if (accountScope === scope && generation === syncGeneration)
      archive = result;
  }
}
let syncGeneration = 0,
  syncing = false;
async function sync(force = false) {
  if (!force && (!data || document.hidden || busy || syncing)) return;
  const generation = ++syncGeneration;
  syncing = true;
  try {
    let v = await api("sync/events?cursor=" + cursor);
    if (generation !== syncGeneration) return;
    offline = false;
    if (!data || scope !== v.local) {
      archive = [];
      cursor = 0;
      scope = v.local;
      await cache(false, generation).catch(() => {});
      if (generation !== syncGeneration) return;
    }
    cursor = v.events.at(-1)?.id || cursor;
    if (v.events.length && data && !force)
      notice(t("新しい更新があります", "New activity"));
    let changed =
      JSON.stringify({ ...v, events: [] }) !==
      JSON.stringify({ ...data, events: [] });
    const arrived = new Set();
    if (
      data &&
      data.local === v.local &&
      v.mode === "ask" &&
      active &&
      !document.hidden
    ) {
      const known = new Set(data.replies.map((r) => r.id));
      for (const r of v.replies)
        if (!r.mine && r.p === active && !known.has(r.id)) arrived.add(r.id);
    }
    data = v;
    mode = v.mode;
    if (!changed && !force) return;
    if (active && !promptBy(active)) reset();
    for (let p of v.prompts.filter((p) => p.mine)) {
      let item = { ...p, replies: v.replies.filter((r) => r.p === p.id) };
      archive = [item, ...archive.filter((x) => x.id !== p.id)].slice(0, 150);
    }
    await cache(true).catch(() => {});
    if (generation !== syncGeneration) return;
    render();
    if (arrived.size)
      for (const node of all("#feed .replyText"))
        if (arrived.has(node.dataset.reply)) revealText(node);
  } catch (err) {
    if (generation !== syncGeneration) return;
    if (err.code === "LOGIN") {
      mode = "ask";
      scope = "";
      cursor = 0;
      data = null;
      archive = [];
      render();
    } else {
      offline = true;
      $("#note").textContent = t(
        "接続を確認中。下書きはこの画面に残ります。",
        "Reconnecting. Your draft stays here.",
      );
      if (force) notice(err.message);
    }
  } finally {
    if (generation === syncGeneration) syncing = false;
  }
}
const promptBy = (id) =>
  data?.prompts.find((x) => x.id === id) || archive.find((x) => x.id === id);
const modes = {
  ask: t("質問する", "Ask"),
  answer: t("回答する", "Answer"),
  idle: t("受付停止", "Idle"),
};
function price() {
  let bytes = new TextEncoder().encode(selected.join("")).length;
  let amount =
    cfg.bounty +
    [0, 2, 5][cfg.priority] +
    2 * (cfg.days - 1) +
    (cfg.kind === "multicast"
      ? Math.max(0, cfg.n - 3)
      : cfg.kind === "broadcast"
        ? cfg.n > 15
          ? 20
          : 10
        : 0) +
    (selected.length > 32 || bytes > 32768 ? 3 : 0);
  $("#price").textContent = mode === "answer" ? "" : amount + " EMP";
  $("#context").textContent = selected.length
    ? t("共有文脈 ", "Shared ") +
      selected.length +
      "/" +
      (selected.length > 32 || bytes > 32768 ? 64 : 32) +
      " · " +
      bytes +
      " B"
    : "";
  $("#amount").innerHTML =
    icon("wallet") +
    (mode === "answer"
      ? t("報酬希望", "Request") + (ask ? " " + ask : "")
      : t("懸賞", "Bounty") + (cfg.bounty ? " " + cfg.bounty : ""));
  $("#options").innerHTML =
    icon("route") +
    {
      adaptive: t("自動配信", "Adaptive"),
      broadcast: "Broadcast",
      unicast: "Unicast",
      multicast: "Multicast",
    }[cfg.kind];
  $("#options").hidden = mode === "answer";
  return amount;
}
function render() {
  let a = mode === "answer",
    p = promptBy(active),
    thread = !!p || mode !== "ask",
    mine = data?.prompts.filter((p) => p.mine) || [],
    queue =
      data?.prompts.filter(
        (p) => !p.mine && !p.closed && p.expires > Date.now() / 1000,
      ) || [];
  document.documentElement.lang = en ? "en" : "ja";
  $("#new").innerHTML = icon("plus") + t("新しい質問", "New question");
  $("nav").innerHTML = Object.entries(modes)
    .map(([k, l]) => btn("mode", icon(k) + l, k))
    .join("");
  $("nav [data-id=" + mode + "]").className = "active";
  $("#wallet").innerHTML =
    icon("wallet") +
    t("ウォレット", "Wallet") +
    "<b>" +
    (data ? emp(data.balance) : "— EMP") +
    "</b>";
  $("#settings").innerHTML = icon("settings") + t("設定", "Settings");
  $("#account").textContent = data
    ? t("アカウント", "Account")
    : t("ログイン", "Sign in");
  if (data && mode === "ask") {
    const image = portrait(data.icon, true);
    if (image)
      $("#account").innerHTML =
        image +
        '<span class="accountName">' +
        t("アカウント", "Account") +
        "</span>";
  }
  $("#account").ariaLabel = data
    ? t("アカウント", "Account")
    : t("ログイン", "Sign in");
  $("#language").textContent = en ? "JA" : "EN";
  $("#model").innerHTML = '<span class="dot"></span> Human ' + icon("down");
  $("#histLabel").textContent = a
    ? t("受信キュー", "Inbox")
    : t("最近の質問", "Recent");
  let hist = a
    ? queue
    : [...mine, ...archive.filter((x) => !mine.some((y) => y.id === x.id))];
  $("#hist").innerHTML =
    hist.map((p) => btn("open", e(p.body), p.id)).join("") ||
    "<p>" + t("まだ履歴はありません", "Nothing here yet") + "</p>";
  $("main").classList.toggle("thread", thread);
  $("#hero").hidden = thread;
  $("h1").textContent = t("みんなに、何を聞きますか？", "What’s on your mind?");
  $("#how").textContent = t("NE3XSの使い方を見る →", "How NE3XS works →");
  $("#hero p").textContent = t(
    "いまは Human モード。匿名の人たちが答えます。",
    "Human mode · Hear from real people, anonymously.",
  );
  draft.placeholder = a
    ? t("あなたの回答を書く…", "Write your answer…")
    : t("質問や相談を入力…", "Ask the network…");
  $("#composer").hidden =
    mode === "idle" || (a && (!p || p.closed || p.expires < Date.now() / 1000));
  $("#note").textContent = t(
    "Human モードです。個人情報の入力はお控えください。",
    "People write the replies. Keep personal information private.",
  );
  $("#ideas").innerHTML = [
    ["bulb", t("アイデアを募る", "Brainstorm")],
    ["compare", t("意見を比べる", "Compare views")],
    ["code", t("コードを相談", "Review code")],
  ]
    .map(([k, l], i) => btn("idea", icon(k) + l, i))
    .join("");
  let out = "";
  if (mode === "idle")
    out =
      "<h1>" +
      t("受付を停止中", "Paused") +
      "</h1><p>" +
      t("新しい依頼は届きません。", "New requests are paused.") +
      "</p>" +
      btn("mode", t("回答を再開", "Resume"), "answer");
  if (a && !p)
    out =
      '<div class="row"><h2>' +
      t("受信キュー", "Inbox") +
      " · " +
      queue.length +
      "</h2>" +
      btn("prefs", icon("settings") + t("受付設定", "Availability")) +
      "</div>" +
      (queue
        .map(
          (q) =>
            '<article class="incoming"><div class="entryTag">' +
            icon("ask") +
            t("届いた質問", "Incoming question") +
            "</div>" +
            askerLabel(q) +
            e(q.body) +
            "<p>" +
            e(q.tag) +
            " · " +
            Math.ceil((q.expires - Date.now() / 1000) / 60) +
            " min · " +
            emp(q.bounty) +
            t(" 懸賞 · 評価報酬 0–50 EMP", " bounty · ratings 0–50 EMP") +
            "</p>" +
            btn("open", t("回答する", "Answer"), q.id) +
            btn("skip", t("スキップ", "Skip"), q.id) +
            "</article>",
        )
        .join("") ||
        '<div class="standby"><div class="beacon">' +
          icon("answer") +
          "</div><strong>" +
          t("質問を待っています", "Listening for questions") +
          "</strong><p>" +
          t(
            "言語や興味に合う質問が届くと、ここに表示されます。",
            "Matching questions will appear here.",
          ) +
          "</p></div>");
  if (p) {
    let live = data.prompts.some((x) => x.id === p.id),
      rs = (
        live ? data.replies.filter((r) => r.p === p.id) : p.replies || []
      ).sort((x, y) =>
        sort === "stars"
          ? y.rating - x.rating
          : sort === "who"
            ? x.alias.localeCompare(y.alias) || x.at - y.at
            : x.at - y.at,
      );
    let closed = !live || p.closed || p.expires < Date.now() / 1000;
    out =
      '<div class="row">' +
      btn("back", "← " + t("戻る", "Back")) +
      (p.parent && promptBy(p.parent)
        ? btn("open", t("元の質問", "Parent"), p.parent)
        : "") +
      "<small>" +
      (!live
        ? t("端末の履歴", "Local archive")
        : closed
          ? t("終了", "Closed")
          : t("回答受付中", "Open")) +
      " · " +
      emp(p.bounty) +
      "</small>" +
      (a
        ? btn("skip", t("スキップ", "Skip")) + safety("")
        : !closed
          ? btn("close", t("受付終了", "Close"))
          : "") +
      "</div>";
    out +=
      '<div class="bubble">' +
      askerLabel(p) +
      e(p.body) +
      (p.context !== "[]"
        ? "<details><summary>" +
          t("共有文脈", "Context") +
          "</summary>" +
          e(JSON.parse(p.context).join("\n")) +
          "</details>"
        : "") +
      "</div>";
    out +=
      '<div class="row"><small>' +
      rs.length +
      t(" 件の回答", " replies") +
      "</small>" +
      ["time", "stars", "who"]
        .map((k, i) =>
          btn(
            "sort",
            (k === sort ? "✓ " : "") +
              [
                t("到着順", "Time"),
                t("評価順", "Rating"),
                t("回答者別", "Author"),
              ][i],
            k,
          ),
        )
        .join("") +
      "</div>";
    if (!rs.length && !a && !closed)
      out +=
        '<p role="status"><span class="waiting" aria-hidden="true">•••</span>' +
        t(
          "回答を待っています。画面を離れても受付は続きます。",
          "Waiting for replies. You can leave this page.",
        ) +
        "</p>";
    for (let r of rs)
      out +=
        '<article class="response"><div class="row"><span class="humanMark" aria-hidden="true">' +
        icon("answer") +
        '</span><b class="green">' +
        e(r.alias) +
        "</b><small> · " +
        new Date(r.at * 1000).toLocaleTimeString() +
        "</small>" +
        (r.ask ? e(r.ask) + " EMP " + t("希望", "requested") : "") +
        "</div>" +
        '<div class="replyText" data-reply="' +
        e(r.id) +
        '">' +
        e(r.body) +
        "</div>" +
        '<div class="row">' +
        (r.rating
          ? "★ " + e(r.rating)
          : !a && live
            ? [1, 2, 3, 4, 5]
                .map(
                  (q) =>
                    '<button class="star" aria-label="' +
                    q +
                    '" data-a="rate" data-id="' +
                    r.id +
                    '" data-q="' +
                    q +
                    '">☆</button>',
                )
                .join("")
            : "") +
        (!a && live
          ? btn("tip", t("チップ", "Tip"), r.id) +
            (p.bounty && !closed
              ? btn("release", t("懸賞を渡す", "Award"), r.id)
              : "") +
            safety(r.id)
          : "") +
        "</div>" +
        (!a
          ? '<label><input type="checkbox" data-ctx="' +
            r.id +
            '" ' +
            (selected.includes(r.body) ? "checked" : "") +
            "> " +
            t("次の質問に含める", "Use as context") +
            "</label>"
          : "") +
        "</article>";
  }
  $("#feed").classList.toggle("inbox", a && !p);
  $("#feed").innerHTML = out;
  price();
}
function safety(id) {
  return (
    btn("report", t("通報", "Report"), id) +
    btn("block", t("ブロック", "Block"), id)
  );
}
const save = t("保存", "Save"),
  confirmText = t("確定", "Confirm");
function reset() {
  active = "";
  selected = [];
  ask = 0;
  draft.value = "";
  document.body.classList.remove("open");
}
function settings() {
  sheet(
    t("設定", "Settings"),
    select(
      t("外観", "Theme"),
      "theme",
      [
        ["auto", "System"],
        ["light", "Light"],
        ["dark", "Dark"],
      ],
      theme,
    ) +
      terms() +
      (data
        ? "<p>" +
          t(
            "端末履歴はパスキー同期の対象外です。",
            "History stays on this device.",
          ) +
          "</p>" +
          btn("export", "Export · AES-GCM") +
          input("Import", "backup", "", "file", 'accept=".ne3xs"') +
          btn("import", "Import") +
          btn("clear", t("端末履歴を消去", "Clear local history"))
        : ""),
    save,
    (v) => {
      theme = localStorage.theme = v.theme;
      paint();
    },
  );
}
async function backup(importing) {
  let file = $("[name=backup]").files[0];
  if (importing && (!file || file.size > 32000000))
    throw Error("Select a backup under 32 MB");
  let pass = prompt(
    t(
      "バックアップのパスフレーズ（12文字以上）",
      "Backup passphrase (12+ characters)",
    ),
  );
  if (!pass || pass.length < 12) return;
  let raw = importing
    ? new Uint8Array(await file.arrayBuffer())
    : crypto.getRandomValues(new Uint8Array(28));
  let enc = new TextEncoder(),
    master = await crypto.subtle.importKey(
      "raw",
      enc.encode(pass),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
  let key = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: raw.slice(0, 16),
      iterations: 600000,
      hash: "SHA-256",
    },
    master,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  let spec = { name: "AES-GCM", iv: raw.slice(16, 28) };
  if (importing) {
    let v = JSON.parse(
      new TextDecoder().decode(
        await crypto.subtle.decrypt(spec, key, raw.slice(28)),
      ),
    );
    if (
      v.scope !== scope ||
      !Array.isArray(v.archive) ||
      v.archive.some(
        (p) =>
          !Array.isArray(p.replies) ||
          !p.replies.every(
            (r) => /^[\da-f-]{36}$/.test(r.id) && typeof r.alias === "string",
          ) ||
          typeof p.body !== "string" ||
          typeof p.context !== "string" ||
          !Array.isArray(JSON.parse(p.context)),
      )
    )
      throw Error("Invalid archive");
    archive = [
      ...archive,
      ...v.archive.filter((p) => !archive.some((a) => a.id === p.id)),
    ].slice(0, 150);
    await cache(true);
    render();
    notice("Imported");
  } else {
    let encrypted = await crypto.subtle.encrypt(
        spec,
        key,
        enc.encode(JSON.stringify({ scope, archive })),
      ),
      a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([raw, encrypted]));
    a.download = "history.ne3xs";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
}
$("#account").onclick = () =>
  data
    ? sheet(
        t("アカウント", "Account"),
        (mode === "ask"
          ? btn(
              "avatar",
              portrait(data.icon, true) +
                t("質問者のプロフィール画像", "Asker picture"),
            )
          : "") +
          "<p>" +
          t(
            "全ての鍵を失うと復旧できません。別の端末にも登録してください。",
            "Lost keys cannot be recovered. Register a second device.",
          ) +
          "</p>" +
          data.keys
            .map(
              (_, i) =>
                '<div class="row">Passkey ' +
                (i + 1) +
                (data.keys.length > 1
                  ? btn("remove", t("削除", "Remove"), i)
                  : "") +
                "</div>",
            )
            .join("") +
          btn("add", t("パスキー追加", "Add passkey")) +
          btn("logout", t("ログアウト", "Sign out")) +
          (data.role !== "user" ? btn("admin", "Reports") : "") +
          terms(),
      )
    : signin();
$("#new").onclick = () =>
  action("mode", "ask").catch((err) => notice(err.message));
$("#wallet").onclick = () =>
  data
    ? sheet(
        t("ウォレット", "Wallet"),
        "<h2>" +
          emp(data.balance) +
          "</h2><p>" +
          t("確保中 ", "Reserved ") +
          emp(data.reserved) +
          "</p>" +
          data.history
            .map(
              (h) =>
                '<div class="row"><small>' +
                new Date(h.at * 1000).toLocaleDateString() +
                " · " +
                e(h.kind) +
                "</small>" +
                emp(h.delta) +
                "</div>",
            )
            .join(""),
      )
    : signin();
// Animate received text only. The server sends completed human replies.
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
function revealText(node, delay = 0) {
  const full = node.textContent;
  if (!full || reducedMotion.matches || document.hidden || !Intl.Segmenter)
    return;
  const units = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(full),
    (part) => part.segment,
  );
  const label = document.createElement("span"),
    visual = document.createElement("span"),
    skip = document.createElement("button");
  label.className = "accessibleText";
  label.textContent = full;
  visual.setAttribute("aria-hidden", "true");
  visual.className = "typingText";
  skip.type = "button";
  skip.className = "showAll";
  skip.textContent = t("全文表示", "Show all");
  node.replaceChildren(label, visual, skip);
  let start = performance.now() + delay,
    elapsed = 0,
    done = false;
  function finish() {
    done = true;
    node.textContent = full;
  }
  skip.onclick = finish;
  function frame(now) {
    if (done || !visual.isConnected) return;
    if (
      reducedMotion.matches ||
      document.hidden ||
      node.closest("dialog:not([open])")
    )
      return finish();
    const count = Math.min(
      units.length,
      Math.max(0, Math.ceil((now - start) / Math.min(39, 3600 / units.length))),
    );
    if (count === units.length) return finish();
    if (count !== elapsed) {
      visual.textContent = units.slice(0, count).join("");
      elapsed = count;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
function guide() {
  const steps = en
    ? [
        [
          "Ask in your own words",
          "Create a passkey if you’re 18 or older. Standard questions cost 0 EMP. Leave out personal details.",
        ],
        [
          "Hear from different people",
          "Your question and any context you select go to people matching your language and topic. Replies can take time. One person can reply more than once.",
        ],
        [
          "Pick up the conversation",
          "Select a reply to include it in your next question. Rate useful replies or send a tip.",
        ],
        [
          "Take a turn answering",
          "Switch to Answer. Pick a question or skip it. Eligible replies rated 4 or 5 stars can earn EMP for priority delivery and bounties. EMP has no cash value.",
        ],
      ]
    : [
        [
          "まずは、ひとこと質問",
          "18歳以上の方はパスキーで登録できます。通常の質問は0 EMP。個人情報は書かずに送ってください。",
        ],
        [
          "いろんな人の視点が届く",
          "言語や話題に合わせて、質問と選んだ文脈を匿名で配信します。返信のタイミングは相手次第。同じ人から続けて届くこともあります。",
        ],
        [
          "気になる答えから、次の質問へ",
          "「次の質問に含める」で回答を選んで、さらに聞いてみましょう。役立った回答には星やチップを贈れます。",
        ],
        [
          "今度はあなたが回答者に",
          "「回答する」に切り替え、気になる質問に返信。★4以上などの条件を満たすと、優先配信や懸賞に使えるEMPを獲得できます。換金はできません。",
        ],
      ];
  const examples = en
    ? [
        "What would you do with one free hour?",
        "I’d get off the train one stop early and walk home through a new neighborhood.",
        "I’d call my grandma. She always has a story I haven’t heard.",
      ]
    : [
        "急に1時間空いたら、何する？",
        "一駅手前で降りて、知らない道を歩いて帰るかな。",
        "祖母に電話する。毎回、初めて聞く昔話が出てくるんだよね。",
      ];
  sheet(
    t("NE3XSの使い方", "How NE3XS works"),
    "<p>" +
      t(
        "生成AIのように質問すると、匿名の人が答えます。現在は Human モードで、AIによる回答はありません。",
        "Ask as you would in an AI chat. Anonymous people respond. Only Human mode is available right now.",
      ) +
      '</p><div class="demo"><div class="demoTop"><b>' +
      t("会話の例", "Example conversation") +
      '</b><button type="button" id="again">' +
      t("もう一度", "Replay") +
      '</button></div><div class="exampleAsk">' +
      examples[0] +
      "</div>" +
      ["Human #A730", "Human #42BE"]
        .map(
          (name, i) =>
            '<div class="sample"><b>' +
            name +
            "</b><div>" +
            examples[i + 1] +
            "</div></div>",
        )
        .join("") +
      '</div><ol class="steps">' +
      steps
        .map(
          ([title, text]) =>
            "<li><strong>" + title + "</strong><p>" + text + "</p></li>",
        )
        .join("") +
      "</ol><small>" +
      t(
        "文字は回答が届いてから順に表示します。相手の入力中の内容は見えません。",
        "The reveal starts after delivery. You never see anyone’s unfinished draft.",
      ) +
      "</small>",
    t("わかった", "Got it"),
    () => {},
  );
  dialog.scrollTop = 0;
  const replay = () =>
    all(".sample div").forEach((node, i) => {
      node.textContent = examples[i + 1];
      revealText(node, i * 1100);
    });
  $("#again").onclick = replay;
  replay();
}
$("#model").onclick = guide;
$("#how").onclick = guide;
$("#settings").onclick = settings;
$("#language").onclick = () => {
  en = !en;
  localStorage.locale = en ? "en" : "ja";
  render();
};
$("#theme").onclick = () => {
  theme = localStorage.theme = document.body.classList.contains("dark")
    ? "light"
    : "dark";
  paint();
};
matchMedia("(prefers-color-scheme:dark)").onchange = paint;
$("#menu").onclick = () => {
  document.body.classList.remove("collapsed");
  document.body.classList.add("open");
};
$("#hide").onclick = () => {
  document.body.classList.remove("open");
  if (innerWidth > 760) document.body.classList.add("collapsed");
};
$("#options").onclick = () =>
  sheet(
    t("配信設定", "Routing"),
    select(
      t("配信方式", "Route"),
      "kind",
      [
        ["adaptive", "Adaptive · 3 → 6 → 10"],
        ["unicast", "Unicast · 1"],
        ["multicast", "Multicast · 2–10"],
        ["broadcast", "Broadcast · 15 / 30"],
      ],
      cfg.kind,
    ) +
      input(
        t("複数・一斉配信の人数", "Multicast / Broadcast size"),
        "n",
        cfg.n,
        "number",
        "min=2 max=30",
      ) +
      input(
        t("回答言語コード", "Language code"),
        "lang",
        cfg.lang,
        "text",
        'required pattern="[a-z]{2,3}"',
      ) +
      input(t("分野タグ", "Topic"), "tag", cfg.tag, "text", "maxlength=40") +
      select(
        t("優先度", "Priority"),
        "priority",
        [
          [0, "Standard"],
          [1, "Priority · 2 EMP"],
          [2, "Maximum · 5 EMP"],
        ],
        cfg.priority,
      ) +
      input(
        t("受付日数", "Days"),
        "days",
        cfg.days,
        "number",
        "required min=1 max=7",
      ) +
      "<p>" +
      t(
        "4人目以降は1人1 EMP。一斉配信は15人10 EMP、30人20 EMP。延長は1日2 EMP。",
        "Multicast +1 EMP above 3. Broadcast 15/30 costs 10/20. Extra day 2 EMP.",
      ) +
      "</p>",
    save,
    (v) => {
      cfg = {
        ...cfg,
        ...v,
        n: v.kind === "multicast" ? Math.min(10, +v.n) : +v.n || 3,
        priority: +v.priority,
        days: +v.days,
      };
      price();
    },
  );
function amount(action, id) {
  let a = mode === "answer",
    max = a || action === "tip" ? 200 : 500;
  sheet(
    action || t("報酬の設定", "Reward"),
    input(
      "EMP",
      "value",
      action ? 1 : a ? ask : cfg.bounty,
      "number",
      "required min=" + (action ? 1 : 0) + " max=" + max,
    ) +
      "<p>" +
      t(
        "EMPは換金できません。送金は登録24時間後、または初報酬後に可能です。",
        "No cash value. Transfers unlock after 24h or your first award.",
      ) +
      "</p>",
    action ? confirmText : save,
    async (v) => {
      if (action) {
        await api(action, { r: id, amount: +v.value });
        await sync(true);
      } else if (a) ask = +v.value;
      else cfg.bounty = +v.value;
      price();
    },
  );
}
$("#amount").onclick = () => amount();
async function action(a, id, q) {
  if (a === "idea") {
    draft.value = (
      en
        ? [
            "Help me brainstorm ideas for ",
            "What are the tradeoffs of ",
            "How would you improve this code?\n",
          ]
        : [
            "次のテーマで新しいアイデアを考えてください。\n",
            "それぞれのメリットとデメリットを比較してください。\n",
            "次のコードの改善点を教えてください。\n",
          ]
    )[id];
    draft.focus();
    return;
  }
  if (a === "login") {
    await auth("login");
    dialog.close();
    return;
  }
  if (!data && a === "mode" && id === "ask") {
    reset();
    render();
    return;
  }
  if (!data) return signin();
  if (a === "avatar") return editAvatar();
  if (a === "mode") {
    await api("mode", {
      mode: id,
      lang: data.lang.split(","),
      tags: data.tags,
      cap: data.cap,
    });
    reset();
    await sync(true);
    return;
  }
  if (a === "open" || a === "back") {
    reset();
    active = id;
    render();
    $("#scroll").scrollTop = 0;
    return;
  }
  if (a === "sort") {
    sort = id;
    render();
    return;
  }
  if (a === "prefs")
    return sheet(
      t("受付設定", "Availability"),
      input(
        t("同時受付数", "Capacity"),
        "cap",
        data.cap,
        "range",
        "min=1 max=10",
      ) +
        input(
          t("言語コード（カンマ区切り）", "Languages (comma-separated)"),
          "lang",
          data.lang,
        ) +
        input(
          t(
            "得意分野（自己申告・公的資格ではありません）",
            "Topics (self-declared, not certified)",
          ),
          "tags",
          data.tags,
        ),
      save,
      async (v) => {
        await api("mode", {
          mode: "answer",
          cap: +v.cap,
          tags: v.tags,
          lang: v.lang.split(",").map((l) => l.trim()),
        });
        await sync(true);
      },
    );
  if (a === "export" || a === "import") return backup(a === "import");
  if (a === "clear") {
    if (!confirm(t("この端末の履歴を消去しますか？", "Clear device history?")))
      return;
    archive = [];
    await cache(true);
    dialog.close();
    render();
    return;
  }
  if (a === "add") {
    await auth("add");
    dialog.close();
    return;
  }
  if (a === "logout") {
    await api(a, {});
    syncGeneration++;
    syncing = false;
    data = null;
    scope = "";
    cursor = 0;
    archive = [];
    mode = "ask";
    reset();
    dialog.close();
    render();
    return;
  }
  if (a === "remove") {
    if (!confirm(t("パスキーを削除しますか？", "Remove passkey?"))) return;
    await api(a, { key: data.keys[id] });
    dialog.close();
  }
  if (a === "admin") {
    let v = await api("admin");
    return sheet(
      "Reports",
      (v.reports || v.logs)
        .map(
          (r) =>
            "<article>" +
            e(r.snapshot || r.action) +
            "<p>" +
            e(r.reason) +
            "</p>" +
            (r.id
              ? btn("dismiss", "Dismiss", r.id) +
                btn("suspend", "Suspend", r.id)
              : "") +
            "</article>",
        )
        .join("") || "0",
    );
  }
  if (["dismiss", "suspend"].includes(a)) {
    await api("moderate", { report: id, suspend: a === "suspend" });
    dialog.close();
  }
  if (a === "tip" || a === "release") return amount(a, id);
  if (a === "rate")
    return sheet(
      "★ " + q + " / 5",
      "<p>" +
        t(
          "評価は変更できません。4以上で報酬対象になります。",
          "Final rating. Four or more stars can earn EMP.",
        ) +
        "</p>",
      confirmText,
      async () => {
        await api("rate", { r: id, q: +q });
        await sync(true);
      },
    );
  if (a === "report" || a === "block")
    return sheet(
      a,
      a === "report"
        ? input(
            t(
              "対象の投稿も送信します。通報理由",
              "Reason (includes reported post)",
            ),
            "reason",
            "",
            "text",
            "required maxlength=500",
          )
        : "",
      confirmText,
      async (v) => {
        await api(a, { p: active, ...(id ? { r: id } : {}), ...v });
        if (a === "block") reset();
        await sync(true);
      },
    );
  if (a === "skip" || a === "close") {
    if (
      a === "close" &&
      !confirm(t("回答受付を終了しますか？", "Close this question?"))
    )
      return;
    await api(a, { p: id || active });
    reset();
  }
  await sync(true);
}
document.addEventListener("click", async (ev) => {
  let el = ev.target.closest("[data-a]");
  if (!el) return;
  el.disabled = true;
  try {
    await action(el.dataset.a, el.dataset.id, el.dataset.q);
  } catch (err) {
    notice(err.message);
  } finally {
    el.disabled = false;
  }
});
$("#feed").onchange = (ev) => {
  let r = ev.target.dataset.ctx;
  if (!r) return;
  let body = (
    data.replies.find((x) => x.id === r) ||
    promptBy(active).replies.find((x) => x.id === r)
  ).body;
  selected = ev.target.checked
    ? [...new Set([...selected, body])]
    : selected.filter((x) => x !== body);
  price();
};
draft.onkeydown = (ev) => {
  if (
    ev.key === "Enter" &&
    !ev.shiftKey &&
    !ev.isComposing &&
    innerWidth > 760
  ) {
    ev.preventDefault();
    $("#composer").requestSubmit();
  }
};
$("#composer").onsubmit = async (ev) => {
  ev.preventDefault();
  if (!data) return signin();
  if (busy) return;
  let body = draft.value.trim();
  if (!body) return;
  let send = async () => {
    busy = true;
    $("#send").disabled = true;
    try {
      if (mode === "answer") {
        await api("reply", { p: active, body, ask });
        ask = 0;
      } else {
        let result = await api("prompt", {
          ...cfg,
          body,
          context: selected,
          ...(active && selected.length ? { parent: active } : {}),
        });
        active = result.id;
        selected = [];
        cfg.bounty = 0;
      }
      draft.value = "";
      await sync(true);
      $("#scroll").scrollTop = $("#scroll").scrollHeight;
    } finally {
      busy = false;
      $("#send").disabled = false;
    }
  };
  let cost = price();
  if (mode === "ask" && (cost || selected.length || cfg.kind === "broadcast"))
    return sheet(
      t("配信前の確認", "Review"),
      "<p>" +
        cfg.kind +
        " · " +
        e(cfg.lang) +
        " · " +
        cfg.days +
        "d</p><p>" +
        t("配信・拡張 ", "Routing & extras ") +
        (cost - cfg.bounty) +
        " EMP · " +
        t("懸賞 ", "Bounty ") +
        cfg.bounty +
        " EMP</p><p>" +
        t("次の文脈も共有します", "Shared context") +
        "</p>" +
        selected.map((x) => "<article>" + e(x) + "</article>").join(""),
      t("送信", "Send") + " · " + cost + " EMP",
      send,
    );
  try {
    await send();
  } catch (err) {
    notice(err.message);
  }
};
paint();
render();
sync(true);
async function loop() {
  await sync();
  setTimeout(loop, offline ? 20000 : mode === "idle" ? 30000 : 5000);
}
setTimeout(loop, 5000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sync();
});

function portrait(value, self = false, preview = null) {
  const photo =
    preview ??
    (self && scope ? localStorage.getItem("portrait:" + scope) : null);
  if (
    typeof photo === "string" &&
    /^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(photo)
  )
    return '<img alt="" class="portrait" src="' + photo + '">';
  const item = ["", "🌱", "🪐", "🦊", "🐋", "🍋", "🌙", "🐙", "⛰️"][value];
  return item
    ? '<span class="portrait tone' +
        Number(value) +
        '" aria-hidden="true">' +
        item +
        "</span>"
    : "";
}
function askerLabel(p) {
  const image = portrait(
    Number.isInteger(p.icon) ? p.icon : 0,
    p.mine === 1 && mode === "ask",
  );
  return image
    ? '<div class="asker">' + image + t("質問者", "Asker") + "</div>"
    : "";
}
function editAvatar() {
  const who = scope,
    key = "portrait:" + who;
  let val = data.icon,
    photo = localStorage.getItem(key) || "",
    generation = 0;
  const names = en
    ? [
        "None",
        "Sprout",
        "Planet",
        "Fox",
        "Whale",
        "Lemon",
        "Moon",
        "Octopus",
        "Mountain",
      ]
    : [
        "なし",
        "新芽",
        "惑星",
        "キツネ",
        "クジラ",
        "レモン",
        "月",
        "タコ",
        "山",
      ];
  sheet(
    t("質問者のプロフィール画像", "Asker picture"),
    '<div class="avatarHero"></div><b>' +
      t("回答者に表示", "Visible to respondents") +
      '</b><div class="picks">' +
      names
        .map(
          (n, i) =>
            '<button type="button" aria-label="' +
            n +
            '" data-icon="' +
            i +
            '">' +
            (i ? portrait(i) : n) +
            "</button>",
        )
        .join("") +
      "</div><p>" +
      t(
        "設定したマークは過去の質問にも表示され、別の質問でも同じ人だと推測される可能性があります。回答するときは表示されません。",
        "Your icon also appears on past questions. Reusing it can link questions. It never appears on your replies.",
      ) +
      "</p><hr><label>" +
      t("自分の端末だけで使う写真", "Private photo on this device") +
      '<input id="photo" type="file" accept="image/jpeg,image/png,image/webp"></label><p>' +
      t(
        "写真は相手に送信しません。JPEG・PNG・WebP、最大5 MB。",
        "Photos stay on this device. JPEG, PNG or WebP up to 5 MB.",
      ) +
      '</p><button type="button" id="erase">' +
      t("写真を削除", "Remove photo") +
      "</button>",
    save,
    async () => {
      if (scope !== who || mode !== "ask") throw Error("Session changed");
      await api("avatar", { icon: val });
      if (photo) localStorage.setItem(key, photo);
      else localStorage.removeItem(key);
      await sync(true);
      render();
    },
  );
  const draw = () => {
    $(".avatarHero").innerHTML =
      portrait(val, false, photo) || t("画像なし", "No picture");
    all("[data-icon]").forEach((el) =>
      el.setAttribute("aria-pressed", String(+el.dataset.icon === val)),
    );
    $("#erase").hidden = !photo;
  };
  all("[data-icon]").forEach(
    (el) =>
      (el.onclick = () => {
        val = +el.dataset.icon;
        draw();
      }),
  );
  $("#erase").onclick = () => {
    generation++;
    photo = "";
    $("#photo").value = "";
    $("#apply").disabled = false;
    draw();
  };
  const picker = $("#photo");
  picker.onchange = async () => {
    let file = picker.files[0];
    if (!file) return;
    const version = ++generation;
    $("#apply").disabled = true;
    try {
      if (
        !["image/png", "image/webp", "image/jpeg"].includes(file.type) ||
        file.size > 5000000
      )
        throw Error();
      let bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      if (!(
        (bytes[0] === 255 && bytes[1] === 216) ||
        (bytes[0] === 137 && bytes[1] === 80) ||
        String.fromCharCode(...bytes.slice(8)) === "WEBP"
      ))
        throw Error();
      const bitmap = await createImageBitmap(file, {
        resizeWidth: 256,
        resizeQuality: "high",
      });
      const size = Math.min(bitmap.width, bitmap.height),
        canvas = document.createElement("canvas");
      canvas.width = canvas.height = 128;
      let ctx = canvas.getContext("2d");
      ctx.fillStyle = "#e7efe9";
      ctx.fillRect(0, 0, 128, 128);
      ctx.drawImage(
        bitmap,
        (bitmap.width - size) / 2,
        (bitmap.height - size) / 2,
        size,
        size,
        0,
        0,
        128,
        128,
      );
      bitmap.close();
      if (version === generation && picker.isConnected) {
        photo = canvas.toDataURL("image/jpeg", 0.86);
        draw();
      }
    } catch {
      if (picker.isConnected) {
        picker.value = "";
        notice(t("この画像は読み込めません", "Could not read this image"));
      }
    } finally {
      if (version === generation && picker.isConnected)
        $("#apply").disabled = false;
    }
  };
  draw();
}
