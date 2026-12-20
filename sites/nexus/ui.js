import { planContext, levels } from "/context.mjs";
import { digest, receive, send } from "/media.mjs";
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
  follow: "M10 5 3 12l7 7M3 12h11q7 0 7 7",
  star: "M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 18l-5.8 2.9 1.1-6.5-4.7-4.6 6.5-.9Z",
  panel: "M4 4H20V20H4ZM10 4V20",
  plus: "M12 4V20M4 12H20",
  ask: "M4 4H20V17H10L4 21Z",
  answer: "M4 20L9 19L21 7L17 3L5 15ZM14 6L18 10",
  moon: "M20 15A9 9 0 1 1 9 3A9 9 0 0 0 20 15Z",
  up: "M12 20V4M5 11L12 4L19 11",
  x: "M6 6L18 18M18 6L6 18",
  wallet: "M4 6H20V20H4V5L17 2V6M20 11H14V15H20",
  settings: "M3 7H9M13 7H21M3 17H13M17 17H21M9 5H13V9H9ZM13 15H17V19H13Z",
  down: "M6 9L12 15L18 9",
  route:
    "M5 18V8Q5 5 8 5H17M14 2L17 5L14 8M5 11H13Q18 11 18 16V21M15 18L18 21L21 18",
  code: "M7 7L2 12L7 17M17 7L22 12L17 17M14 4L10 20",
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
function compactEmp(n) {
  if (n % 10000 === 0) return emp(n);
  return (
    t("約", "≈") +
    (n / 1e6).toLocaleString(en ? "en" : "ja", { maximumFractionDigits: 2 }) +
    " EMP"
  );
}
function ledgerName(kind) {
  return (
    {
      mine: t("回答への評価報酬", "Answer reward"),
      grant: t("初回付与", "Welcome credit"),
      utility: t("配信・拡張", "Delivery and extras"),
      reserve: t("懸賞の確保", "Bounty reserved"),
      refund: t("懸賞の返還", "Bounty refund"),
      release: t("懸賞の受取", "Bounty received"),
      tip: t("チップ", "Tip"),
    }[kind] || t("取引", "Transaction")
  );
}
function whoLabel(r) {
  return r.previousRespondent || promptBy(r.p)?.kind === "follow"
    ? t("先ほどの回答者", "Same respondent")
    : r.alias;
}
function tipReason() {
  if (!data) return "";
  if (data.balance < 1e6)
    return t(
      "チップは1 EMPからです。回答に評価がつくと報酬を得られます。",
      "Tips start at 1 EMP. Rated answers can earn EMP.",
    );
  if (!data.transferUnlocked)
    return t(
      "登録から24時間後、または最初の回答報酬を受け取ると贈れます。",
      "Tips unlock after 24 hours or your first answer reward.",
    );
  return "";
}
function shortage(cost) {
  if (!data || cost * 1e6 <= data.balance) return "";
  return t(
    "あと" + emp(cost * 1e6 - data.balance) + "必要です",
    emp(cost * 1e6 - data.balance) + " more needed",
  );
}
let featured = null,
  sideRoot = "",
  pausedReply = null;
const offersOn = () => localStorage.getItem("whileWaiting:" + scope) !== "off";
let readReplies = new Set();
function historyButtons(hist, a) {
  const unread = new Set();
  let dirty = false;
  for (const r of data?.replies || []) {
    if (r.mine || readReplies.has(r.id)) continue;
    if (!a && r.p === active && !document.hidden) {
      readReplies.add(r.id);
      dirty = true;
    } else unread.add(r.p);
  }
  if (dirty)
    try {
      localStorage.setItem(
        "read:" + scope,
        JSON.stringify([...readReplies].slice(-600)),
      );
    } catch {}
  return hist
    .map((p) =>
      btn(
        "open",
        (!a && unread.has(p.id)
          ? '<span class="green" aria-label="' +
            t("未読", "Unread") +
            '">● </span>'
          : "") + e(p.body),
        p.id,
      ),
    )
    .join("");
}
function replyLanguage() {
  const code = localStorage.replyLanguage;
  return code && /^[a-z]{2,3}$/.test(code) ? code : en ? "en" : "ja";
}
let cfg = {
    kind: "adaptive",
    n: 3,
    lang: replyLanguage(),
    priority: 0,
    days: 1,
    bounty: 0,
    tag: "",
  },
  ask = 0,
  draft = $("textarea"),
  dialog = $("dialog");
function sigil(alias) {
  const bits = parseInt(alias.slice(-4), 16);
  let dots = "";
  for (let i = 0; i < 25; i++) {
    const x = i % 5,
      y = Math.floor(i / 5);
    if (i === 12 || bits & (1 << (y * 3 + Math.min(x, 4 - x))))
      dots += `<circle cx="${2 + x * 4}" cy="${2 + y * 4}" r="1.65"/>`;
  }
  return (
    '<svg viewBox="0 0 20 20" fill="currentColor" stroke="none">' +
    dots +
    "</svg>"
  );
}
let previousBalance;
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
  // Three strands meet at the center. Draw once per palette change.
  for (let i = 0; i < 84; i++) {
    const u = i / 83,
      phase = (u - 0.5) * 1.24;
    ctx.beginPath();
    for (let j = 0; j <= 240; j++) {
      const v = (j * Math.PI) / 120;
      const x =
        320 +
        (210 + 42 * Math.cos(phase * 4)) * Math.cos(v) +
        26 * Math.sin(v * 2 + phase);
      const y =
        170 +
        (90 + 18 * Math.cos(phase * 5)) * Math.sin(2 * v + phase) -
        25 * Math.cos(v);
      ctx.lineTo(x, y);
    }
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = 0.18 + 0.54 * Math.cos(u * Math.PI * 2) ** 6;
    ctx.stroke();
  }
  for (const chain of [
    [
      [17, 192],
      [48, 99],
      [128, 121],
      [195, 45],
      [255, 73],
    ],
    [
      [385, 258],
      [462, 304],
      [525, 236],
      [597, 254],
      [626, 143],
    ],
    [
      [364, 63],
      [422, 23],
      [540, 51],
      [576, 108],
    ],
  ]) {
    ctx.beginPath();
    for (const [x, y] of chain) ctx.lineTo(x, y);
    ctx.globalAlpha = 0.32;
    ctx.stroke();
    chain.forEach(([x, y], i) => {
      ctx.beginPath();
      ctx.arc(x, y, i % 2 ? 5 : 3, 0, Math.PI * 2);
      ctx.globalAlpha = 0.8;
      ctx.fill();
    });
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
const errors = () => ({
  FOLLOW_UNAVAILABLE: t(
    "元の会話を確認できず、送信できませんでした。",
    "Could not verify the original conversation. Nothing was sent.",
  ),
  NOT_FOUND: t(
    "この会話は終了したか、利用できません。",
    "Conversation closed or unavailable.",
  ),
  TRANSFER_LOCKED: t(
    "送金は登録24時間後、または初報酬後に可能です",
    "Transfers unlock after 24 hours or your first award",
  ),
  PIN_LIMIT: t("固定が上限を超えています", "Too many pins"),
  REFRESH_CONTEXT: t(
    "再読み込みして共有範囲を確認してください",
    "Refresh to review your shared history",
  ),
  INSUFFICIENT_EMP: t("EMPが不足しています", "Insufficient EMP"),
  CONFLICT: t(
    "操作できません。連投は5秒間隔、評価は1回までです。",
    "Check the limits. Replies every 5s, one rating only.",
  ),
  PRICE_CHANGED: t(
    "必要なEMPが変わりました。金額を確認して再送してください。",
    "EMP cost changed. Review before resending.",
  ),
  MEDIA_BUSY: t("混雑中は2 MiBまで送れます", "Busy. Limit 2 MiB per file."),
  BUDGET_PAUSE: t(
    "今月の利用枠に近づいたため新規受付を休止中です。",
    "Monthly usage limit near. New requests paused.",
  ),
  QUEUE_SATURATED: t("混雑中です。少し待ってください", "Busy. Retry shortly."),
  UNAVAILABLE: t(
    "一時的に利用できません。少し待ってからもう一度お試しください。",
    "Temporarily unavailable. Try again shortly.",
  ),
  LOGIN: t("再ログインしてください", "Sign in again"),
});
let blockedMonth,
  hiddenTimer,
  revision = "",
  wire,
  wireVersion = 0,
  readingLive = false;
function restoreFrame(frame) {
  if (typeof frame === "number") {
    if (!wire) throw Error("Missing base");
    return { ...wire, events: [], serverTime: frame };
  }
  if (!frame.v) return frame;
  if (frame.full) wire = frame.full;
  else {
    if (!wire || frame.b !== wireVersion) throw Error("Sync reset");
    const apply = (patch, rows) =>
      patch
        ? patch.map((x) => {
            if (typeof x !== "number") return x;
            if (!rows[x]) throw Error("Missing row");
            return rows[x];
          })
        : rows;
    wire = {
      ...wire,
      ...frame.m,
      prompts: apply(frame.p, wire.prompts),
      replies: apply(frame.r, wire.replies),
      events: frame.e || [],
      serverTime: frame.t,
    };
  }
  wireVersion = frame.v;
  return { ...wire };
}
// A superseded read can advance the decoder before its result reaches the UI.
// Only suppress a tick if this exact decoded snapshot is on screen. Sharing
// the prompts array says nothing about new replies, ratings or wallet changes.
const framesInUse = new WeakMap();
function decodeSnapshot(frame, current) {
  if (typeof frame === "number" && wire && framesInUse.get(current) === wire)
    return { unchanged: true, serverTime: frame };
  const next = restoreFrame(frame);
  if (wire) framesInUse.set(next, wire);
  return next;
}
// The first request carries the prompt ID. A repeat refers only to that
// socket's last wait target. Reconnects must send the full path again.
function packRead(path, socket) {
  const [id, flag] = path.slice("sync/events?cursor=".length).split("&");
  const last = socket.waitingFor;
  socket.waitingFor = flag?.startsWith("wait=") ? flag : null;
  if (!flag) return Number(id);
  if (path.includes("&typing=")) return path;
  if (flag === "work=1") return "a" + id;
  return last === flag ? "w" + id : path;
}
let postLogin = false;
// A slow upgrade can straddle the entire first exchange. For one short
// window per connection, reuse the existing loop at the foreground cadence.
// Never create a second timer or send a parallel HTTP read.
function bridgeOpening(socket, now, foregroundWait, limited) {
  if (!foregroundWait || limited || socket?.readyState !== 0) return false;
  socket.bridgeUntil ??= now + 10000;
  socket.bridgeTicks ??= 0;
  if (now >= socket.bridgeUntil || socket.bridgeTicks >= 8) return false;
  socket.bridgeTicks++;
  return true;
}
let streamSocket,
  retryLive = 0,
  seq = 0;
const pendingReads = new Map();
function stopLive() {
  const s = streamSocket;
  streamSocket = null;
  wire = null;
  wireVersion = 0;
  readingLive = false;
  if (s) s.close();
  for (const done of [...pendingReads.values()]) done(null);
}
function liveRead(path, body, token) {
  if (
    (!data && !postLogin) ||
    document.hidden ||
    data?.pressure >= 3 ||
    Date.now() < retryLive ||
    !window.WebSocket
  )
    return null;
  if (!streamSocket) {
    try {
      const s = (streamSocket = new WebSocket(
        "wss://" + location.host + "/api/live",
      ));
      s.onclose = (event) => {
        if (s === streamSocket) {
          retryLive = event.reason === "renew" ? 0 : Date.now() + 60000;
          stopLive();
        }
      };
      s.onmessage = (e) => {
        if (s !== streamSocket) return;
        try {
          const [key, status, body] = JSON.parse(e.data);
          const done = pendingReads.get(key);
          if (!done) return;
          const v =
            status === 200 && done.sync ? decodeSnapshot(body, data) : body;
          done({ ok: status === 200, json: async () => v });
        } catch {
          stopLive();
        }
      };
    } catch {
      retryLive = Date.now() + 60000;
    }
  }
  if (!path || !streamSocket) return null;
  // Use HTTPS while connecting, including the first post-login refresh.
  // Keep the socket alive so subsequent polls and writes can share it.
  if (streamSocket.readyState === 0) return null;
  const syncPath = path.startsWith("sync/");
  if (syncPath && readingLive && streamSocket.readyState === 1) {
    // A write can finish while a previous refresh is still on the wire.
    // Give that frame a short window to finish before falling back to HTTPS.
    const s = streamSocket;
    return new Promise((resolve) => {
      const resume = () => {
        if (readingLive && s === streamSocket) return;
        clearTimeout(timer);
        s.removeEventListener("message", resume);
        resolve(s === streamSocket ? liveRead(path) : null);
      };
      const timer = setTimeout(() => {
        s.removeEventListener("message", resume);
        resolve(null);
      }, 450);
      s.addEventListener("message", resume);
    });
  }
  if (
    streamSocket.readyState !== 1 ||
    pendingReads.size >= 2 ||
    (syncPath && readingLive)
  )
    return null;
  if (syncPath) readingLive = true;
  return new Promise((resolve) => {
    const key = ++seq;
    const timeout = setTimeout(() => {
      retryLive = Date.now() + 60000;
      stopLive();
    }, 6500);
    pendingReads.set(key, (value) => {
      pendingReads.delete(key);
      if (syncPath) readingLive = false;
      clearTimeout(timeout);
      resolve(value);
    });
    try {
      pendingReads.get(key).sync = syncPath;
      streamSocket.send(
        JSON.stringify(
          body
            ? [key, path, body, token, 1]
            : syncPath
              ? [key, packRead(path, streamSocket), wireVersion]
              : [key, path],
        ),
      );
    } catch {
      stopLive();
    }
  });
}
window.addEventListener("pagehide", stopLive);
document.addEventListener("visibilitychange", () => {
  clearTimeout(hiddenTimer);
  if (document.hidden) hiddenTimer = setTimeout(stopLive, 15000);
});
async function api(path, payload, requestKey) {
  let headers = { "X-NE3XS-Client": "1" },
    init = { headers };
  if (payload) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = requestKey || crypto.randomUUID();
    init.method = "POST";
    init.body = JSON.stringify(payload);
    if (["prompt", "reply"].includes(path) && AbortSignal.timeout)
      init.signal = AbortSignal.timeout(20000);
  }
  if (["finish", "logout"].includes(path)) {
    stopLive();
    revision = "";
  }
  if (path.startsWith("sync/") || path === "finish")
    headers["X-NE3XS-UI"] = "simple";
  if (
    path.startsWith("sync/") &&
    path.includes("&wait=") &&
    firstOffer === active
  )
    headers["X-NE3XS-Offer"] = "1";
  if (path.startsWith("sync/")) headers["X-NE3XS-Revision"] = revision || "-";
  let res =
      (payload &&
        ["prompt", "reply", "mode", "skip", "rate", "close"].includes(path) &&
        init.body.length < 85000 &&
        (await liveRead(path, init.body, headers["Idempotency-Key"]))) ||
      (!payload &&
        /^(sync\/events|rtc\/list)\?/.test(path) &&
        (await liveRead(path))) ||
      (await fetch("/api/" + path, init)),
    v = await res.json();
  if (!res.ok) {
    let err = new Error(errors()[v.error] || v.error);
    err.code = v.error;
    if (v.error === "PRICE_CHANGED") setTimeout(() => sync(true), 0);
    throw err;
  }
  if (path === "finish") postLogin = true;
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
// Reuse the same form, validation and submission guard for contextual controls.
let surface = null,
  submitting = false;
function positionPanel() {
  if (!surface || surface.inline || !dialog.open) return;
  const r = surface.trigger()?.getBoundingClientRect();
  if (!r) return;
  const vp = window.visualViewport;
  const width = vp?.width ?? innerWidth,
    height = vp?.height ?? innerHeight,
    left = vp?.offsetLeft ?? 0,
    top = vp?.offsetTop ?? 0;
  dialog.style.maxHeight = Math.max(96, height - 20) + "px";
  const w = dialog.offsetWidth,
    h = dialog.offsetHeight;
  const x = Math.max(
    left + 10,
    Math.min(left + width - w - 10, r.left + (r.width - w) / 2),
  );
  const y = r.bottom + h + 12 < top + height ? r.bottom + 8 : r.top - h - 8;
  dialog.style.left = x + "px";
  dialog.style.top =
    Math.max(top + 8, Math.min(top + height - h - 8, y)) + "px";
}
function restorePanel() {
  if (!surface) return;
  surface.trigger()?.setAttribute("aria-expanded", "false");
  surface = null;
  dialog.className = "";
  dialog.style.removeProperty("max-height");
  dialog.style.removeProperty("top");
  dialog.style.removeProperty("left");
  if (dialog.parentNode !== document.body) document.body.append(dialog);
}
function dismissPanel() {
  if (!surface) return true;
  if (submitting) return false;
  if (
    surface.kind === "follow" &&
    $("#followBody")?.value.trim() &&
    !confirm(t("書きかけの内容を破棄しますか？", "Discard your draft?"))
  )
    return false;
  const trigger = surface.trigger();
  dialog.close();
  restorePanel();
  trigger?.focus({ preventScroll: true });
  return true;
}
function panel(kind, trigger, title, body, submit, fn) {
  return sheet(title, body, submit, fn, {
    kind,
    trigger,
    inline: kind === "follow",
  });
}
const byAction = (action, id) => () =>
  all('#feed [data-a="' + action + '"]').find(
    (el) => el.dataset.id === (id || ""),
  );
new ResizeObserver(positionPanel).observe(dialog);
window.addEventListener("resize", positionPanel);
window.visualViewport?.addEventListener("resize", positionPanel);
window.visualViewport?.addEventListener("scroll", positionPanel);
$("#scroll").addEventListener("scroll", positionPanel, { passive: true });
document.addEventListener(
  "click",
  (ev) => {
    if (!surface || dialog.contains(ev.target)) return;
    const same = surface.trigger()?.contains(ev.target);
    if (
      surface.kind === "follow" &&
      !ev.target.closest("button,a,select,input,textarea")
    )
      return;
    if (!dismissPanel() || same) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  },
  true,
);
document.addEventListener(
  "keydown",
  (ev) => {
    if (surface && !ev.isComposing && ev.key === "Escape") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      dismissPanel();
    }
  },
  true,
);
dialog.addEventListener("close", () => {
  if (!dialog.open) restorePanel();
});
function sheet(title, body, submit, fn, presentation = null) {
  if (surface) {
    dialog.close();
    restorePanel();
  }
  surface = presentation;
  $("#sheet > .estimate")?.remove();
  $("#fields").oninput = null;
  $("#fields").onchange = null;
  $("#fields").scrollTop = 0;
  $("#sheet h2").textContent = title;
  $("#fields").innerHTML = body;
  $("#apply").disabled = false;
  $("#apply").hidden = !submit;
  $("#apply").textContent = submit || "";
  cb = fn;
  if (surface) {
    dialog.className =
      "panel " + surface.kind + (surface.inline ? " embedded" : " floating");
    if (surface.inline) $("#composer").before(dialog);
    surface.trigger()?.setAttribute("aria-expanded", "true");
    dialog.show();
    positionPanel();
    if (surface.inline)
      requestAnimationFrame(() => {
        if (surface !== presentation) return;
        dialog.scrollIntoView({ block: "nearest" });
      });
  } else dialog.showModal();
  $("#fields").scrollTop = 0;
}
$("#x").onclick = () => (surface ? dismissPanel() : dialog.close());
$("#sheet").onsubmit = async (ev) => {
  ev.preventDefault();
  if (!cb || submitting || $("#apply").disabled) return;
  submitting = true;
  $("#apply").disabled = true;
  try {
    if ((await cb(Object.fromEntries(new FormData(ev.target)))) === false)
      return;
    dialog.close();
  } catch (err) {
    notice(err.message);
  } finally {
    submitting = false;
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
  let credential = ["login", "erase"].includes(kind)
    ? await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(a.options),
      })
    : await navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(a.options),
      });
  const accountScope = scope;
  const finished = await api("finish", {
    credential: credential.toJSON(),
    ...(kind === "signup" ? { lang: cfg.lang } : {}),
    challenge: a.challenge,
  });
  if (kind === "erase" && finished.deleted) {
    syncGeneration++;
    data = null;
    scope = "";
    archive = [];
    stopLive();
    try {
      for (const key of ["read:", "portrait:", "whileWaiting:", "rewardHint:"])
        localStorage.removeItem(key + accountScope);
      const tx = (await dbp).transaction("archive", "readwrite");
      tx.objectStore("archive").delete(accountScope);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = reject;
      });
    } catch {
      alert(
        t(
          "退会しました。端末のサイトデータはブラウザ設定から消去してください。",
          "Deleted. Clear local site data in browser settings.",
        ),
      );
    }
    history.replaceState(null, "", "/#deleted");
    location.reload();
    return;
  }
  await sync(true, finished.starter);
  if (kind !== "add" && draft.value.trim() && mode === "ask")
    dialog.addEventListener("close", () => draft.focus(), { once: true });
}
// Remember the exact action, never infer consent to post from a non-empty draft.
let intent = null;
dialog.addEventListener("close", () => {
  if (!dialog.open) intent = null;
});
async function completeAuth(kind) {
  const pending = intent;
  const button = $("#apply"),
    original = button.textContent;
  if (kind === "signup") {
    button.textContent = t("パスキーを確認中…", "Verifying passkey…");
    button.setAttribute("aria-busy", "true");
  }
  try {
    await auth(kind);
  } finally {
    if (kind === "signup") {
      button.removeAttribute("aria-busy");
      if ($("#age")) button.textContent = original;
    }
  }
  if (!pending || intent !== pending || !dialog.open || !data) return;
  intent = null;
  if (mode !== pending.mode) {
    await api("mode", {
      mode: pending.mode,
      lang: data.lang.split(","),
      tags: data.tags,
    });
    await sync(true);
  }
  if (!dialog.open || !data || mode !== pending.mode) return;
  dialog.close();
  if (
    pending.mode === "ask" &&
    pending.body === draft.value &&
    pending.body.trim()
  ) {
    $("#composer").requestSubmit();
  }
  return false;
}
function signin(next = null) {
  intent = next;
  sheet(
    t("NE3XSに参加", "Join NE3XS"),
    "<p>" +
      t(
        "初回はパスキーで無料登録。名前は相手に表示されません。",
        "New here? Create a passkey to join for free. You appear anonymously.",
      ) +
      "</p>" +
      btn(
        "login",
        next?.mode === "ask"
          ? t("登録済みの方はログインして送信", "Sign in and send")
          : t("パスキーでログイン", "Sign in with a passkey"),
      ) +
      '<label class="consent"><input required id="age" type="checkbox"><span>' +
      t(
        "18歳以上で、利用規約に同意し、プライバシーポリシーを確認しました",
        "I am 18 or older, agree to the Terms and have read the Privacy Policy.",
      ) +
      "</span></label>" +
      terms(),
    next?.mode === "ask"
      ? estimate(cfg)
        ? t("登録して確認", "Sign up and review")
        : t("登録して送信", "Sign up and send")
      : t("パスキーを作成", "Create a passkey"),
    () => completeAuth("signup"),
  );
}
function terms() {
  return (
    '<div class="policies">' +
    btn("terms", t("利用規約", "Terms")) +
    btn("privacy", t("プライバシー", "Privacy")) +
    "</div>"
  );
}
const policyText = {
  terms: [
    [
      "利用資格",
      "Eligibility",
      "NE3XSは18歳以上の方のための無料サービスです。利用規約に同意し、プライバシーポリシーを確認して登録してください。パスキーは本人が管理し、貸与・共有しないでください。",
      "NE3XS is free for people aged 18+. Accept the terms and read the privacy policy before registering. Keep passkeys private.",
    ],
    [
      "会話と評価",
      "Conversations and ratings",
      "現在の回答者は人間です。質問と選択した文脈は複数の回答者に届き、続きも新しい人に共有されることがあります。投稿の権利は投稿者に残り、運営に配信・表示・安全対応に必要な利用を許諾します。回答の評価は利用者が行います。回答の有無・速さ・正確さは保証しません。",
      "Humans answer. Multiple recipients, including new ones on follow-ups, may see prompts and shared context. You retain your rights and allow delivery, display and safety processing. Users rate answers. Replies, speed and accuracy are not guaranteed.",
    ],
    [
      "禁止事項と対処",
      "Rules and actions",
      "個人情報の投稿、嫌がらせ、脅迫、なりすまし、同意のない性的画像、児童の性的搾取、違法行為、権利侵害、スパム、不正なEMP獲得は禁止します。不快な相手はブロックできます。通報は記録のみです。相手からの配信を止めるにはブロックしてください。",
      "No personal data in posts, harassment, threats, impersonation, nonconsensual intimate media, child sexual exploitation, illegal content, infringement, spam or EMP abuse. You can block others. Reports are recorded only. Block a person to prevent further matches.",
    ],
    [
      "EMPと退会",
      "EMP and closure",
      "EMPはサービス内の無償ポイントで、購入・換金・外部売買はできません。消費量と獲得条件は需給等で変動します。退会で残高と利用権を失い、復元できません。",
      "EMP is a free in-service point. No purchase, cash redemption or external sale. Costs and rewards vary. Closing your account permanently ends access to the balance.",
    ],
    [
      "変更・中断",
      "Changes and interruptions",
      "保守、安全確保、容量制限で機能や提供を制限・中断する場合があります。重要な変更は適用前にサイト内でお知らせします。日本法に従い、法令で認められる権利を制限しません。",
      "Maintenance, safety or capacity may interrupt service. Material changes will be announced on site in advance. Japanese law applies. Statutory rights are preserved.",
    ],
  ],
  privacy: [
    [
      "運営と利用目的",
      "Operator and purposes",
      "NE3XS運営は認証、配信、EMP計算、不正防止、利用状況の集計に情報を使用します。広告販売やAIによる会話監視は行いません。",
      "NE3XS uses data for authentication, routing, EMP, abuse prevention and usage statistics. No ad sales or AI monitoring of chats.",
    ],
    [
      "認証・通信",
      "Authentication and network",
      "パスキーの公開鍵・識別子、年齢同意、最長30日のセッションCookieを利用します。秘密鍵や生体情報は受け取りません。接続元IPから不正防止用の照合値を作成します。登録時のネットワーク照合値は原則24時間後から順次削除します。ChatGPT Sitesの基盤が通信や保存を処理します。",
      "We use public keys, credential IDs, age consent and a session cookie lasting up to 30 days. No private keys or biometric data. IP-derived abuse prevention values for registration are cleared after about 24 hours. ChatGPT Sites handles traffic and storage.",
    ],
    [
      "共有と保存期間",
      "Sharing and retention",
      "投稿・共有文脈を配信相手に表示します。本文は受付期限後24時間から順次消去し、参照される部分は最後の参照先の期限後24時間まで保持します。言語・タグ・長さ・評価・スキップ等を配信に使用します。日別利用状況や回答操作の時間を本文抜きで集計し、過去分は月別にまとめます。",
      "Recipients see posts and shared context. Cleanup starts 24 hours after expiry of the last referencing question. Routing uses language, tags, length, ratings and skips. Daily activity and estimated answering time are aggregated without text, then summarized monthly.",
    ],
    [
      "通報とブロック",
      "Reports and blocking",
      "通報時は理由と対象投稿を記録し、30日後に順次削除します。個別の確認・返信は行いません。通報だけで相手の利用は停止しません。旧問い合わせ記録も受付から30日後に順次削除します。",
      "Reports record the reason and post for cleanup after 30 days. No individual review, reply or automatic suspension. Legacy support records follow the same retention period.",
    ],
    [
      "メディア",
      "Media",
      "相互同意のうえ、直接接続では相手にIPが伝わる場合があります。外部中継を選ぶとppng.ioにIP・サイズ・暗号文が渡ります。NE3XSは画像・音声をサーバーに保存しません。外部事業者による国外での処理があり得ます。",
      "With consent, direct connections can expose your IP to the peer. Optional ppng.io relay receives IP, size and ciphertext. NE3XS does not store media on its server. Providers may process data abroad.",
    ],
    [
      "削除・開示等",
      "Deletion and access",
      "アカウントから退会すると登録鍵・セッション・自分の投稿本文を削除し利用を停止します。照合用の無効ID、取引・監査記録は整合性維持のため運用中保持します。通報等は上記の期間保持します。相手の控え、引用、別端末の履歴や保存済みファイル、端末のパスキーは消えません。",
      "Closure removes registered keys, sessions and your post text. Disabled identifiers, transaction and audit records remain during operation for integrity. Report retention still applies. Quotes, others’ copies, other devices, downloads and device passkeys remain.",
    ],
  ],
};
function policy(name) {
  sheet(
    name === "terms"
      ? t("利用規約", "Terms")
      : t("プライバシーポリシー", "Privacy policy"),
    '<div class="legal"><small>NE3XS · 2026-12-20</small>' +
      policyText[name]
        .map(([j, h, x, y]) => "<h3>" + t(j, h) + "</h3><p>" + t(x, y) + "</p>")
        .join("") +
      "</div>" +
      terms() +
      (!data ? btn("join", t("登録・ログインへ", "Sign up or sign in")) : ""),
  );
  dialog.scrollTop = 0;
}
function deepLink() {
  const a = location.hash.slice(1);

  if (a === "privacy" || a === "terms") policy(a);
}
window.addEventListener("hashchange", deepLink);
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
  if (save)
    await new Promise((resolve, reject) => {
      const tx = store.transaction;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      store.put(saved, accountScope);
    });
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
let lastWork = -Infinity,
  touched = -Infinity,
  sentPulse = -Infinity,
  editing = "";
draft.addEventListener("input", () => {
  editing = mode === "answer" && draft.value.trim() ? active : "";
  touched = performance.now();
  updateSend();
});
function writingHint() {
  const now = performance.now();
  if (
    !active ||
    editing !== active ||
    !draft.value.trim() ||
    now - touched > 4000 ||
    now - sentPulse < 3000
  )
    return "";
  sentPulse = now;
  return "&typing=" + active;
}
for (const event of ["input", "pointerdown", "keydown", "wheel", "touchmove"])
  document.addEventListener(
    event,
    () => {
      if (!document.hidden && mode === "answer" && active)
        lastWork = performance.now();
    },
    { passive: true },
  );
let clockOffset = 0;
const serverSeconds = () => (Date.now() + clockOffset) / 1000;
let syncGeneration = 0,
  syncing = false;
let firstOffer = "";
async function sync(force = false, starter) {
  if (!force && (!data || document.hidden || busy || syncing)) return;
  const generation = ++syncGeneration;
  syncing = true;
  try {
    const offer =
      data &&
      mode === "ask" &&
      active &&
      !document.hidden &&
      offersOn() &&
      !selected.length &&
      !data.replies.some((r) => r.p === active && !r.mine) &&
      !data.prompts.some(
        (p) => p.id === active && (p.closed || p.expires <= serverSeconds()),
      );
    const offered = offer && active;
    let v =
      starter ||
      (await api(
        "sync/events?cursor=" +
          cursor +
          (offer
            ? "&wait=" + active
            : mode === "answer" &&
                active &&
                !document.hidden &&
                performance.now() - lastWork < 30000
              ? "&work=1" + writingHint()
              : ""),
      ));
    if (generation !== syncGeneration) return;
    if (offered && offered === firstOffer) firstOffer = "";
    if (offline) force = true;
    offline = false;
    // Clock updates must not trigger a redraw while the user is reading.
    if (Number.isFinite(v.serverTime)) clockOffset = v.serverTime - Date.now();
    delete v.serverTime;
    if (v.unchanged) {
      if (force || offline) render();
      return;
    }
    revision = v.revision || "";
    delete v.revision;
    if (!data || scope !== v.local) {
      archive = [];
      cursor = 0;
      if (scope && scope !== v.local) reset();
      featured = null;
      sideRoot = "";
      pausedReply = null;
      scope = v.local;
      readReplies = new Set();
      try {
        readReplies = new Set(
          JSON.parse(localStorage.getItem("read:" + scope) || "[]"),
        );
      } catch {}
      // Only clear this account's retired device-local profile thumbnail.
      localStorage.removeItem("portrait:" + scope);
      if (!starter) await cache(false, generation).catch(() => {});
      if (generation !== syncGeneration) return;
    }
    cursor = v.events.at(-1)?.id || cursor;
    if (
      data &&
      !force &&
      data.local === v.local &&
      v.replies.some(
        (r) =>
          !r.mine &&
          r.p !== active &&
          !data.replies.some((old) => old.id === r.id),
      )
    )
      notice(
        sideRoot
          ? t("自分の質問に回答が届きました", "Your question has a reply")
          : t("別の質問に回答が届きました", "Another question has a reply"),
      );
    else if (data?.local === v.local && !document.hidden) {
      const mine = v.history.find((h) => h.kind === "mine" && h.delta > 0);
      if (
        mine &&
        !data.history.some(
          (h) =>
            h.kind === "mine" && h.at === mine.at && h.delta === mine.delta,
        )
      )
        notice(
          t("あなたの回答が評価されました　+", "Your reply earned +") +
            emp(mine.delta),
        );
      else if (
        v.prompts.some(
          (p) =>
            p.returningToMe &&
            !p.mine &&
            !data.prompts.some((x) => x.id === p.id),
        )
      )
        notice(
          t(
            "あなたの回答から会話が続いています",
            "Someone followed up on your answer",
          ),
        );
    }
    // An unchanged HTTP revision or socket tick has already returned above.
    const changed =
      force ||
      v.prompts !== data?.prompts ||
      v.replies !== data?.replies ||
      Object.keys(v).some((k) => k !== "events" && v[k] !== data?.[k]);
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
    if (v.pressure >= 3 || (data && v.local !== data.local)) stopLive();
    blockedMonth =
      v.pressure === 3 ? new Date().toISOString().slice(0, 7) : null;
    if (v.pressure === 3 && data?.pressure !== 3) notice(errors().BUDGET_PAUSE);
    data = v;
    if (
      sideRoot &&
      (v.mode !== "ask" || !v.prompts.some((x) => x.id === active && !x.mine))
    ) {
      const root = sideRoot;
      sideRoot = "";
      reset();
      if (v.mode === "ask") active = root;
    }
    if (
      pausedReply &&
      !v.prompts.some((x) => x.id === pausedReply.id && !x.closed)
    )
      pausedReply = null;
    if (pausedReply && v.replies.some((r) => r.mine && r.p === pausedReply.id))
      pausedReply = null;
    mode = sideRoot ? "answer" : v.mode === "idle" ? "ask" : v.mode;
    if (!streamSocket) liveRead(null);
    if (!changed && !force) return;
    if (active && !promptBy(active)) reset();
    let dirty = false;
    const byPrompt = new Map();
    for (const r of v.replies) {
      if (!byPrompt.has(r.p)) byPrompt.set(r.p, []);
      byPrompt.get(r.p).push(r);
    }
    for (let p of v.prompts.filter((p) => p.mine).reverse()) {
      let item = { ...p, replies: byPrompt.get(p.id) || [] };
      const i = archive.findIndex((x) => x.id === p.id);
      if (i >= 0 && JSON.stringify(archive[i]) === JSON.stringify(item))
        continue;
      dirty = true;
      if (i >= 0) archive[i] = item;
      else archive.unshift(item);
      archive = archive.slice(0, 150);
    }
    if (dirty)
      void cache(true).catch(() =>
        notice(t("端末に履歴を保存できません", "Could not save local history")),
      );
    if (generation !== syncGeneration) return;
    render();
    if (arrived.size)
      for (const node of all("#feed .replyText"))
        if (arrived.has(node.dataset.reply)) revealText(node);
  } catch (err) {
    if (generation !== syncGeneration) return;
    if (err.code === "LOGIN") {
      stopLive();
      revision = "";
      mode = "ask";
      featured = null;
      sideRoot = "";
      pausedReply = null;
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
    if (generation === syncGeneration) {
      syncing = false;
      postLogin = false;
    }
  }
}
const promptBy = (id) =>
  data?.prompts.find((x) => x.id === id) || archive.find((x) => x.id === id);
function estimate(v) {
  return (
    (data?.fee ?? 0) +
    v.bounty +
    [0, 2, 5][v.priority] +
    2 * (v.days - 1) +
    (v.kind === "multicast"
      ? Math.max(0, v.n - 3)
      : v.kind === "broadcast"
        ? v.n > 15
          ? 20
          : 10
        : 0) +
    (selected.length > 64 ||
    new TextEncoder().encode(selected.join("")).length > 65536
      ? 8
      : selected.length > 32 ||
          new TextEncoder().encode(selected.join("")).length > 32768
        ? 3
        : 0)
  );
}
function price() {
  let bytes = new TextEncoder().encode(selected.join("")).length;
  const amount = estimate(cfg);
  $("#price").textContent =
    mode !== "ask"
      ? ""
      : amount
        ? amount + " EMP"
        : data?.balance === 0
          ? t("質問は無料", "Free to ask")
          : "";
  $("#context").textContent = selected.length
    ? t("引用する回答 ", "Quoted replies ") +
      selected.length +
      "/" +
      (selected.length > 64 ||
      new TextEncoder().encode(selected.join("")).length > 65536
        ? 8
        : selected.length > 32 || bytes > 32768
          ? 64
          : 32) +
      " · " +
      bytes +
      " B"
    : "";
  $("#amount").innerHTML =
    icon("wallet") +
    (mode === "answer"
      ? t("報酬希望", "Request") + (ask ? " " + ask : "")
      : t("懸賞", "Bounty") + (cfg.bounty ? " " + cfg.bounty : ""));
  $("#amount").hidden = !data;
  $("#options").innerHTML = icon("settings") + t("配信設定", "Options");
  $("#options").hidden = mode === "answer";
  showChoices();
  if (!$("#deliveryOptions").hidden) {
    const cost = amount;
    const extra = 2 * (cfg.days - 1);
    const base = cost - extra - [0, 2, 5][cfg.priority] - cfg.bounty;
    const breakdown = [
      base ? t("基本・文脈 ", "Base & context ") + base : "",
      cfg.priority ? t("優先度 ", "Priority ") + [0, 2, 5][cfg.priority] : "",
      extra ? t("期間 ", "Duration ") + extra : "",
      cfg.bounty ? t("懸賞 ", "Bounty ") + cfg.bounty : "",
    ].filter(Boolean);
    $("#costDetail").textContent =
      shortage(cost) ||
      (breakdown.length
        ? breakdown.join(" + ") + " EMP"
        : t("標準・1日は追加消費なし", "Standard for 1 day · no extra EMP"));
  }
  return amount;
}
function timeLeft(expires) {
  const mins = Math.max(1, Math.ceil((expires - serverSeconds()) / 60));
  const label =
    mins >= 60 ? Math.floor(mins / 60) + t("時間", "h") : mins + t("分", "m");
  return t("残り" + label, label + " left");
}
function replyBy(id) {
  return (
    data?.replies.find((r) => r.id === id && r.p === active) ||
    promptBy(active)?.replies?.find((r) => r.id === id)
  );
}
function moreBtn(id) {
  return (
    '<button type="button" class="more" data-a="more" data-id="' +
    e(id) +
    '" aria-label="' +
    t("その他の操作", "More actions") +
    '">•••</button>'
  );
}
function threadHistory(items, trimmed, expanded = false, id = "", pinned = []) {
  const count = items.length / 2;
  const summary =
    t(
      "これまでの会話 · " + count + "往復",
      "Conversation · " + count + " exchanges",
    ) + (trimmed ? t("（一部省略）", " (shortened)") : "");
  const root =
    count > 1 ? '<span class="rootPreview">' + e(items[0]) + "</span>" : "";
  return (
    '<details class="prior pathHistory" data-thread="' +
    e(id) +
    '" ' +
    (expanded ? "open" : "") +
    "><summary>" +
    summary +
    pinned
      .map(
        (i) =>
          '<span class="pinSummary">' +
          t("固定 · ", "Pinned · ") +
          e(items[2 * i]) +
          "</span>",
      )
      .join("") +
    root +
    "</summary>" +
    items
      .map(
        (text, i) =>
          "<div><strong>" +
          (pinned.includes(Math.floor(i / 2))
            ? t("固定 · ", "Pinned · ")
            : "") +
          (i % 2 ? t("回答", "Answer") : t("質問", "Question")) +
          "</strong><span>" +
          e(text) +
          "</span></div>",
      )
      .join("") +
    "</details>"
  );
}
let waitTimer;
function invitation(q, side = false, paused = false) {
  const label = paused
    ? t("書きかけの回答", "Unsent reply")
    : q.returningToMe || q.kind === "follow"
      ? t("あなたへの続きの質問", "A follow-up for you")
      : side
        ? t(
            "返信を待つ間に、ひとつ答えてみる？",
            "Want to answer while you wait?",
          )
        : t("新しい質問", "New question");
  const meta = [
    e(q.tag),
    q.rescue
      ? t(
          "初回答の評価報酬 ×" + q.rescue + "（上限あり）",
          "First reply ×" + q.rescue + " (capped)",
        )
      : data.premium
        ? t("需給加算あり", "Demand bonus")
        : "",
    q.bounty ? t("懸賞 ", "Bounty ") + emp(q.bounty) : "",
    side ? "" : timeLeft(q.expires),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    '<article class="incoming solo" data-card="' +
    e(q.id) +
    '"><div class="entryTag">' +
    icon("ask") +
    label +
    '</div><div class="previewText">' +
    e(q.body) +
    "</div>" +
    (meta ? "<small>" + meta + "</small>" : "") +
    '<div class="choices">' +
    btn(
      "open",
      paused ? t("続きを書く", "Resume") : t("回答する", "Answer"),
      q.id,
    ) +
    (paused ? "" : btn("skip", t("スキップ", "Skip"), q.id)) +
    "</div></article>"
  );
}
function backToQuestion(keep) {
  const id = sideRoot;
  const unread =
    data?.replies.filter(
      (r) => r.p === id && !r.mine && !readReplies.has(r.id),
    ) || [];
  if (keep) pausedReply = { root: id, id: active, text: draft.value, ask };
  else pausedReply = null;
  sideRoot = "";
  reset();
  active = id;
  mode = "ask";
  render();
  if (unread.length)
    for (const n of all("#feed .replyText")) {
      if (unread.some((r) => r.id === n.dataset.reply)) revealText(n);
    }
  $("#scroll").scrollTop = 0;
}

function render() {
  if (mode !== "ask" && !$("#deliveryOptions").hidden) closeDelivery();
  if (
    previousPrompt !== active ||
    !data ||
    !data.prompts.some(
      (p) => p.id === active && !p.closed && p.expires > serverSeconds(),
    )
  ) {
    resetPeer();
    previousPrompt = active;
  }
  let a = mode === "answer",
    p = promptBy(active),
    thread = !!p || mode !== "ask",
    mine = data?.prompts.filter((p) => p.mine) || [],
    answered = new Set(data?.replies.filter((r) => r.mine).map((r) => r.p)),
    inbox =
      data?.prompts.filter(
        (p) => !p.mine && !p.closed && p.expires > serverSeconds(),
      ) || [];
  const clock = serverSeconds();
  const rank = (p) =>
    p.kind !== "adaptive"
      ? 0
      : clock - p.created >= 1800
        ? -3
        : clock - p.created >= 420 && clock - p.created < 540
          ? -2
          : clock - p.created < 120
            ? -1
            : 0;
  const queue = inbox
    .filter((x) => !x.covered && !answered.has(x.id))
    .sort(
      (a, b) =>
        Number(!!b.returningToMe || b.kind === "follow") -
          Number(!!a.returningToMe || a.kind === "follow") ||
        rank(a) - rank(b) ||
        a.created - b.created,
    );
  document.documentElement.lang = en ? "en" : "ja";
  const title = t(
    "NE3XS · 誰かに、聞いてみよう。",
    "NE3XS · What’s on your mind?",
  );
  if (document.title !== title) document.title = title;
  $("#new").innerHTML = icon("plus") + t("新しい質問", "New question");
  $("#wallet").innerHTML =
    icon("wallet") +
    t("ウォレット", "Wallet") +
    "<b>" +
    (data ? compactEmp(data.balance) : "— EMP") +
    "</b>";
  if (
    data &&
    previousBalance != null &&
    previousBalance !== data.balance &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    $("#wallet").animate(
      [{ backgroundColor: "var(--tint)" }, { backgroundColor: "transparent" }],
      850,
    );
  previousBalance = data?.balance;
  $("#settings").innerHTML = icon("settings") + t("設定", "Settings");
  $("#account").textContent = data
    ? t("アカウント", "Account")
    : t("ログイン", "Sign in");
  $("#account").ariaLabel = data
    ? t("アカウント", "Account")
    : t("ログイン", "Sign in");
  $("#language").ariaLabel = en ? "日本語に切り替え" : "Switch to English";
  $("#x").ariaLabel = $("#hide").ariaLabel = t("閉じる", "Close");
  document.body.classList.toggle("guest", !data);
  if (!data && document.body.classList.contains("open")) closeDrawer();
  $("#menu").ariaLabel = data
    ? t("履歴と設定", "History and settings")
    : t("設定", "Settings");
  $("#menu").innerHTML = icon(data ? "panel" : "settings");
  $("#send").ariaLabel = t("送信", "Send");

  $("#language").textContent = en ? "JA" : "EN";
  for (const item of all("#model button")) {
    item.textContent =
      item.dataset.id === "ask" ? t("質問", "Ask") : t("回答", "Answer");
    item.classList.toggle("active", item.dataset.id === mode);
    item.setAttribute("aria-pressed", String(item.dataset.id === mode));
  }
  $("#model").ariaLabel = t(
    "質問・回答の切り替え",
    "Switch between ask and answer",
  );
  $("#histLabel").textContent = a
    ? t("回答した質問", "My replies")
    : t("最近の質問", "Recent");
  let hist = a
    ? inbox.filter((x) => answered.has(x.id))
    : [...mine, ...archive.filter((x) => !mine.some((y) => y.id === x.id))];
  $("#hist").innerHTML =
    historyButtons(hist, a) ||
    "<p>" + t("まだ履歴はありません", "Nothing here yet") + "</p>";
  for (const item of all("#hist button"))
    if (item.dataset.id === active) {
      item.classList.add("current");
      item.setAttribute("aria-current", "page");
    }
  $("main").classList.toggle("thread", thread);
  $("#hero").hidden = thread;
  $("h1").textContent = t("誰かに、聞いてみよう。", "What’s on your mind?");
  $("#how").textContent = t(
    "匿名の誰かが答えます。使い方 →",
    "Real people answer here. How it works →",
  );
  draft.placeholder = a
    ? t("あなたの回答を書く…", "Write your answer…")
    : selected.length
      ? t("引用してみんなに聞く…", "Ask everyone with this quote…")
      : t("聞いてみたいことを書く…", "Ask the network…");
  draft.setAttribute("aria-label", draft.placeholder);
  $("#composer").hidden =
    (!a && p && !selected.length) ||
    (a && (!p || p.closed || p.expires < serverSeconds()));
  $("#note").textContent = t(
    "匿名でやりとりできます。個人情報は書かないでください。",
    "People write the replies. Keep personal information private.",
  );
  if ($("#composer").hidden && !$("#deliveryOptions").hidden) closeDelivery();
  let out = "";
  if (a && !p)
    out =
      '<div class="row"><h2>' +
      t("あなたなら、どう答える？", "What would you say?") +
      "</h2>" +
      btn(
        "prefs",
        icon("settings") + t("言語・得意分野", "Languages & topics"),
      ) +
      "</div>" +
      (queue.length
        ? invitation(queue[0])
        : '<div class="standby"><div class="beacon">' +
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
    let closed = !live || p.closed || p.expires < serverSeconds();
    const status = !live
      ? t("端末の履歴", "Local archive")
      : closed
        ? t("終了", "Closed")
        : p.continuation || p.kind === "follow"
          ? t("会話の続き", "Follow-up")
          : p.bounty
            ? t("懸賞 ", "Bounty ") + emp(p.bounty)
            : "";
    out =
      '<div class="row threadHead">' +
      (sideRoot
        ? btn(
            "return",
            data.replies.some((r) => r.p === sideRoot && !r.mine)
              ? t("● 回答を見る", "● View reply")
              : t("← 自分の質問", "← My question"),
          )
        : a
          ? btn("back", "← " + t("受信箱", "Inbox"))
          : btn("back", icon("plus") + t("新しい質問", "New question"))) +
      (p.parent && promptBy(p.parent)
        ? btn("open", t("元の質問", "Original question"), p.parent)
        : "") +
      "<small>" +
      status +
      "</small>" +
      (a
        ? answered.has(p.id)
          ? ""
          : btn("skip", t("スキップ", "Skip"))
        : "") +
      (live && (a || !closed) ? moreBtn("") : "") +
      "</div>";
    const ctx = JSON.parse(p.context);
    if (ctx.length && p.continuation) {
      const previous = $("#feed .pathHistory");
      out += threadHistory(
        ctx,
        p.trimmed,
        previous?.dataset.thread === p.id ? previous.open : ctx.length === 2,
        p.id,
        JSON.parse(p.pinned || "[]"),
      );
    } else if (ctx.length)
      out +=
        '<details class="prior" ' +
        (p.continuation || p.kind === "follow" ? "open" : "") +
        "><summary>" +
        t("これまでの会話", "Earlier conversation") +
        "</summary>" +
        ctx.map((x) => "<div>" + e(x) + "</div>").join("") +
        "</details>";
    out += '<div class="bubble">' + e(p.body) + "</div>";
    if (rs.length > 1 && !a)
      out +=
        '<div class="sortLine"><small>' +
        rs.length +
        t("件の回答", " replies") +
        '</small><select id="order" aria-label="' +
        t("回答の並び順", "Sort replies") +
        '">' +
        ["time", "stars", "who"]
          .map(
            (k, i) =>
              '<option value="' +
              k +
              '" ' +
              (k === sort ? "selected" : "") +
              ">" +
              [
                t("到着順", "Time"),
                t("評価順", "Rating"),
                t("回答者別", "Author"),
              ][i] +
              "</option>",
          )
          .join("") +
        "</select></div>";
    if (!rs.length && !a && !closed) {
      const waiting = p.accepted
        ? t("送信しました。配信状況を確認中です", "Sent. Checking delivery")
        : p.writing
          ? t("回答を入力中です", "Someone is typing")
          : p.delivered
            ? t(
                "回答者に配信しました。返信待ちです",
                "Sent to a respondent. Waiting for a reply",
              )
            : p.kind === "follow"
              ? t(
                  "今は返信を受け付けていません",
                  "Not accepting replies right now",
                )
              : t(
                  "回答できる人を探しています",
                  "Looking for someone to answer",
                );
      out +=
        '<div class="delivery" role="status"><span class="waiting" aria-hidden="true"><i></i><i></i><i></i></span>' +
        waiting +
        "</div>";
      if (!pausedReply && p.kind !== "follow")
        out +=
          '<button type="button" class="offerSwitch" role="switch" data-a="offers" aria-checked="' +
          offersOn() +
          '"><span></span>' +
          t("待つ間にほかの質問を表示", "Show a question while waiting") +
          "</button>";
      const card =
        offersOn() &&
        !selected.length &&
        !pausedReply &&
        (queue.find((x) => featured?.id === x.id && featured.root === p.id) ||
          queue[0]);
      if (card) {
        featured = { id: card.id, root: p.id };
        out += invitation(card, true);
      } else if (!pausedReply) {
        out +=
          '<small id="waitHint" hidden>' +
          t(
            "この画面を閉じても、回答は履歴から読めます。",
            "Replies will be in your history.",
          ) +
          "</small>";
        clearTimeout(waitTimer);
        waitTimer = setTimeout(
          () => {
            const hint = $("#waitHint");
            if (active === p.id && hint) hint.hidden = false;
          },
          Math.max(0, 6500 - (serverSeconds() - p.created) * 1000),
        );
      }
    }
    if (!a && pausedReply?.root === p.id && !selected.length) {
      const saved = promptBy(pausedReply.id);
      if (saved) out += invitation(saved, true, true);
    }
    for (let r of rs) {
      const canTalk = !a && live && !closed;
      const chosen = selected.includes(r.body);
      out +=
        '<article class="response"><div class="row"><span class="humanMark" aria-hidden="true">' +
        (a
          ? icon("answer")
          : r.previousRespondent || p.kind === "follow"
            ? icon("follow")
            : sigil(r.alias)) +
        '</span><b class="green">' +
        (a ? t("あなた", "You") : e(whoLabel(r))) +
        "</b><small>" +
        new Date(r.at * 1000).toLocaleTimeString(en ? "en" : "ja", {
          hour: "2-digit",
          minute: "2-digit",
        }) +
        "</small>" +
        (r.ask
          ? "<small>" + e(r.ask) + t(" EMP 希望", " EMP requested") + "</small>"
          : "") +
        '</div><div class="replyText" data-reply="' +
        e(r.id) +
        '">' +
        e(r.body) +
        "</div>";
      if (!a) {
        out +=
          '<div class="row actions">' +
          (canTalk && p.kind !== "follow"
            ? btn("follow", icon("follow") + t("続きを聞く", "Follow up"), r.id)
            : "") +
          (live
            ? (r.rating
                ? '<small class="score">★ ' + e(r.rating) + "</small>"
                : btn("stars", icon("star") + t("評価", "Rate"), r.id)) +
              (tipReason() ? "" : btn("tip", t("チップ", "Tip"), r.id))
            : "") +
          (canTalk && p.bounty
            ? btn("release", t("懸賞を渡す", "Award"), r.id)
            : "") +
          (canTalk
            ? '<button type="button" data-a="context" data-id="' +
              e(r.id) +
              '" aria-pressed="' +
              chosen +
              '" aria-label="' +
              t("みんなへの質問に引用", "Quote in a new question") +
              '" title="' +
              t("引用", "Quote") +
              '"><span aria-hidden="true">' +
              (chosen ? "✓" : "❞") +
              "</span></button>"
            : "") +
          moreBtn(r.id) +
          "</div>";
      } else if (r.rating)
        out += '<small class="score">★ ' + e(r.rating) + "</small>";
      out += "</article>";
    }
  }
  if (
    !a &&
    p &&
    offersOn() &&
    !selected.length &&
    !pausedReply &&
    featured?.root === p.id &&
    data.replies.some((r) => r.p === p.id)
  ) {
    const held = queue.find((x) => x.id === featured.id);
    if (held) out += invitation(held, true);
  }
  if (a && p && !sideRoot) {
    const next = queue.find(
      (x) =>
        x.id !== p.id &&
        (x.returningToMe || x.kind === "follow" || answered.has(p.id)),
    );
    if (
      next &&
      answered.has(p.id) &&
      !next.returningToMe &&
      next.kind !== "follow"
    )
      out += invitation(next);
    else if (next)
      out +=
        '<div class="nextReply">' +
        btn(
          "open",
          next.returningToMe || next.kind === "follow"
            ? t("続きの質問が届きました →", "A follow-up arrived →")
            : t("次の質問へ →", "Next question →"),
          next.id,
        ) +
        "</div>";
  }
  $("#feed").classList.toggle("inbox", a && !p);

  // Keep in-flight text reveals running across unrelated inbox / wallet updates.
  const revealing = new Map(
    all("#feed .replyText")
      .filter((n) => n.querySelector(".typingText"))
      .map((n) => [n.dataset.reply, n]),
  );
  $("#feed").innerHTML = out;
  if (surface) {
    surface.trigger()?.setAttribute("aria-expanded", "true");
    requestAnimationFrame(positionPanel);
  }
  if (revealing.size)
    for (const n of all("#feed .replyText")) {
      const prev = revealing.get(n.dataset.reply);
      if (
        prev &&
        prev.querySelector(".accessibleText")?.textContent === n.textContent
      )
        n.replaceWith(prev);
    }

  price();
  updateSend();
}
function safety(id) {
  return (
    btn("report", t("通報", "Report"), id) +
    btn("block", t("ブロック", "Block"), id)
  );
}
const save = () => t("保存", "Save"),
  confirmText = () => t("確定", "Confirm");
function reset() {
  clearDelivery();
  retryDraft = null;
  active = "";
  selected = [];
  ask = 0;
  draft.value = "";
  document.body.classList.remove("open");
  $("main").inert = false;
}
function settings() {
  sheet(
    t("設定", "Settings"),
    '<div class="preferences">' +
      select(
        t("外観", "Appearance"),
        "theme",
        [
          ["auto", t("端末に合わせる", "System")],
          ["light", t("ライト", "Light")],
          ["dark", t("ダーク", "Dark")],
        ],
        theme,
      ) +
      select(
        t("表示言語", "Display language"),
        "locale",
        [
          ["ja", "日本語"],
          ["en", "English"],
        ],
        en ? "en" : "ja",
      ) +
      (innerWidth > 760
        ? select(
            t("送信キー", "Send shortcut"),
            "shortcut",
            [
              ["enter", t("Enter で送信", "Enter to send")],
              ["mod", t("Ctrl / ⌘ + Enter で送信", "Ctrl / ⌘ + Enter to send")],
            ],
            localStorage.shortcut || "enter",
          )
        : "") +
      (data
        ? select(
            t("回答待ちのとき", "While waiting"),
            "offers",
            [
              ["on", t("届いた質問を1件表示", "Show one question")],
              ["off", t("自分の質問だけ表示", "My question only")],
            ],
            offersOn() ? "on" : "off",
          )
        : "") +
      (data
        ? "<details><summary>" +
          t("この端末の履歴", "History on this device") +
          "</summary><p>" +
          t(
            "履歴は端末間で同期されません。別の端末に移すには、同じアカウントで復元してください。",
            "History stays on this device. Restore with the same account.",
          ) +
          "</p>" +
          btn("export", t("暗号化して保存", "Download encrypted backup")) +
          input(
            t("復元するファイル（最大32 MB）", "Backup file (up to 32 MB)"),
            "backup",
            "",
            "file",
            'accept=".ne3xs"',
          ) +
          btn("import", t("ファイルから復元", "Restore from file")) +
          btn("clear", t("端末の履歴を消去", "Clear local history")) +
          "</details>"
        : "") +
      terms() +
      "</div>",
    t("完了", "Done"),
    (v) => {
      theme = localStorage.theme = v.theme;
      if (v.shortcut) localStorage.shortcut = v.shortcut;
      if (data && v.offers)
        localStorage.setItem("whileWaiting:" + scope, v.offers);
      en = (localStorage.locale = v.locale) === "en";
      cfg.lang = replyLanguage();
      closeDelivery();
      paint();
      render();
    },
  );
  $("#fields").onchange = (ev) => {
    if (ev.target.matches("select"))
      cb(Object.fromEntries(new FormData($("#sheet"))));
  };
}
async function backup(importing) {
  let file = $("[name=backup]").files[0];
  if (importing && (!file || file.size > 32000000))
    throw Error(
      t(
        "32 MB以下のバックアップを選んでください",
        "Select a backup up to 32 MB",
      ),
    );
  let pass = prompt(
    t(
      "バックアップのパスフレーズ（12文字以上）",
      "Backup passphrase (12+ characters)",
    ),
  );
  if (pass === null) return;
  if (pass.length < 12)
    throw Error(
      t("12文字以上で入力してください", "Enter at least 12 characters"),
    );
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
      throw Error(
        t("ファイルまたはアカウントが異なります", "Invalid backup or account"),
      );
    archive = [
      ...archive,
      ...v.archive.filter((p) => !archive.some((a) => a.id === p.id)),
    ].slice(0, 150);
    await cache(true);
    render();
    notice(t("履歴を復元しました", "History restored"));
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
          btn("erase", t("アカウント削除", "Delete account")) +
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
                e(ledgerName(h.kind)) +
                "</small>" +
                (h.delta > 0 ? "+" : "") +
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
  sheet(
    t("NE3XSの使い方", "How it works"),
    "<p>" +
      t(
        "質問は匿名で届き、人が自分の言葉で答えます。回答を待ちながら、あなたも誰かの質問に答えられます。",
        "Questions are routed anonymously. Real people reply. You can answer someone else while you wait.",
      ) +
      "</p><p>" +
      t(
        "高評価の回答でEMPを獲得できます。費用がかかる質問は送信前に確認できます。",
        "Helpful replies can earn EMP. You can review any costs before sending.",
      ) +
      "</p>" +
      terms(),
    t("閉じる", "Close"),
    () => {},
  );
}
$("#how").onclick = guide;
$("#settings").onclick = settings;
$("#language").onclick = () => {
  en = !en;
  localStorage.locale = en ? "en" : "ja";
  cfg.lang = replyLanguage();
  closeDelivery();
  render();
};
matchMedia("(prefers-color-scheme:dark)").onchange = paint;
$("#menu").onclick = () => {
  if (!data) return settings();
  document.body.classList.remove("collapsed");
  if (innerWidth <= 760) {
    document.body.classList.add("open");
    $("main").inert = true;
    $("#hide").focus();
  }
};
$("#hide").onclick = () => {
  document.body.classList.remove("open");
  $("main").inert = false;
  if (innerWidth > 760) document.body.classList.add("collapsed");
};
function closeDrawer() {
  document.body.classList.remove("open");
  $("main").inert = false;
  $("#menu").focus();
}
document.addEventListener("keydown", (ev) => {
  if (
    ev.key === "Escape" &&
    !dialog.open &&
    document.body.classList.contains("open")
  )
    closeDrawer();
});
document.addEventListener(
  "click",
  (ev) => {
    if (
      document.body.classList.contains("open") &&
      !dialog.open &&
      !ev.target.closest("aside,dialog,#menu")
    )
      closeDrawer();
  },
  true,
);
matchMedia("(max-width: 760px)").onchange = () => {
  if (document.body.classList.contains("open")) closeDrawer();
};
const langs = [
  ["ja", "日本語"],
  ["en", "English"],
  ["zh", "中文"],
  ["ko", "한국어"],
  ["fr", "Français"],
  ["es", "Español"],
  ["de", "Deutsch"],
  ["pt", "Português"],
];
const languageName = (code) => langs.find(([k]) => code === k)?.[1] || code;
const priorityLabels = () => [
  t("標準", "Standard"),
  t("優先", "Priority"),
  t("最優先", "Highest"),
];
const durationLabel = () =>
  cfg.days + t("日", cfg.days === 1 ? " day" : " days");
function showChoices() {
  const bar = $("#choices"),
    items = [];
  if (mode === "ask") {
    if (localStorage.replyLanguage)
      items.push(["language", languageName(cfg.lang)]);
    if (cfg.tag) items.push(["tag", cfg.tag]);
    if (cfg.priority) items.push(["priority", priorityLabels()[cfg.priority]]);
    if (cfg.days > 1) items.push(["days", durationLabel()]);
  }
  bar.hidden = !items.length || !$("#deliveryOptions").hidden;
  const markup = items
    .map(
      ([key, label]) =>
        '<button type="button" data-clear="' +
        key +
        '" aria-label="' +
        e(t(label + "を解除", "Remove " + label)) +
        '"><span>' +
        e(label) +
        "</span> ×</button>",
    )
    .join("");
  if (bar.innerHTML !== markup) bar.innerHTML = markup;
}
function clearDelivery() {
  Object.assign(cfg, { priority: 0, days: 1, bounty: 0, tag: "" });
  closeDelivery();
}
function closeDelivery() {
  const box = $("#deliveryOptions");
  box.hidden = true;
  box.replaceChildren();
  $("#options").setAttribute("aria-expanded", "false");
  $("#workspace").style.removeProperty("margin-top");
  showChoices();
}
$("#choices").onclick = (ev) => {
  const key = ev.target.closest("[data-clear]")?.dataset.clear;
  if (!key || busy) return;
  if (key === "language") {
    localStorage.removeItem("replyLanguage");
    cfg.lang = replyLanguage();
  }
  if (key === "priority") cfg.priority = 0;
  if (key === "days") cfg.days = 1;
  if (key === "tag") cfg.tag = "";
  price();
};
function openDelivery() {
  const box = $("#deliveryOptions");
  const custom = !langs.some(([key]) => key === cfg.lang);
  if (box.hidden && !$("#hero").hidden) {
    const top = getComputedStyle($("#workspace")).marginTop;
    $("#workspace").style.marginTop = top;
  }
  box.hidden = false;
  $("#options").setAttribute("aria-expanded", "true");
  box.innerHTML =
    '<div class="targets">' +
    select(
      t("回答言語", "Replies in"),
      "lang",
      [["auto", t("自動", "Auto")], ...langs, ["other", t("その他", "Other")]],
      !localStorage.replyLanguage ? "auto" : custom ? "other" : cfg.lang,
    ) +
    input(
      t("分野タグ", "Topic"),
      "tag",
      cfg.tag,
      "text",
      'maxlength=40 placeholder="' + t("例：旅行", "e.g. travel") + '"',
    ) +
    input(
      t("言語コード", "Language code"),
      "code",
      custom ? cfg.lang : "",
      "text",
      'required pattern="[a-z]{2,3}" maxlength=3 autocapitalize=none placeholder="it"',
    ) +
    '</div><details class="extraDelivery" ' +
    (cfg.priority || cfg.days > 1 ? "open" : "") +
    "><summary>" +
    t("優先度・受付期間", "Priority & duration") +
    '<span></span></summary><div class="dispatchRow"><span>' +
    t("優先度", "Priority") +
    '</span><div class="segments">' +
    priorityLabels()
      .map(
        (label, i) =>
          '<button type="button" data-priority="' +
          i +
          '">' +
          label +
          (i ? " +" + [0, 2, 5][i] : "") +
          "</button>",
      )
      .join("") +
    '</div></div><div class="dispatchRow"><span>' +
    t("受付期間", "Duration") +
    '</span><div class="stepper"><button type="button" data-day="-1" aria-label="' +
    t("1日短く", "One day less") +
    '">−</button><b></b><button type="button" data-day="1" aria-label="' +
    t("1日長く", "One day more") +
    '">+</button></div><button type="button" id="restoreDefaults">' +
    t("標準に戻す", "Reset") +
    '</button></div><small id="costDetail" role="status"></small></details>';
  const lang = box.querySelector("[name=lang]"),
    code = box.querySelector("[name=code]"),
    tag = box.querySelector("[name=tag]");
  function update() {
    code.disabled = code.parentElement.hidden = lang.value !== "other";
    if (lang.value === "auto") localStorage.removeItem("replyLanguage");
    else if (code.disabled || code.validity.valid)
      localStorage.replyLanguage = code.disabled ? lang.value : code.value;
    cfg.lang = replyLanguage();
    cfg.tag = tag.value.trim();
    for (const el of box.querySelectorAll("[data-priority]"))
      el.setAttribute(
        "aria-pressed",
        String(+el.dataset.priority === cfg.priority),
      );
    box.querySelector(".stepper b").textContent = durationLabel();
    box.querySelector("summary span").textContent =
      priorityLabels()[cfg.priority] + " · " + durationLabel();
    box.querySelector('[data-day="-1"]').disabled = cfg.days === 1;
    box.querySelector('[data-day="1"]').disabled = cfg.days === 7;
    price();
  }
  box.querySelector("details").ontoggle = () => {
    if (!box.hidden && box.querySelector("details")?.open)
      box.scrollIntoView({ block: "nearest" });
  };
  box.oninput = update;
  box.onclick = (ev) => {
    const b = ev.target.closest("button");
    if (!b || busy) return;
    if (b.id === "restoreDefaults") {
      cfg.priority = 0;
      cfg.days = 1;
    } else if (b.dataset.priority) cfg.priority = +b.dataset.priority;
    else if (b.dataset.day)
      cfg.days = Math.min(7, Math.max(1, cfg.days + Number(b.dataset.day)));
    update();
  };
  box.onkeydown = (ev) => {
    if (ev.key === "Enter" && ev.target.matches("input") && !ev.isComposing) {
      ev.preventDefault();
      if (!code.reportValidity()) return;
      closeDelivery();
      draft.focus();
    }
  };
  update();
  requestAnimationFrame(() => {
    if (!box.hidden) $("#composer").scrollIntoView({ block: "nearest" });
  });
}
$("#options").onclick = () => {
  if (busy) return;
  if ($("#deliveryOptions").hidden) openDelivery();
  else if ($("#deliveryOptions [name=code]").reportValidity()) closeDelivery();
};
$("#composer").addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && !ev.isComposing && !$("#deliveryOptions").hidden) {
    ev.preventDefault();
    closeDelivery();
    $("#options").focus();
  }
});
function amount(action, id) {
  if (action === "tip" && tipReason())
    return sheet(
      t("チップ", "Tips"),
      "<p>" +
        t("残高 ", "Balance ") +
        emp(data.balance) +
        "</p><p>" +
        tipReason() +
        "</p>",
    );

  let a = mode === "answer",
    max =
      action === "tip"
        ? Math.min(200, Math.floor(data.balance / 1e6))
        : a
          ? 200
          : 500;
  panel(
    "money",
    action ? byAction(action, id) : () => $("#amount"),
    action === "tip"
      ? t("チップを贈る", "Send a tip")
      : action === "release"
        ? t("懸賞を渡す", "Award bounty")
        : t("報酬の設定", "Reward"),
    input(
      "EMP",
      "value",
      action ? 1 : a ? ask : cfg.bounty,
      "number",
      "required min=" + (action ? 1 : 0) + " max=" + max,
    ) +
      '<div class="quickAmounts">' +
      (action ? [1, 5, 10, 20] : [0, 5, 10, 20])
        .filter((n) => n <= max)
        .map(
          (n) =>
            '<button type="button" data-emp="' +
            n +
            '">' +
            (n || t("なし", "None")) +
            "</button>",
        )
        .join("") +
      "</div><p>" +
      t(
        "EMPは換金できません。送金は登録24時間後、または初報酬後に可能です。",
        "No cash value. Transfers unlock after 24h or your first award.",
      ) +
      "</p>",
    action ? confirmText() : save(),
    async (v) => {
      if (action) {
        await api(action, { r: id, amount: +v.value });
        await sync(true);
      } else if (a) ask = +v.value;
      else cfg.bounty = +v.value;
      price();
    },
  );
  $(".quickAmounts").onclick = (ev) => {
    const opt = ev.target.closest("[data-emp]");
    if (!opt) return;
    const field = $("#fields [name=value]");
    field.value = opt.dataset.emp;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    if (!action && !$("#apply").disabled) $("#sheet").requestSubmit();
  };
  if (!a && !action && data) {
    const hint = document.createElement("small");
    hint.setAttribute("aria-live", "polite");
    $("#fields").append(hint);
    const update = () => {
      const bounty = Number($("[name=value]").value);
      const cost = estimate({ ...cfg, bounty });
      hint.textContent =
        t("合計 ", "Total ") +
        cost +
        " EMP" +
        (shortage(cost) ? " · " + shortage(cost) : "");
      $("#apply").disabled =
        !!bounty && (!data?.transferUnlocked || !!shortage(cost));
    };
    $("#fields").oninput = update;
    update();
  }
}
$("#amount").onclick = () => amount();
async function action(a, id, q) {
  if (a === "offers") {
    localStorage.setItem("whileWaiting:" + scope, offersOn() ? "off" : "on");
    render();
    $("[data-a=offers]")?.focus({ preventScroll: true });
    return;
  }
  if (a === "join") return signin(intent);
  if (a === "terms" || a === "privacy") return policy(a);
  if (a === "erase")
    return sheet(
      t("アカウント削除", "Delete account"),
      "<p>" +
        t(
          "全端末からログアウトし、登録鍵・自分の投稿本文とこのブラウザの履歴を消去します。残高は利用できなくなり、復元できません。取引・監査記録、通報、相手の控え等はプライバシーポリシーのとおり残ります。",
          "Sign out everywhere, erase registered keys, your post text and this browser’s history. You permanently lose your balance. Ledger, audit, reports and recipients’ copies remain as explained in Privacy.",
        ) +
        '</p><label><input type="checkbox" required name="sure"> ' +
        t("元に戻せないことを理解しました", "I understand this is permanent") +
        "</label>",
      t("パスキーで確認して削除", "Verify and delete"),
      async () => {
        await auth("erase");
      },
    );

  if (
    busy &&
    ["return", "mode", "back", "open", "logout", "skip", "close"].includes(a)
  )
    return;
  if (
    sideRoot &&
    (a === "return" || a === "back" || (a === "mode" && id === "ask"))
  ) {
    backToQuestion(!!draft.value.trim());
    return;
  }
  if (
    a === "open" &&
    mode === "ask" &&
    active &&
    data?.prompts.some((x) => x.id === id && !x.mine && !x.closed)
  ) {
    if (draft.value.trim() || selected.length) return;
    sideRoot = active;
    lastWork = performance.now();
    reset();
    active = id;
    mode = "answer";
    if (pausedReply?.id === id) {
      draft.value = pausedReply.text;
      ask = pausedReply.ask;
      pausedReply = null;
    }
    render();
    $("#scroll").scrollTop = 0;
    draft.focus({ preventScroll: true });
    return;
  }
  if (a === "attach") return attachment({ r: id });
  if (a === "receivePeer" && pending?.id === id) return attachment(pending);
  if (a === "denyPeer") {
    await api("rtc/end", { id });
    peerPanel("");
    return;
  }
  if (a === "cancelPeer") {
    endPeer(transfer);
    return;
  }
  if (a === "login") {
    if ((await completeAuth("login")) !== false) dialog.close();
    return;
  }
  if (
    a === "mode" &&
    (draft.value.trim() || selected.length) &&
    !confirm(t("下書きや引用を破棄しますか？", "Discard draft and quotes?"))
  )
    return;
  if (!data && a === "mode" && id === "ask") {
    reset();
    render();
    return;
  }
  if (!data)
    return signin(a === "mode" && id === "answer" ? { mode: "answer" } : null);
  if (a === "mode" && id === "ask" && mode === "ask" && data.mode === "ask") {
    reset();
    render();
    draft.focus({ preventScroll: true });
    return;
  }
  if (a === "mode") {
    await api("mode", {
      mode: id,
      lang: data.lang.split(","),
      tags: data.tags,
    });
    sideRoot = "";
    reset();
    await sync(true);
    return;
  }
  if (a === "open" || a === "back") {
    if (a === "open" && id && id === active && !sideRoot) {
      if (document.body.classList.contains("open")) closeDrawer();
      return;
    }
    if (
      (draft.value.trim() || selected.length) &&
      !confirm(t("下書きや引用を破棄しますか？", "Discard draft and quotes?"))
    )
      return;
    reset();
    active = id;
    if (id && pausedReply?.id === id) {
      draft.value = pausedReply.text;
      ask = pausedReply.ask;
      pausedReply = null;
    }
    render();
    $("#scroll").scrollTop = 0;
    return;
  }

  if (a === "prefs") {
    const current = data.lang.split(","),
      other = current.filter((k) => !langs.some(([c]) => c === k));
    sheet(
      t("言語・得意分野", "Languages & topics"),
      '<div class="preferences">' +
        "<fieldset><legend>" +
        t("回答できる言語", "Languages you can answer in") +
        "</legend>" +
        langs
          .map(
            ([k, l]) =>
              '<label><input type="checkbox" name="accept" value="' +
              k +
              '" ' +
              (current.includes(k) ? "checked" : "") +
              ">" +
              l +
              "</label>",
          )
          .join("") +
        "</fieldset><details " +
        (other.length ? "open" : "") +
        "><summary>" +
        t("その他の言語", "Other languages") +
        "</summary>" +
        input(
          t("言語コードをカンマで区切る", "Comma-separated language codes"),
          "extra",
          other.join(","),
          "text",
          'placeholder="it, th" maxlength=60',
        ) +
        "</details>" +
        input(
          t("得意分野（任意）", "Topics (optional)"),
          "tags",
          data.tags,
          "text",
          'maxlength=128 placeholder="' +
            t("例：映画、音楽", "Film, music") +
            '"',
        ) +
        "<small>" +
        t(
          "自己申告の分野です。公的資格ではありません。",
          "Self-declared topics, not professional credentials.",
        ) +
        '</small><p id="langError" role="alert"></p></div>',
      save(),
      async (v) => {
        await api("mode", {
          mode: "answer",

          tags: v.tags.trim(),
          lang: languages(),
        });
        await sync(true);
      },
    );
    function languages() {
      return [
        ...new Set([
          ...new FormData($("#sheet")).getAll("accept"),
          ...$("[name=extra]")
            .value.toLowerCase()
            .split(/[,、\s]+/)
            .filter(Boolean),
        ]),
      ];
    }
    function validate() {
      const l = languages();

      $("#langError").textContent =
        !l.length || l.length > 10
          ? t("言語を1〜10個選んでください。", "Select 1–10 languages.")
          : l.some((x) => !/^[a-z]{2,3}$/.test(x))
            ? t("言語コードは英字2〜3文字です。", "Use 2–3 letters per code.")
            : "";
      $("#apply").disabled = !!$("#langError").textContent;
    }
    $("#fields").oninput = validate;
    validate();
    return;
  }
  if (a === "export" || a === "import") return backup(a === "import");
  if (a === "clear") {
    if (!confirm(t("この端末の履歴を消去しますか？", "Clear device history?")))
      return;
    archive = [];
    readReplies.clear();
    localStorage.removeItem("read:" + scope);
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
    featured = null;
    sideRoot = "";
    pausedReply = null;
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
  if (a === "tip" || a === "release") return amount(a, id);
  if (a === "more") {
    if (!id) {
      if (mode === "answer")
        return panel(
          "more",
          byAction("more", id),
          t("質問の管理", "Question options"),
          '<div class="extras">' +
            peerButton(data.replies.find((r) => r.p === active && r.mine)) +
            safety("") +
            "</div>",
        );
      return panel(
        "more",
        byAction("more", id),
        t("質問の管理", "Question options"),
        '<div class="extras">' +
          btn("close", t("回答の受付を終了", "Close question")) +
          "</div>",
      );
    }
    const r = replyBy(id);
    if (!r) return;
    return panel(
      "more",
      byAction("more", id),
      t("回答のメニュー", "Reply options"),
      '<div class="extras">' +
        peerButton(r) +
        (data.replies.some((x) => x.id === id) && tipReason()
          ? btn("tip", t("チップについて", "About tips"), id)
          : "") +
        (byAction("context", id)()
          ? ""
          : btn(
              "context",
              selected.includes(r.body)
                ? t("次の質問から外す", "Remove from context")
                : t("みんなへの質問に引用", "Quote in a new question"),
              id,
            )) +
        (data.prompts.some((p) => p.id === active) ? safety(id) : "") +
        "</div>",
    );
  }
  if (a === "context") {
    const r = replyBy(id);
    if (!r) return;
    const next = selected.includes(r.body)
      ? selected.filter((x) => x !== r.body)
      : [...selected, r.body];
    if (
      next.length > 128 ||
      new TextEncoder().encode(next.join("")).length > 131072
    )
      return notice(t("引用できる上限に達しました", "Context is full"));
    selected = next;
    dialog.close();
    render();
    if (selected.length) draft.focus();
    return;
  }
  if (a === "follow") {
    const r = replyBy(id),
      parent = active;
    const base = promptBy(parent);
    if (!r || !base) return;
    // A trimmed prompt needs its owner-only omitted pairs; normal turns open instantly.
    const pathData = base.trimmed
      ? await api("context/path?p=" + parent + "&r=" + id)
      : null;
    if (active !== parent || !data) return;
    const prev = base.continuation ? JSON.parse(base.context) : [];
    const turns = pathData?.turns || [
      ...Array.from({ length: prev.length / 2 }, (_, i) =>
        prev.slice(i * 2, i * 2 + 2),
      ),
      [base.body, r.body],
    ];
    const current = pathData?.tier ?? base.level ?? 0;
    const pins = new Set(pathData?.pins ?? JSON.parse(base.pinned || "[]"));
    let tier = current,
      plan,
      priceNow,
      submitKey = crypto.randomUUID(),
      lastRequest = "";
    const followFee = Math.ceil((data.fee || 0) / 2);
    const gap = (i) => levels[i].cost - levels[current].cost;
    panel(
      "follow",
      byAction("follow", id),
      t("続きを聞く", "Follow up"),
      '<details class="pathOptions"><summary id="pathLabel"></summary>' +
        '<div id="levelList">' +
        levels
          .map((l, i) =>
            i < current
              ? ""
              : '<button type="button" data-level="' +
                i +
                '">' +
                l.name +
                " · " +
                l.count +
                t("往復", " turns") +
                " / " +
                l.bytes / 1024 +
                " KiB · " +
                (gap(i) ? "+" + gap(i) + " EMP" : t("現在", "Current")) +
                "</button>",
          )
          .join("") +
        "</div>" +
        "<small>" +
        t(
          "固定は質問と回答の組ごと。拡張分はこの先の会話に引き継がれ、送信時に一度だけ消費します。",
          "Pin a question and its answer together. Upgrades carry forward on this branch and are charged once on send.",
        ) +
        "</small>" +
        '<div class="pinList">' +
        turns
          .map(
            ([q, a], i) =>
              '<button type="button" data-pin="' +
              i +
              '"><span></span><b>' +
              e(q) +
              "</b><small>" +
              e(a) +
              "</small></button>",
          )
          .join("") +
        "</div></details>" +
        '<div id="sharePreview"></div><small id="pathStatus" role="status"></small>' +
        "<label>" +
        e(whoLabel(r)) +
        t(" への続きの質問", " · Follow-up") +
        '<textarea id="followBody" name="question" required maxlength="6000" rows="3" placeholder="' +
        t("もう少し教えてほしいことは？", "What else would you like to know?") +
        '"></textarea></label><small>' +
        t(
          "前の回答者を優先し、ほかの人にも会話と質問を共有します。",
          "This respondent gets priority. Other people can also receive the conversation above and your new question.",
        ) +
        "</small>",
      t("送信", "Send"),
      async (v) => {
        if (!v.question.trim())
          throw Error(t("質問を入力してください", "Enter your question"));
        if (!plan || shortage(priceNow))
          throw Error(
            t("共有範囲と残高を確認してください", "Check context and balance"),
          );
        const payload = {
          parent,
          follow: id,
          inherit: true,
          fee: followFee,
          plan: { tier, pins: [...pins], price: gap(tier) },
          body: v.question.trim(),
          context: [],
          lang: en ? "en" : "ja",
          kind: "adaptive",
          n: 3,
          days: 1,
          priority: 0,
          bounty: 0,
          tag: "",
        };
        const signature = JSON.stringify(payload);
        if (lastRequest !== signature) {
          submitKey = crypto.randomUUID();
          lastRequest = signature;
        }
        const options = $("#fields .pathOptions");
        options.inert = true;
        let res;
        try {
          res = await api("prompt", payload, submitKey);
        } finally {
          options.inert = false;
        }
        reset();
        active = res.id;
        await sync(true);
        $("#scroll").scrollTop = 0;
      },
    );
    function updatePath() {
      plan = planContext(turns, [...pins], tier);
      priceNow = gap(tier) + followFee;
      const capacity = levels[tier];
      $("#pathLabel").textContent =
        t("固定・拡張", "Pins & capacity") +
        " · " +
        capacity.name +
        (pins.size
          ? t(" · 固定 " + pins.size, " · " + pins.size + " pinned")
          : "");
      for (const node of all("#fields [data-level]"))
        node.setAttribute("aria-pressed", String(+node.dataset.level === tier));
      for (const node of all("#fields [data-pin]")) {
        const i = +node.dataset.pin,
          held = pins.has(i);
        node.setAttribute("aria-pressed", String(held));
        node.querySelector("span").textContent =
          i +
          1 +
          " · " +
          (held
            ? t("固定中", "Pinned")
            : plan?.indices.includes(i)
              ? t("固定", "Pin")
              : t("省略 · 固定", "Omitted · Pin"));
      }
      const status = $("#pathStatus");
      status.textContent = !plan
        ? t(
            "固定分が上限を超えます。固定を外すか拡張してください。",
            "Unpin a turn or increase capacity.",
          )
        : shortage(priceNow) ||
          (pathData?.lost
            ? t(
                "以前に失われた部分は復元できません。",
                "Some older turns are no longer available.",
              )
            : plan.trimmed
              ? t(
                  "一部省略。固定・拡張で共有範囲を変更できます。",
                  "Shortened. Adjust pins or capacity.",
                )
              : pathData
                ? t(
                    "省略されていた会話を復元しました。",
                    "Omitted turns restored.",
                  )
                : tier < 2 &&
                    (turns.length >= capacity.count - 1 ||
                      plan.used >= capacity.bytes * 0.9)
                  ? t(
                      "まもなく上限です。大事な条件を固定できます。",
                      "Near capacity. Pin important details.",
                    )
                  : "");
      $("#sharePreview").innerHTML = plan
        ? threadHistory(
            plan.items,
            plan.trimmed || pathData?.lost,
            false,
            "",
            plan.visiblePins,
          )
        : "";
      $("#apply").textContent =
        t("送信", "Send") + (priceNow ? " · " + priceNow + " EMP" : "");
      $("#apply").disabled = !plan || !!shortage(priceNow);
    }
    $("#fields .pathOptions").onclick = (ev) => {
      const button = ev.target.closest("button");
      if (!button) return;
      if (button.hasAttribute("data-level")) tier = +button.dataset.level;
      else {
        const i = +button.dataset.pin;
        if (pins.has(i)) pins.delete(i);
        else pins.add(i);
      }
      updatePath();
    };
    updatePath();
    $("#followBody").onkeydown = (ev) => {
      if (
        ev.key === "Enter" &&
        !ev.shiftKey &&
        !ev.isComposing &&
        ev.keyCode !== 229 &&
        innerWidth > 760 &&
        (localStorage.shortcut !== "mod" || ev.ctrlKey || ev.metaKey)
      ) {
        ev.preventDefault();
        if (!$("#apply").disabled) $("#sheet").requestSubmit();
      }
    };
    $("#followBody").focus();
    return;
  }
  if (a === "stars") {
    let r = replyBy(id);
    if (!r || r.rating) return;
    panel(
      "rating",
      byAction("stars", id),
      t("この回答、役に立った？", "How helpful was this reply?"),
      '<div class="ratingPick">' +
        [1, 2, 3, 4, 5]
          .map(
            (q) =>
              '<button type="button" class="star" aria-label="' +
              q +
              t("つ星", " stars") +
              '" data-a="rate" data-id="' +
              e(id) +
              '" data-q="' +
              q +
              '">★</button>',
          )
          .join("") +
        '</div><p id="ratingHint" aria-live="polite">' +
        t(
          "星を選んでください。評価は一度だけです。",
          "Choose a rating. You can rate once.",
        ) +
        "</p>",
      t("評価を送る", "Submit rating"),
      async () => {
        const q = Number($(".ratingPick").dataset.value);
        if (q < 1 || q > 5 || !Number.isInteger(q)) return;
        await api("rate", { r: id, q });
        await sync(true);
      },
    );
    $("#apply").disabled = true;
    return;
  }
  if (a === "rate") {
    const group = $(".ratingPick");
    group.dataset.value = q;
    all(".ratingPick .star").forEach((el) => {
      el.classList.toggle("picked", Number(el.dataset.q) <= Number(q));
      el.setAttribute("aria-pressed", String(el.dataset.q === q));
    });
    $("#ratingHint").textContent =
      q + t(" / 5　評価は変更できません", " / 5 · Ratings are final");
    $("#apply").disabled = false;
    return;
  }
  if (a === "report" || a === "block")
    return sheet(
      a === "report" ? t("通報", "Report") : t("ブロック", "Block"),
      a === "report"
        ? input(
            t(
              "対象投稿と理由を記録します。個別対応はありません。配信を止めるにはブロックしてください。",
              "Post and reason are logged only. No individual review. Block to prevent more matches.",
            ),
            "reason",
            "",
            "text",
            "required maxlength=500",
          )
        : "",
      confirmText(),
      async (v) => {
        await api(a, { p: active, ...(id ? { r: id } : {}), ...v });
        if (a === "block") sideRoot ? backToQuestion(false) : reset();
        await sync(true);
      },
    );
  if (a === "skip" || a === "close") {
    if (
      a === "close" &&
      !confirm(t("回答受付を終了しますか？", "Close this question?"))
    )
      return;
    dialog.close();
    const target = id || active;
    if (
      a === "skip" &&
      draft.value.trim() &&
      !confirm(t("下書きを破棄して次へ進みますか？", "Discard draft and skip?"))
    )
      return;
    if (
      pausedReply?.id === target &&
      !confirm(
        t("この回答の下書きを破棄しますか？", "Discard the saved draft?"),
      )
    )
      return;
    await api(a, { p: target });
    if (pausedReply?.id === target) pausedReply = null;
    if (sideRoot) backToQuestion(false);
    else if (!(a === "skip" && target !== active)) reset();
  }
  await sync(true);
}
document.addEventListener("click", async (ev) => {
  let el = ev.target.closest("[data-a]");
  if (!el || (el.closest("#model") && el.dataset.id === mode)) return;
  el.disabled = true;
  try {
    await action(el.dataset.a, el.dataset.id, el.dataset.q);
  } catch (err) {
    notice(err.message);
  } finally {
    el.disabled = false;
  }
});
let touchStart;
$("#feed").addEventListener(
  "touchstart",
  (ev) => {
    const card = ev.target.closest(".solo");
    const finger = ev.touches[0];
    touchStart =
      card && ev.touches.length === 1 && !ev.target.closest("button")
        ? { card, x: finger.clientX, y: finger.clientY }
        : null;
  },
  { passive: true },
);
$("#feed").addEventListener(
  "touchend",
  (ev) => {
    const start = touchStart;
    touchStart = null;
    if (
      !start ||
      !start.card.isConnected ||
      ev.touches.length ||
      window.getSelection()?.toString()
    )
      return;
    const end = ev.changedTouches[0];
    if (start.x - end.clientX > 80 && Math.abs(start.y - end.clientY) < 35)
      start.card.querySelector('[data-a="skip"]')?.click();
  },
  { passive: true },
);
$("#feed").onchange = (ev) => {
  if (ev.target.id === "order") {
    sort = ev.target.value;
    render();
  }
};
let cooldownTimer;
function updateSend() {
  clearTimeout(cooldownTimer);
  const mine =
    mode === "answer" && active
      ? data?.replies.filter((r) => r.mine && r.p === active) || []
      : [];
  const limit = mine.length >= 10;
  const remaining = mine.length
    ? Math.min(
        5,
        Math.max(
          0,
          Math.ceil(Math.max(...mine.map((r) => r.at)) + 5 - serverSeconds()),
        ),
      )
    : 0;
  const send = $("#send");
  send.disabled = busy || limit || remaining > 0 || !draft.value.trim();
  draft.disabled = limit;
  if (mode === "answer") {
    $("#price").textContent = limit
      ? t("回答は10件まで", "10 replies reached")
      : remaining
        ? t("あと" + remaining + "秒", remaining + "s")
        : "";
    if (limit)
      draft.placeholder = t(
        "この質問への回答は上限に達しました",
        "Reply limit reached",
      );
  }
  if (remaining && !limit) cooldownTimer = setTimeout(updateSend, 500);
}
draft.onkeydown = (ev) => {
  if (
    ev.key === "Enter" &&
    !ev.shiftKey &&
    !ev.isComposing &&
    ev.keyCode !== 229 &&
    (localStorage.shortcut !== "mod" || ev.ctrlKey || ev.metaKey) &&
    innerWidth > 760
  ) {
    ev.preventDefault();
    $("#composer").requestSubmit();
  }
};
// A dropped receipt does not make a retry a second purchase or message.
let retryDraft = null;
async function submitDraft(path, payload) {
  const signature = JSON.stringify([scope, path, payload]);
  if (retryDraft?.signature !== signature)
    retryDraft = { signature, key: crypto.randomUUID() };
  const attempt = retryDraft;
  let receipt;
  try {
    receipt = await api(path, payload, attempt.key);
  } catch (err) {
    if (!err.code)
      throw Error(
        t(
          "送信を確認できません。もう一度送信してください。",
          "Delivery unconfirmed. Try sending again.",
        ),
      );
    throw err;
  }
  if (attempt === retryDraft) retryDraft = null;
  return receipt;
}
$("#composer").onsubmit = async (ev) => {
  ev.preventDefault();
  if (surface && !dismissPanel()) return;
  if (!draft.value.trim()) return;
  closeDelivery();
  if (!data) return signin({ mode: "ask", body: draft.value });
  if (busy || $("#send").disabled) return;
  let body = draft.value.trim();
  if (!body) return;
  const approvedFee = data.fee || 0;
  let send = async () => {
    busy = true;
    $("#send").disabled = true;
    draft.readOnly = true;
    $("#composer").setAttribute("aria-busy", "true");
    $("#price").setAttribute("role", "status");
    $("#price").textContent = t("送信中…", "Sending…");
    try {
      if (mode === "answer") {
        const result = await submitDraft("reply", { p: active, body, ask });
        // Only reflect a committed reply, never invent a successful delivery.
        if (
          result.id &&
          data &&
          !data.replies.some((r) => r.id === result.id)
        ) {
          data = {
            ...data,
            prompts: data.prompts.map((p) =>
              p.id === active && p.kind === "adaptive"
                ? { ...p, covered: 1 }
                : p,
            ),
            replies: [
              {
                id: result.id,
                p: active,
                body,
                ask,
                mine: 1,
                at: result.at,
                rating: null,
                alias: "",
              },
              ...data.replies,
            ],
          };
        }
        ask = 0;
        try {
          localStorage.setItem("rewardHint:" + scope, "1");
        } catch {}
      } else {
        let result = await submitDraft("prompt", {
          ...cfg,
          fee: approvedFee,
          body,
          context: selected,
          ...(selected.length > 64 ||
          new TextEncoder().encode(selected.join("")).length > 65536
            ? { ultra: true }
            : {}),
          ...(active && selected.length ? { parent: active } : {}),
        });
        active = result.id;
        firstOffer = active;
        if (
          data &&
          result.expires &&
          !cost &&
          !selected.length &&
          !data.prompts.some((x) => x.id === active)
        ) {
          data = {
            ...data,
            prompts: [
              {
                ...cfg,
                body,
                id: active,
                expires: result.expires,
                created: result.created,
                mine: 1,
                closed: 0,
                context: "[]",
                accepted: true,
              },
              ...data.prompts,
            ],
          };
        }
        selected = [];
        clearDelivery();
      }
      draft.value = "";
      const returning = !!sideRoot;
      if (returning) {
        backToQuestion(false);
        notice(t("回答を送りました", "Reply sent"));
      }
      if (!returning && data && data.prompts.some((x) => x.id === active))
        render();
      const visible = !!data?.prompts.some((x) => x.id === active);
      const refresh = sync(true);
      // Confirmation owns the form only until the server accepts. A slower
      // follow-up refresh may not steal focus, clear the next draft or scroll.
      if (!visible) await refresh;
      $("#scroll").scrollTop = returning ? 0 : $("#scroll").scrollHeight;
    } finally {
      busy = false;
      draft.readOnly = false;
      $("#composer").removeAttribute("aria-busy");
      price();
      updateSend();
    }
  };
  let cost = price();
  if (
    mode === "ask" &&
    (shortage(cost) || (cfg.bounty && !data.transferUnlocked))
  )
    return sheet(
      t("配信設定の確認", "Review settings"),
      "<p>" +
        (shortage(cost) ||
          t(
            "懸賞は登録から24時間後、または初報酬後に使えます。",
            "Bounties unlock after 24 hours or your first reward.",
          )) +
        "</p><p>" +
        t(
          "回答してEMPを獲得するか、配信設定を見直してください。",
          "Earn EMP by answering or change delivery options.",
        ) +
        "</p>",
      t("設定に戻る", "Back to settings"),
      () => {
        dialog.addEventListener("close", () => $("#options").click(), {
          once: true,
        });
      },
    );
  if (mode === "ask" && (cost || selected.length))
    return sheet(
      t("配信前の確認", "Review"),
      "<p>" +
        t("自動配信", "Automatic") +
        " · " +
        e(languageName(cfg.lang)) +
        " · " +
        cfg.days +
        t("日</p><p>", "d</p><p>") +
        t("配信・拡張 ", "Routing & extras ") +
        (cost - cfg.bounty) +
        " EMP · " +
        t("懸賞 ", "Bounty ") +
        cfg.bounty +
        " EMP</p><p>" +
        (selected.length ? t("次の文脈も共有します", "Shared context") : "") +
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
let transfer = null,
  peerBusy = false,
  previousPrompt = "",
  itemUrl = "",
  nextPoll = 0;
const mimeList = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "audio/webm",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
];
function peerButton(r) {
  return r &&
    data?.prompts.some(
      (p) => p.id === active && !p.closed && p.expires > serverSeconds(),
    ) &&
    window.crypto?.subtle
    ? btn("attach", t("画像・音声を送る", "Send image or audio"), r.id)
    : "";
}
function peerPanel(message, actions = "") {
  $("#peerStatus").innerHTML = message
    ? '<div class="peerBar">' + e(message) + actions + "</div>"
    : "";
}
function progress(message) {
  peerPanel(message, btn("cancelPeer", t("中止", "Cancel")));
}
function endPeer(x, msg = "", signal = true, reason = undefined) {
  if (!x || transfer !== x) return;
  transfer = null;
  clearTimeout(x.timer);
  x.abort?.abort();
  x.pc?.close();
  if (signal && (!x.complete || x.sending))
    api("rtc/end", { id: x.id, reason }).catch(() => {});
  peerPanel(msg);
  nextPoll = Date.now() + 3000;
}
function resetPeer() {
  if (transfer) endPeer(transfer);
  peerPanel("");
  nextPoll = 0;
  $("#peerPreview").replaceChildren();
  if (itemUrl) URL.revokeObjectURL(itemUrl);
  itemUrl = "";
}
function showClip(blob, own) {
  if (itemUrl) URL.revokeObjectURL(itemUrl);
  itemUrl = URL.createObjectURL(blob);
  const picture = blob.type.startsWith("image/"),
    node = document.createElement(picture ? "img" : "audio");
  if (picture) node.alt = t("共有された画像", "Shared image");
  else node.controls = true;
  node.src = itemUrl;
  const caption = document.createElement("small");
  caption.textContent = own ? t("送信済み", "Sent") : t("受信済み", "Received");
  const clear = document.createElement("button");
  clear.type = "button";
  clear.textContent = t("閉じる", "Close");
  clear.onclick = () => {
    URL.revokeObjectURL(itemUrl);
    itemUrl = "";
    $("#peerPreview").replaceChildren();
  };
  $("#peerPreview").replaceChildren(node, caption, clear);
  $("#peerPreview").scrollIntoView({ block: "nearest" });
}
async function playable(bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  if (mime.startsWith("image/")) {
    const image = await createImageBitmap(blob);
    image.close();
  } else {
    const audio = document.createElement("audio"),
      src = URL.createObjectURL(blob);
    try {
      await new Promise((resolve, reject) => {
        audio.onloadedmetadata = resolve;
        audio.onerror = reject;
        audio.src = src;
        audio.preload = "metadata";
        audio.load();
      });
    } finally {
      URL.revokeObjectURL(src);
    }
  }
  return blob;
}
const hexPoint = (b) =>
  Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
async function startPipe(x, point) {
  if (x.started) return;
  x.started = true;
  const subtle = crypto.subtle;
  try {
    progress(t("暗号化して転送中…", "Transferring securely…"));
    const key = await subtle.importKey(
      "raw",
      Uint8Array.from(point.match(/../g), (h) => parseInt(h, 16)),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const secret = await subtle.deriveBits(
      { name: "ECDH", public: key },
      x.keys.privateKey,
      256,
    );
    const base = await subtle.importKey("raw", secret, "HKDF", false, [
      "deriveBits",
      "deriveKey",
    ]);
    const enc = (s) => new TextEncoder().encode(s);
    const additionalData = enc(
      JSON.stringify(["NE3XS-1", x.id, x.r, x.mime, x.bytes]),
    );
    const params = (s) => ({
      name: "HKDF",
      hash: "SHA-256",
      salt: additionalData,
      info: enc(s),
    });
    const path = hexPoint(await subtle.deriveBits(params("route"), base, 256));
    const aes = await subtle.deriveKey(
      params("payload"),
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const url = "https://ppng.io/" + path;
    const opts = {
      signal: x.abort.signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    };
    const body = new Uint8Array(x.bytes + 28),
      iv = body.subarray(0, 12);
    const alg = { name: "AES-GCM", iv, additionalData };
    if (x.sending) {
      crypto.getRandomValues(iv);
      body.set(
        new Uint8Array(
          await subtle.encrypt(alg, aes, await x.file.arrayBuffer()),
        ),
        12,
      );
      const res = await fetch(url, { ...opts, method: "POST", body });
      if (!res.ok) throw Error();
      if (transfer === x) progress(t("受信確認中…", "Waiting for receipt…"));
      return;
    }
    const res = await fetch(url, opts);
    if (!res.ok) throw Error();
    const reader = res.body.getReader();
    let n = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      body.set(value, n);
      n += value.length;
    }
    if (n !== body.length) throw Error();
    const blob = await playable(
      await subtle.decrypt(alg, aes, body.subarray(12)),
      x.mime,
    );
    if (transfer !== x) return;
    await api("rtc/ack", { id: x.id });
    if (transfer !== x) return;
    showClip(blob, false);
    x.complete = true;
    endPeer(x, "", false);
  } catch {
    endPeer(
      x,
      t(
        "受信を確認できません。双方で会話を開き、再試行するか直接転送を選んでください。",
        "Receipt unconfirmed. Keep both chats open and retry or choose direct transfer.",
      ),
    );
  }
}
function connectionOptions(sending, stream) {
  const choice = sending
    ? select(
        t("転送方法", "Transfer"),
        "transport",
        [
          ["stream", t("暗号化中継", "Encrypted relay")],
          ["direct", t("直接転送", "Direct")],
        ],
        "stream",
      )
    : "";
  const info =
    '<section id="pipeTerms"><p>' +
    t(
      "両方が会話を開いたままにしてください。端末で暗号化し、外部サービス ppng.io で中継します。NE3XS はファイルを保存しません。中継先にはIP・通信量・暗号文が伝わり、記録の有無は保証できません。受信者には位置情報など元のメタデータも届きます。",
      "Keep both chats open. Your device encrypts the file before relaying it via ppng.io. NE3XS does not store files. The external relay sees IP, size and ciphertext. We cannot guarantee its logging practices. Recipients get original metadata, including location.",
    ) +
    "</p></section>";
  if (!sending && stream) return info;
  return (
    choice +
    (sending ? info : "") +
    '<section id="directTerms" ' +
    (sending ? "hidden" : "") +
    ">" +
    ("<p>" +
      t(
        "両方がこの会話を開いている間だけ直接転送します。TURN中継がないため、相手にIPアドレスが伝わる場合があります。位置情報などのメタデータも含めて送られます。",
        "Keep this conversation open. Without TURN, direct transfer may reveal your IP address to the other person. Files include their original metadata.",
      ) +
      "</p><small>" +
      t(
        "接続先の確認には標準でGoogleのSTUNを使います。ファイルは端末間だけで送ります。",
        "Google STUN checks connectivity by default. Only the peers exchange file data.",
      ) +
      "</small>" +
      "<details><summary>" +
      t("接続設定", "Connection settings") +
      "</summary>" +
      input(
        t("STUNサーバー", "STUN server"),
        "stun",
        sessionStorage.peerStun || "stun:stun.l.google.com:19302",
        "text",
        "required maxlength=180 autocapitalize=none spellcheck=false",
      ) +
      "</details></section>")
  );
}
function attachment(link) {
  const limitMiB = data?.pressure >= 2 ? 2 : 10;
  const relayFee = Math.min(2, Math.floor((data?.fee || 0) / 3));
  const p = active,
    sending = !link.id || !link.mime;
  if (transfer) throw Error(t("転送中です", "Transfer in progress"));
  const who = replyBy(link.r);
  if (!who) return;
  sheet(
    sending
      ? t("画像・音声を送る", "Send image or audio")
      : t("受信の確認", "Review transfer"),
    "<strong>" +
      e(who.mine ? t("質問した人", "Asker") : whoLabel(who)) +
      "</strong>" +
      (sending
        ? input(
            t(
              "画像または音声ファイル（" + limitMiB + " MiBまで）",
              "Image or audio file (up to " + limitMiB + " MiB)",
            ),
            "clip",
            "",
            "file",
            'required accept="' + mimeList.join(",") + '"',
          )
        : "<p>" +
          e(link.mime) +
          " · " +
          Math.ceil(link.bytes / 1024) +
          " KiB</p>") +
      (sending && relayFee
        ? "<p>" +
          t(
            "中継は受領確認時に " + relayFee + " EMP。直接転送は無料。",
            "Relay on receipt: " + relayFee + " EMP. Direct is free.",
          ) +
          "</p>"
        : "") +
      connectionOptions(sending, link.phase === "https_invite"),
    sending
      ? t("同意して送信を依頼", "Agree and request transfer")
      : t("同意して受信", "Agree and receive"),
    async (v) => {
      if (transfer || p !== active) throw Error("Unavailable");
      const stream = sending
        ? v.transport === "stream"
        : link.phase === "https_invite";
      if (!stream) {
        if (!window.RTCPeerConnection)
          throw Error(t("直接転送は非対応です", "Direct transfer unavailable"));
        if (
          !/^stun:[a-z0-9.-]+:[0-9]{1,5}$/i.test(v.stun) ||
          +v.stun.split(":")[2] > 65535
        )
          throw Error(t("STUNの設定を確認してください", "Check STUN settings"));
        sessionStorage.peerStun = v.stun;
      }
      const keys = stream
        ? await crypto.subtle.generateKey(
            { name: "ECDH", namedCurve: "P-256" },
            false,
            ["deriveBits"],
          )
        : null;
      const point = stream
        ? hexPoint(await crypto.subtle.exportKey("raw", keys.publicKey))
        : undefined;
      let file = v.clip;
      if (sending) {
        const mime = file.type
          .split(";")[0]
          .replace("audio/x-wav", "audio/wav")
          .replace("audio/x-m4a", "audio/mp4");
        if (
          !mimeList.includes(mime) ||
          !file.size ||
          file.size > limitMiB * 1048576
        )
          throw Error(
            t(
              "PNG・JPEG・WebPまたは対応音声を" +
                limitMiB +
                " MiB以内で選択してください",
              "Choose PNG, JPEG, WebP or supported audio up to " +
                limitMiB +
                " MiB",
            ),
          );
        const request = {
          r: link.r,
          mime,
          bytes: file.size,
          point,
          fee: stream ? relayFee : 0,
        };
        link = { ...request, ...(await api("rtc/invite", request)) };
      } else if (stream) await api("rtc/join", { id: link.id, point });
      else await api("rtc/accept", { id: link.id });
      if (p !== active) {
        await api("rtc/end", { id: link.id });
        return;
      }
      const x = (transfer = {
        ...link,
        p,
        file,
        sending,
        stream,
        keys,
        abort: new AbortController(),
        stun: v.stun,
      });
      x.timer = setTimeout(
        () =>
          endPeer(
            x,
            t(
              "時間切れです。双方で会話を開いて再試行してください。",
              "Timed out. Reopen the conversation on both sides.",
            ),
          ),
        stream ? 100000 : 60000,
      );
      progress(
        sending
          ? t("相手の同意を待っています", "Waiting for consent")
          : t("接続しています…", "Connecting…"),
      );
      nextPoll = 0;
      if (stream && !sending) startPipe(x, link.point);
    },
  );
  if (sending) {
    const el = $("[name=transport]");
    const toggle = () => {
      const direct = el.value === "direct";
      $("#pipeTerms").hidden = direct;
      $("#directTerms").hidden = !direct;
      $("[name=stun]").disabled = !direct;
    };
    el.onchange = toggle;
    toggle();
  }
}
const interrupted = () =>
  t(
    "直接接続できませんでした。別の回線でお試しください。",
    "Direct connection failed. Try another network.",
  );
function attachChannel(x, ch) {
  if (x !== transfer || x.channel || ch.label !== "ne3xs-media-v1") {
    ch.close();
    return;
  }
  x.channel = ch;
  ch.binaryType = "arraybuffer";
  const fail = () => {
    if (!x.complete) endPeer(x, interrupted());
  };
  ch.onerror = fail;
  ch.onclose = () => {
    if (!x.complete) fail();
  };
  let packets = [],
    hash,
    finished = false;
  ch.onopen = async () => {
    try {
      if (x !== transfer) return;
      progress(t("転送中…", "Transferring…"));
      if (!x.sending) return;
      const bytes = new Uint8Array(await x.file.arrayBuffer());
      hash = await digest(bytes);
      ch.send(JSON.stringify([...hash]));
      await send(ch, bytes, x.id, true);
      x.sent = true;
    } catch {
      fail();
    }
  };
  ch.onmessage = async ({ data: frame }) => {
    try {
      if (x !== transfer) return;
      if (finished) throw Error();
      if (x.sending) {
        if (frame !== "verified" || !x.sent) throw Error();
        x.complete = true;
        showClip(x.file, true);
        endPeer(x);
        return;
      }
      if (!hash) {
        if (typeof frame !== "string" || frame.length > 160) throw Error();
        hash = JSON.parse(frame);
        if (
          !Array.isArray(hash) ||
          hash.length !== 32 ||
          !hash.every((n) => Number.isInteger(n) && n >= 0 && n < 256)
        )
          throw Error();
        return;
      }
      if (
        !(frame instanceof ArrayBuffer) ||
        frame.byteLength !==
          16 + Math.min(16384, x.bytes - packets.length * 16384)
      )
        throw Error();
      packets.push(frame);
      if (packets.length !== Math.ceil(x.bytes / 16384)) return;
      finished = true;
      const bytes = await receive(packets, x.id, hash, x.bytes, true);
      if (transfer !== x) return;
      const blob = await playable(bytes, x.mime);
      if (transfer !== x) return;
      showClip(blob, false);
      x.complete = true;
      ch.send("verified");
      peerPanel("");
      setTimeout(() => endPeer(x, "", false), 2000);
    } catch {
      fail();
    }
  };
}
async function describe(x, offer, retry = false) {
  const endpoint =
    retry && x.stun === "stun:stun.l.google.com:19302"
      ? "stun:stun1.l.google.com:19302"
      : x.stun;
  const pc = (x.pc = new RTCPeerConnection({
    iceServers: [{ urls: endpoint }],
  }));
  pc.onconnectionstatechange = () => {
    if (!x.complete && pc.connectionState === "failed")
      endPeer(x, interrupted());
  };
  if (offer) attachChannel(x, pc.createDataChannel("ne3xs-media-v1"));
  else {
    pc.ondatachannel = (ev) => attachChannel(x, ev.channel);
    await pc.setRemoteDescription({ type: "offer", sdp: x.offer });
  }
  progress(
    retry
      ? t("接続先を再確認しています…（2/2）", "Retrying connection (2/2)…")
      : t("接続先を確認しています…", "Finding a connection…"),
  );
  await pc.setLocalDescription(
    offer ? await pc.createOffer() : await pc.createAnswer(),
  );
  await new Promise((resolve) => {
    const timeout = setTimeout(resolve, 7500);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(timeout);
        resolve();
      }
    };
    pc.onicegatheringstatechange();
  });
  if (transfer !== x) return;
  const { type, sdp } = pc.localDescription;
  if (!/^a=candidate:/m.test(sdp)) {
    if (!retry) {
      pc.onconnectionstatechange = null;
      pc.ondatachannel = null;
      if (x.channel) {
        x.channel.onopen =
          x.channel.onmessage =
          x.channel.onerror =
          x.channel.onclose =
            null;
        x.channel = null;
      }
      pc.close();
      if (transfer === x) return describe(x, offer, true);
      return;
    }
    endPeer(
      x,
      t(
        "この回線では直接接続できず、ファイルは届いていません。別の回線でお試しください。",
        "No direct route on this network. File not delivered. Try another network.",
      ),
      true,
      "no_route",
    );
    return;
  }
  await api("rtc/describe", { id: x.id, type, sdp });
}
let pending;
async function peerPoll() {
  const p = active,
    x = transfer;
  if (
    (!x && ((!data?.incoming && !pending) || data?.pressure >= 3)) ||
    peerBusy ||
    !data ||
    !p ||
    Date.now() < nextPoll ||
    document.hidden ||
    !window.crypto?.subtle ||
    !data.prompts.some(
      (q) => q.id === p && !q.closed && q.expires > serverSeconds(),
    ) ||
    !data.replies.some((r) => r.p === p)
  )
    return;
  peerBusy = true;
  try {
    const { links } = await api("rtc/list?p=" + encodeURIComponent(p));
    if (active !== p || x !== transfer) return;
    if (!x) {
      const l = (pending = links.find(
        (l) =>
          !l.mine &&
          ["invite", "https_invite"].includes(l.phase) &&
          replyBy(l.r),
      ));
      if (l && $("#peerStatus [data-a=receivePeer]")?.dataset.id === l.id)
        return;
      if (l)
        peerPanel(
          (replyBy(l.r).mine
            ? t("質問した人", "Asker")
            : whoLabel(replyBy(l.r))) +
            " · " +
            (l.mime.startsWith("image/")
              ? t("画像", "Image")
              : t("音声", "Audio")) +
            " · " +
            Math.ceil(l.bytes / 1024) +
            " KiB",
          btn("receivePeer", t("確認", "Review"), l.id) +
            btn("denyPeer", t("拒否", "Decline"), l.id),
        );
      else if ($("#peerStatus [data-a=receivePeer]")) peerPanel("");
      return;
    }
    const link = links.find((l) => l.id === x.id);
    if (!link) {
      endPeer(
        x,
        x.complete ? "" : t("転送が終了しました", "Transfer ended"),
        false,
      );
      return;
    }
    if (x.stream) {
      if (x.sending && link.phase === "https_stream") startPipe(x, link.point);
      if (x.sending && link.phase === "verified" && x.started) {
        showClip(x.file, true);
        x.complete = true;
        endPeer(x);
      }
      return;
    }
    if (link.phase === "no_route") {
      endPeer(
        x,
        t(
          "相手の回線で直接接続できず、ファイルは届いていません。",
          "The other device could not find a direct route. File not delivered.",
        ),
      );
      return;
    }
    if (x.sending && link.phase === "accepted" && !x.pc)
      await describe(x, true);
    if (!x.sending && link.phase === "offer" && !x.pc) {
      x.offer = link.sdp;
      await describe(x, false);
    }
    if (x.sending && link.phase === "answer" && x.pc && !x.pc.remoteDescription)
      await x.pc.setRemoteDescription({ type: "answer", sdp: link.sdp });
  } catch (err) {
    if (x && !x.complete && !x.stream) endPeer(x, interrupted());
  } finally {
    peerBusy = false;
    nextPoll =
      Date.now() +
      (transfer
        ? 1300
        : streamSocket?.readyState === 1
          ? 5000
          : data?.pressure
            ? 20000
            : 10000);
  }
}
setInterval(peerPoll, 800);
window.addEventListener("pagehide", resetPeer);

paint();
render();
(document.body.hasAttribute("data-guest")
  ? Promise.resolve()
  : sync(true)
).finally(() => {
  deepLink();
  if (location.hash === "#deleted")
    notice(t("アカウントを削除しました", "Account deleted"));
});
let quietSince = 0;
for (const name of ["visibilitychange", "pointerdown", "keydown"])
  document.addEventListener(
    name,
    () => {
      quietSince = 0;
    },
    { passive: true },
  );
async function loop() {
  // A write or a foreground refresh already owns the connection. Recheck
  // readiness locally instead of falling into the five-second quiet interval.
  if (data && !document.hidden && (busy || syncing)) {
    setTimeout(loop, 250);
    return;
  }
  if (data && document.hidden) {
    setTimeout(loop, 1000);
    return;
  }
  const started = performance.now();
  if (
    data?.pressure !== 3 ||
    new Date().toISOString().slice(0, 7) !== blockedMonth
  )
    await sync();
  // Budget round trips inside each interval, including the opening window.
  const recentAnswer =
    mode === "answer" &&
    active &&
    data?.replies.some(
      (r) => r.p === active && r.mine && r.at >= serverSeconds() - 90,
    );
  const pendingQuestion = data?.prompts.some(
    (p) =>
      p.mine &&
      !p.closed &&
      !p.covered &&
      p.expires > serverSeconds() &&
      !data.replies.some((r) => r.p === p.id && !r.mine),
  );
  const waiting =
    pendingQuestion ||
    !!sideRoot ||
    recentAnswer ||
    (mode === "answer" && !active) ||
    (mode === "ask" && active && !data?.replies.some((r) => r.p === active));
  const opening = bridgeOpening(
    streamSocket,
    performance.now(),
    (pendingQuestion || !!sideRoot) && !document.hidden,
    !data || offline || transfer || data?.pressure,
  );
  const urgent =
    opening ||
    (waiting && streamSocket?.readyState === 1 && !transfer && !data?.pressure);
  const justAnswered =
    mode === "ask" &&
    active &&
    data?.replies.some(
      (r) => !r.mine && r.p === active && r.at >= serverSeconds() - 90,
    );
  const interval =
    waiting && !document.hidden && data
      ? Math.max(
          urgent ? 300 : 750,
          (urgent
            ? 1000
            : mode === "ask" && streamSocket?.readyState === 1 && !transfer
              ? 1600
              : 2200) -
            (performance.now() - started),
        )
      : justAnswered &&
          streamSocket?.readyState === 1 &&
          !transfer &&
          !data?.pressure
        ? Math.max(300, 1350 - (performance.now() - started))
        : 5000;
  const slow =
    waiting || streamSocket?.readyState === 1
      ? 0
      : data?.pressure === 2
        ? 15000
        : data?.pressure === 1
          ? 7000
          : 0;
  const quiet = data && mode === "ask" && !active && !waiting && !transfer;
  if (!quiet) quietSince = 0;
  else if (!quietSince) quietSince = Date.now();
  const delay = offline
    ? navigator.onLine && data && waiting
      ? 3000
      : 30000
    : quiet
      ? Date.now() - quietSince >= 60000
        ? 120000
        : 30000
      : Math.max(slow, interval);
  const original = active,
    originalMode = mode,
    awaitingOpen = waiting && streamSocket?.readyState === 0,
    since = Date.now();
  function tick() {
    if (
      (awaitingOpen &&
        streamSocket?.readyState === 1 &&
        Date.now() - since >= 800) ||
      (quiet && !quietSince && Date.now() - since >= 30000) ||
      active !== original ||
      mode !== originalMode ||
      Date.now() - since >= delay
    )
      return loop();
    setTimeout(
      tick,
      Math.max(50, Math.min(1000, delay - (Date.now() - since))),
    );
  }
  setTimeout(tick, Math.min(delay, 1000));
}
setTimeout(loop, 1500);
window.addEventListener("online", () => {
  if (!document.hidden && !busy && !syncing && (data || offline)) sync(true);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && data && !busy && !syncing) sync(true);
});
