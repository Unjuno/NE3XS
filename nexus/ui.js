
// Explicit, tab-local diagnostics. No payloads, identifiers or network reporting.
const recordLimit = (() => {
  try { if (sessionStorage.ne3xsLimits !== "1") return () => {}; }
  catch { return () => {}; }
  const history = [];
  function note(kind, value=0) {
    history.push({at:Date.now(), kind, value, hidden:document.hidden});
    if(history.length>160) history.shift();
  }
  window.ne3xsLimits = () => history.map(row => ({...row}));
  for (const name of ["freeze","resume","visibilitychange"])
    document.addEventListener(name,()=>note(name));
  for (const name of ["online","offline","pageshow","pagehide"])
    window.addEventListener(name,e=>note(name, Number(!!e.persisted)));
  if(document.wasDiscarded) note("discarded");
  return note;
})();
async function observedRequest(path, init) {
  let response;
  if(path.startsWith("sync/")){
    const timeout=AbortSignal.timeout(8000);
    init={...init,signal:init.signal?AbortSignal.any([init.signal,timeout]):timeout};
  }
  try { response=await fetch("/api/"+path,init); }
  catch(error) { if(init?.signal?.aborted)throw error; recordLimit(navigator.onLine?"network-unknown":"offline-request"); throw error; }
  if (!response.ok && response.headers.get("X-Ne3xs-Origin")!=="worker")
    recordLimit(response.headers.has("cf-ray")?"edge-path-unconfirmed":"unattributed-http",response.status);
  return response;
}
const $ = (s) => document.querySelector(s),
  all = (s) => [...document.querySelectorAll(s)],
  escapeHtml = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"),
  e = escapeHtml;
const deviceEnglish=()=>/^en\b/i.test(navigator.language);
// Use only for preferences, never for identity, tab leases or replica consent.
const transientPrefs = new Map();
function preference(key) {
  if (transientPrefs.has(key)) return transientPrefs.get(key);
  try { return localStorage.getItem(key); } catch { return null; }
}
function setPreference(key, value) {
  try {
    localStorage.setItem(key, value);
    transientPrefs.delete(key);
    return true;
  } catch {
    transientPrefs.set(key, value);
    return false;
  }
}
const savedLocale = preference("locale");
let en = savedLocale==="en" || (!["ja","en"].includes(savedLocale)&&deviceEnglish()),
  t = (a, b) => (en ? b : a),
  data = null,
  mode = "ask",
  active = "",
  timer,
  busy = false,
  cb,
  archive = [],
  scope = "",
  cursor = 0,
  offline = false;
const paths = {
  follow: "M10 5 3 12l7 7M3 12h11q7 0 7 7",
  star: "M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 18l-5.8 2.9 1.1-6.5-4.7-4.6 6.5-.9Z",
  menuLines:"M3 5h18M3 12h18M3 19h18",
  profileA:"M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0",
  playCube:"M12 2 21 7V17L12 22 3 17V7ZM3 7l9 5 9-5M12 12V22M7 13v.5M16 16v.5M18 12v.5M12 7h.2",
  boltA:"M14 2 4 14h7l-1 8 10-12h-7Z",
  panel: "M4 4H20V20H4ZM10 4V20",
  plus: "M12 4V20M4 12H20",
  clip: "M20 11 11 20a6 6 0 0 1-8.5-8.5L12 2a4 4 0 0 1 5.66 5.66L8.3 17a2 2 0 1 1-2.83-2.83l8.8-8.8",
  ask: "M7 3.5h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-6l-5.5 4v-4.3A4 4 0 0 1 3 13.5v-6a4 4 0 0 1 4-4ZM8 10.5h.2m3.7 0h.2m3.7 0h.2",
  answer: "M4 20L9 19L21 7L17 3L5 15ZM14 6L18 10",
  moon: "M20 15A9 9 0 1 1 9 3A9 9 0 0 0 20 15Z",
  send: "M12 21V3M4 11l8-8 8 8",
  x: "M6 6L18 18M18 6L6 18",
  key: "M15 13a5 5 0 1 0-4-4l-8 8v4h4v-3h3v-3h2l2-2zM17 7h.01",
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
// Reuse the four locale/precision combinations across wallet and feed updates.
const amountFormats=new Map();
function formattedAmount(n,digits){
  const locale=en?"en":"ja",key=locale+digits;
  if(!amountFormats.has(key))
    amountFormats.set(key,new Intl.NumberFormat(locale,{maximumFractionDigits:digits}));
  return amountFormats.get(key).format(n/1e6)+" EMP";
}
const emp = n=>formattedAmount(n,6);
function compactEmp(n) {
  return n%10000===0 ? emp(n) : t("約","≈")+formattedAmount(n,2);
}
function ledgerName(kind) {
  return (
    {
      contribution: t("ブースト初答報酬","Boost first reply"),
      question:t("質問","Question"),
      extra_reward:t("追加回答報酬","Extra answer reward"),
      view_reward:t("回答報酬","Answer reward"),
      shortage: t("回答者不足時の報酬","Shortage reward"),
      mine: t("旧評価報酬", "Past rating reward"),
      grant: t("初回付与", "Welcome credit"),
      extra_share: t("旧追加回答の還元", "Legacy answer share"),
      priority_bonus:t("不足時の追加報酬","Priority reply bonus"),
      priority_slot:t("優先配信枠","Priority delivery"),
      extra_slot:t("追加配信枠","Extra delivery"),
      utility: t("配信・拡張", "Delivery and extras"),
      reserve: t("報酬の確保", "Reward budget reserved"),
      refund: t("未使用分の返還", "Unused budget returned"),
      release: t("懸賞の受取", "Bounty received"),
      tip: t("チップ", "Tip"),
    }[kind] || t("取引", "Transaction")
  );
}
// Local activity only. Never persist arrival times or presentation identities.
let arrivals=new Map();
// Mark only newly received replies, never restored history or a redraw.
const freshAnswers=new Set();
function markArrival(r){
  if(!r.mine && r.p===active && mode==="ask" && !document.hidden && !dialog.open)
    freshAnswers.add(r.id);
}
function recentReply(r,seconds){
  return performance.now()-(arrivals.get(r.id)??-Infinity)<=seconds*1000;
}
function cleanArchive(items){
  return items.map(p=>({...p,replies:(p.replies||[]).map(({id,p,body,media,mine,tipped})=>({id,p,body,media,mine,tipped}))}));
}
function tipReason() {
  if (!data) return "";
  if (data.balance < 1e6)
    return t(
      "チップには1 EMP必要です。", "A tip costs 1 EMP.",
    );
  return "";
}
function shortage(cost) {
  if (!data || cost * 1e6 <= data.balance) return "";
  return t(
    "あと" + emp(cost * 1e6 - data.balance) + "必要です",
    "Need " + emp(cost * 1e6 - data.balance) + " more",
  );
}
const quick = $("#quick"),
  shortText = $("#quick textarea"),
  quickSend = $("#quick button[type=submit]");
let shortId = "",
  shortScope = "",
  sendingQuick = false,
  quickAt = -Infinity;
const shortDrafts = new Map();
// Never restore one account's text into another. Text only, not media or credentials.
function memoKey(owner=scope){return "ne3xs:text:"+(owner||"guest")}
function memo(id,body){
  if(!id)return;
  try{
    const key=memoKey(), rows=JSON.parse(sessionStorage.getItem(key)||"{}");
    delete rows[id];
    if(body)rows[id]={body,at:Date.now()};
    sessionStorage.setItem(key,JSON.stringify(Object.fromEntries(Object.entries(rows).slice(-12))));
  }catch{recordLimit("draft-storage")}
}
function restoreText(owner){
  try{
    const rows=JSON.parse(sessionStorage.getItem(memoKey(owner))||"{}");
    for(const [id,row] of Object.entries(rows)){
      if(typeof row.body!=="string" || Date.now()-row.at>86400000)continue;
      if(id==="question"){
        if(!draft.value && mode==="ask" && !active)draft.value=row.body;
        else if(mode==="answer")parkedAsk={owner,text:row.body,config:{...cfg}};
      }else if(owner && data?.prompts.some(p=>p.id===id && !p.mine && !p.closed && p.expires>serverSeconds()) &&
         !data.replies.some(r=>r.mine && r.p===id))shortDrafts.set(id,{body:row.body,key:null});
    }
  }catch{recordLimit("draft-restore")}
}
function forgetText(){
  try{sessionStorage.removeItem(memoKey())}catch{}
  shortDrafts.clear();parkedAsk=null;draft.value="";
}
// Selected files stay local until the user sends. Reply drafts are keyed by prompt.
const bundles = new Map(), openedFiles = new Map();
let fileOwner="", preparing=false;
const composeKey=()=>mode==="ask"?"question":active;
// Empty strings are reserved for erased posts in storage and live delivery.
// Keep the same descriptive label in history and the immediate response.
function postBody(text,bundle){
  if(text.trim()||!bundle)return text.trim();
  const images=bundle.clips.filter(c=>c.kind==="i").length;
  const audio=bundle.clips.length-images;
  return [images&&t("画像 "+images+"件",images===1?"1 image":images+" images"),
    audio&&t("音声 "+audio+"件",audio===1?"1 audio clip":audio+" audio clips")].filter(Boolean).join(" · ");
}
function discardBundle(key) {
  bundles.get(key)?.clips.forEach(c=>URL.revokeObjectURL(c.url));
  bundles.delete(key);
}
function fileScope(){
  if(fileOwner!==scope){
    if(fileOwner)for(const key of bundles.keys())discardBundle(key);
    fileOwner=scope;
  }
  for(const key of bundles.keys())if(key!=="question" && !data?.prompts.some(p=>p.id===key&&!p.closed&&p.expires>serverSeconds()))discardBundle(key);
}
async function prepareClip(file) {
  const unsupported=t("このファイルを読み込めません。画像か音声を選んでください。","Choose a supported image or audio file.");
  if(!file.size || file.size>24*1024*1024)throw Error(t("元のファイルは24 MBまでです","Original files must be under 24 MB"));
  if(file.type.startsWith("image/")&&file.type!=="image/svg+xml"){
    const bitmap=await createImageBitmap(file).catch(()=>null);
    if(!bitmap)throw Error(unsupported);
    const canvas=document.createElement("canvas"),scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.84));
    if(!blob||blob.size>2097152)throw Error(t("小さい画像を選んでください","Choose a smaller image"));
    return {blob,kind:"i"};
  }
  if(!file.type.startsWith("audio/"))throw Error(unsupported);
  // Re-encode decoded samples only. No filename, location, album art or tags.
  const audio=new OfflineAudioContext(1,1,16000);
  const track=await audio.decodeAudioData(await file.arrayBuffer()).catch(()=>null);
  if(!track)throw Error(unsupported);
  if(track.duration>60)throw Error(t("音声は1件60秒までです","Audio is limited to 60 seconds per clip"));
  const count=track.length,buf=new ArrayBuffer(44+count*2),v=new DataView(buf);
  [0x46464952,36+count*2,0x45564157,0x20746d66,16,65537,16000,32000,1048578,0x61746164,count*2]
    .forEach((n,i)=>v.setUint32(i*4,n,true));
  const channels=Array.from({length:track.numberOfChannels},(_,i)=>track.getChannelData(i));
  for(let i=0;i<count;i++){
    let sample=0;
    for(const ch of channels)sample+=ch[i];
    v.setInt16(44+2*i,32767*Math.max(-1,Math.min(1,sample/channels.length)),true);
  }
  return {blob:new Blob([buf],{type:"audio/wav"}),kind:"a",seconds:Math.ceil(track.duration)};
}
function showDraftFiles(form,key){
  const b=bundles.get(key), tray=form.querySelector(".clips"), picker=form.querySelector(".pick input");
  picker.disabled=busy||preparing||b?.clips.length===5;
  picker.ariaLabel=picker.parentNode.title=t("画像・音声を追加（合計5件、音声は各60秒まで）","Attach up to 5 images or audio clips (60s each)");
  if(tray.bundle===b&&tray.lang===document.documentElement.lang)return;
  tray.bundle=b;tray.lang=document.documentElement.lang;tray.replaceChildren();
  if(!b)return;
  b.clips.forEach((c,i)=>{
    const button=document.createElement("button");button.type="button";
    button.ariaLabel=t("添付を削除 ","Remove attachment ")+(i+1);
    if(c.kind==="i"){
      const img=document.createElement("img");img.alt="";img.src=c.url;button.append(img);
    }else button.append("♫ "+c.seconds+t("秒","s"));
    button.append(" ×");
    button.onclick=()=>{
      if(busy||preparing||b!==bundles.get(key))return;
      URL.revokeObjectURL(c.url);
      const clips=b.clips.filter(x=>x!==c);
      if(clips.length)bundles.set(key,{clips});else bundles.delete(key);
      if(form===quick){const d=shortDrafts.get(key);if(d)d.key=null;}
      refreshClips();
    };
    tray.append(button);
  });
  const info=document.createElement("small");
  info.textContent=b.clips.length+"/5 · "+(key==="question"?t("配信先の回答者に共有","Shared with matched responders"):t("質問者に共有","Shared with the asker"))+
    t(" · 暗号化して一時保存（最長24時間閲覧可）"," · Encrypted storage, viewable up to 24h");
  tray.append(info);
}
function refreshClips(){updateSend();if(!quick.hidden)resizeShort();}
for(const form of [$("#composer"),quick]){
  const picker=form.querySelector(".pick input");
  const keyFor=()=>form===quick?shortId:composeKey();
  let selected;
  picker.onclick=()=>{selected=keyFor()};
  picker.onchange=async()=>{
    const files=Array.from(picker.files);picker.value="";
    const key=keyFor(),owner=scope;
    if(!files.length||busy||preparing||!key||(selected&&selected!==key))return;
    const clips=bundles.get(key)?.clips||[];
    if(files.length+clips.length>5)return notice(t("画像と音声は合計5件までです","Choose up to five images and audio clips in total"));
    preparing=true;refreshClips();
    try{
      const added=[];
      for(const f of files)added.push(await prepareClip(f));
      if(key!==keyFor()||owner!==scope||form.hidden)return;
      for(const c of added)c.url=URL.createObjectURL(c.blob);
      bundles.set(key,{clips:clips.concat(added)});
      if(form===quick)shortDrafts.set(key,{body:shortText.value,key:null});
    }catch(err){notice(err.message)}
    finally{preparing=false;refreshClips()}
  };
}
async function uploadBundle(b){
  if(!b)return {};
  if(!b.token){
    const parts=b.clips.map(c=>c.blob);
    const res=await observedRequest("upload",{method:"POST",headers:{"X-NE3XS-Client":"1","Content-Type":"application/octet-stream",
      "X-NE3XS-Parts":parts.map(p=>p.size).join(",")},body:new Blob(parts)});
    if(!res.ok)throw Error(res.status===429?t("添付の上限です。時間をおいてください","Upload limit reached. Try later."):t("添付を送れません。下書きは残っています","Upload failed. Your draft is still here."));
    Object.assign(b,await res.json());
  }
  return {bundle:b.token};
}
function fileLinks(row){
  if(!/^[ia]{1,5}$/.test(row.media||""))return "";
  return '<div class="received">'+["i","a"].map(kind=>{
    const buttons=Array.from(row.media,(k,i)=>k!==kind?"":
    '<button type="button" disabled data-slot="'+i+'" data-post="'+e(row.id)+'" data-kind="'+k+'" aria-label="'+
    (k==="i"?t("画像を拡大","Enlarge image"):t("音声を再生","Play audio"))+' '+(i+1)+'">'+
    (k==="i"?"…":'<span class="audioGlyph" aria-hidden="true"></span><time>–:––</time>')+'</button>').join("");
    return buttons?'<div class="clipRow">'+buttons+'</div>':"";
  }).join("")+"</div>";
}
const clipQueue=new Set();
let loadingClips=0;
const nearby=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries){
    if(isIntersecting && target.isConnected)clipQueue.add(target);
    else clipQueue.delete(target);
  }
  pumpClips();
},{rootMargin:"150px"});
function pumpClips(){
  for(const btn of clipQueue){
    if(loadingClips>=3)break;
    clipQueue.delete(btn);
    nearby.unobserve(btn);
    if(!btn.isConnected||btn.busy)continue;
    btn.busy=true;
    loadingClips++;
    loadClip(btn).finally(()=>{loadingClips--;pumpClips()});
  }
}
function releaseFiles(){
  for(const [btn,url] of openedFiles)if(!btn.isConnected){
    nearby.unobserve(btn);clipQueue.delete(btn);btn.abort?.abort();
    btn.querySelector("audio")?.pause();btn.viewer?.close();
    if(url)URL.revokeObjectURL(url);
    openedFiles.delete(btn);
  }
  for(const btn of $("#feed").querySelectorAll("button[data-slot]")){
    if(!openedFiles.has(btn)){openedFiles.set(btn,null);nearby.observe(btn)}
  }
}
function clipTime(seconds){
  const s=Math.max(1,Math.round(seconds));
  return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");
}
async function loadClip(btn){
  const {post,slot,kind}=btn.dataset;
  const fail=()=>{
    if(!btn.isConnected)return;
    btn.dataset.failed="1";btn.disabled=false;
    btn.textContent=t("再試行","Retry");
    btn.ariaLabel=t("添付を再取得","Retry attachment")+" "+(+slot+1);
  };
  try{
    btn.abort=new AbortController();
    const res=await observedRequest("files?post="+encodeURIComponent(post)+"&slot="+slot,{headers:{"X-NE3XS-Client":"1"},signal:btn.abort.signal});
    if(!res.ok)throw Error();
    const blob=await res.blob();
    if(!btn.isConnected)return;
    const el=document.createElement(kind==="i"?"img":"audio");
    el.onerror=fail;
    if(kind==="i"){
      el.alt=t("添付画像 ","Image ")+(+slot+1);
      el.onload=()=>{btn.disabled=false;btn.ariaLabel=t("画像を拡大 ","Enlarge image ")+(+slot+1)};
      btn.replaceChildren(el);
    }else{
      el.preload="metadata";
      const time=document.createElement("time"),glyph=document.createElement("span");
      glyph.className="audioGlyph";glyph.ariaHidden="true";
      const update=()=>{
        if(!Number.isFinite(el.duration))return;
        const playing=!el.paused&&!el.ended;
        btn.classList.toggle("playing",playing);
        time.textContent=clipTime(playing?el.duration-el.currentTime:el.duration);
        btn.ariaLabel=(playing?t("一時停止","Pause"):t("音声を再生","Play audio"))+" "+(+slot+1)+" · "+clipTime(el.duration);
        btn.disabled=false;
      };
      el.onloadedmetadata=el.onplay=el.onpause=el.onended=el.ontimeupdate=update;
      btn.replaceChildren(glyph,time,el);
    }
    el.src=URL.createObjectURL(blob);openedFiles.set(btn,el.src);
  }catch{fail()}
}
$("#feed").addEventListener("click",ev=>{
  const btn=ev.target.closest("button[data-slot]");
  if(!btn||btn.disabled)return;
  if(btn.dataset.failed){
    btn.disabled=true;delete btn.dataset.failed;
    if(openedFiles.get(btn))URL.revokeObjectURL(openedFiles.get(btn));
    loadClip(btn);return;
  }
  const audio=btn.querySelector("audio");
  if(audio){
    if(!audio.paused)return audio.pause();
    for(const other of $("#feed").querySelectorAll(".received audio"))if(other!==audio)other.pause();
    audio.play().catch(()=>notice(t("再生できません","Playback unavailable")));return;
  }
  const box=btn.viewer=document.createElement("dialog");
  box.className="imageViewer";box.ariaLabel=btn.ariaLabel;
  const close=document.createElement("button");
  close.type="button";close.textContent="×";close.ariaLabel=t("閉じる","Close");
  box.append(btn.querySelector("img").cloneNode(),close);
  box.onclick=()=>box.close();
  box.onclose=()=>{box.remove();btn.viewer=null};
  document.body.append(box);box.showModal();
});
let featured = null,
  sideRoot = "",
  pausedReply = null;
const offersOn = () => preference("whileWaiting:" + scope) !== "off";
const tips=new Set(), paying=new Set();
let deckRows=[];
const reader=$("#scroll");
const visibleReplies=new Set();
// Keep the original text node intact for wrapping, selection and assistive
// technology. Only the paint of the unread suffix changes between frames.
const motion=matchMedia("(prefers-reduced-motion: reduce)");
const revealing=new Map(), maxReveals=3;
let revealFrame=0, suffixes, leading, graphemes;
function finishReveal(el){
  const run=revealing.get(el);
  if(!run)return;
  suffixes.delete(run.range);
  leading.delete(run.edge);
  revealing.delete(el);
  if(!revealing.size){
    CSS.highlights.delete("reply-suffix");
    CSS.highlights.delete("reply-edge");
    cancelAnimationFrame(revealFrame);
    revealFrame=0;
  }
}
function finishReveals(){
  for(const el of revealing.keys())finishReveal(el);
}
function paintReplies(now){
  revealFrame=0;
  for(const [el,run] of revealing){
    const elapsed=(now-run.start)/run.step;
    let n=run.n;
    while(n<run.ends.length && elapsed>=run.beats[n])n++;
    if(!el.isConnected || dialog.open || n>=run.ends.length)finishReveal(el);
    else if(n!==run.n){
      run.range.setStart(run.node,run.ends[n-1]);
      run.edge.setEnd(run.node,run.ends[n-1]);
      run.edge.setStart(run.node,run.ends[n-2]);
      run.n=n;
    }
  }
  if(revealing.size)revealFrame=requestAnimationFrame(paintReplies);
}
function planReveal(el){
  const node=el.querySelector(".replyText")?.firstChild;
  if(!node || node.nodeType!==Node.TEXT_NODE || node.length<2 || motion.matches ||
     !Intl.Segmenter || !CSS.highlights || !window.Highlight)return;
  graphemes??=new Intl.Segmenter(undefined,{granularity:"grapheme"});
  // Hold punctuation briefly, but keep one time budget for the entire
  // message. A dropped frame never causes a growing backlog of characters.
  const ends=[],beats=[];
  let beat=0;
  for(const {index,segment} of graphemes.segment(node.data)){
    ends.push(index+segment.length);
    beats.push(beat);
    beat+=/[。！？.!?\n]/u.test(segment)?3:/[、，,]/u.test(segment)?2:1;
  }
  if(ends.length<2)return;
  return {el,node,ends,beats};
}
function revealReply({el,node,ends,beats}){
  if(revealing.size>=maxReveals)finishReveal(revealing.keys().next().value);
  const range=new Range();
  range.setStart(node,ends[0]);
  range.setEnd(node,node.length);
  suffixes??=new Highlight();
  suffixes.add(range);
  const edge=new Range();
  edge.setStart(node,0);
  edge.setEnd(node,ends[0]);
  leading??=new Highlight();
  leading.add(edge);
  if(!revealing.size){
    CSS.highlights.set("reply-suffix",suffixes);
    CSS.highlights.set("reply-edge",leading);
  }
  revealing.set(el,{range,edge,node,ends,beats,n:1,start:performance.now(),step:Math.min(40,1800/beats.at(-1))});
  if(!revealFrame)revealFrame=requestAnimationFrame(paintReplies);
}
motion.addEventListener("change",finishReveals);
document.addEventListener("visibilitychange",finishReveals);
reader.addEventListener("pointerdown",finishReveals,{passive:true});
reader.addEventListener("scroll",finishReveals,{passive:true});
document.addEventListener("keydown",finishReveals);
// Viewing is separate from the local unread marker.
const dwell=new Map(), receipts=new Set();
function cancelDwell(){
  for(const t of dwell.values())clearTimeout(t);
  dwell.clear();
}
function visibleAnswer(el,box=el.getBoundingClientRect(),frame=reader.getBoundingClientRect()){
  if(document.hidden||mode!=="ask"||document.querySelector("dialog[open]")||!el.isConnected)return false;
  const top=Math.max(frame.top,box.top,0);
  const bottom=Math.min(frame.bottom,box.bottom,innerHeight);
  return bottom-top>=Math.min(box.height*.5,frame.height*.5) && bottom>top &&
    el.contains(document.elementFromPoint(box.left+box.width/2,(top+bottom)/2));
}
const viewQueues=new Map();
function queueCredit(account,id){
  let q=viewQueues.get(account);
  if(!q){
    q=[];viewQueues.set(account,q);
    setTimeout(()=>{
      viewQueues.delete(account);
      while(q.length)void settleViews(account,q.splice(0,12));
    },60);
  }
  q.push(id);
}
async function settleViews(account,ids){
  const request=crypto.randomUUID();
  const [r,...also]=ids;
  for(let attempt=0;attempt<3;attempt++){
    if(account!==scope)return;
    try{await api("viewed",also.length?{r,also}:{r},request);return}
    catch(e){
      if(also.length && ["INVALID_INPUT","FORBIDDEN","NOT_FOUND"].includes(e.code)){
        for(const id of ids)await settleViews(account,[id]);
        return;
      }
      if(e.code && !["QUEUE_SATURATED","EMP_MUTATIONS_PAUSED"].includes(e.code))break;
      await new Promise(resolve=>setTimeout(resolve,1500*2**attempt));
    }
  }
  for(const id of ids)receipts.delete(account+":"+id);
}
function observeVisibleAnswer(el){
  const id=el.dataset.answer,account=scope,key=account+":"+id;
  if(!id||!account||receipts.has(key)||dwell.has(key))return;
  dwell.set(key,setTimeout(async()=>{
    dwell.delete(key);
    if(account!==scope||!visibleAnswer(el))return;
    receipts.add(key);
    queueCredit(account,id);
  },800));
}
document.addEventListener("visibilitychange",()=>{cancelDwell();if(!document.hidden)trackReader()});
reader.addEventListener("scroll",cancelDwell,{passive:true});
let readFrame=0;
function trackReader(){
  if(readFrame)return;
  readFrame=requestAnimationFrame(()=>{
    readFrame=0;
    if(!deckRows.length||mode!=="ask"||document.hidden||dialog.open)return;
    const rect=reader.getBoundingClientRect();
    const top=Math.max(rect.top,0);
    const list=$("#feed .answerStream");
    if(!list)return;
    const cards=list.children;
    const live=data?.prompts.find(q=>q.id===active);
    if(!live)return;
    let changed=false;
    // Skip all answers above the viewport, even for very long threads.
    let low=0,high=cards.length;
    while(low<high){
      const mid=(low+high)>>1;
      if(cards[mid].getBoundingClientRect().bottom<=top)low=mid+1;
      else high=mid;
    }
    for(let i=low;i<cards.length;i++){
      const el=cards[i],r=el.getBoundingClientRect();
      if(r.top>=rect.bottom)break;
      const unread=!readReplies.has(el.dataset.answer);
      const key=scope+":"+el.dataset.answer;
      const pending=live.mine && !receipts.has(key) && !dwell.has(key);
      if(!(unread || pending) || !visibleAnswer(el,r,rect))continue;
      if(pending)observeVisibleAnswer(el);
      if(unread){
        visibleReplies.add(el.dataset.answer);
        changed=true;
      }
    }
    // Scrolling changes the unread state, never the thread or its composer.
    if(changed)renderHistory(false);
  });
}
reader.addEventListener("scroll",trackReader,{passive:true});
const layoutObserver=new ResizeObserver(()=>{
  if($("#feed .answerStream")){ trackReader(); }
});
layoutObserver.observe($("#feed"));
layoutObserver.observe(reader);
document.addEventListener("visibilitychange",trackReader);
let readReplies = new Set(), historyCache;
function renderHistory(a){
  const mine = a ? [] : data?.prompts.filter(p=>p.mine) || [];
  const ownIds = new Set(mine.map(x=>x.id));
  const hist = a
    ? []
    : [...mine, ...archive.filter((x) => !ownIds.has(x.id))];
  const history = historyButtons(hist,a) || (a ? "" :
    "<p>"+t("まだ履歴はありません","Nothing here yet")+"</p>");
  if(lastHistory!==history || lastSelected!==active){
    if(lastHistory!==history) $("#hist").innerHTML=history;
    for(const item of all("#hist button")){
      const selected=item.dataset.id===active;
      item.classList.toggle("current",selected);
      if(selected)item.setAttribute("aria-current","page");
      else item.removeAttribute("aria-current");
    }
    lastHistory=history;
    lastSelected=active;
  }
  visibleReplies.clear();
}
function historyButtons(hist, a) {
  const unread = new Set();
  let dirty = false, count = 0;
  for (const r of data?.replies || []) {
    if (r.mine || readReplies.has(r.id)) continue;
    if (!a && r.p === active && visibleReplies.has(r.id) && !document.hidden) {
      readReplies.add(r.id);
      dirty = true;
    } else {
      unread.add(r.p);
      count++;
    }
  }
  const menu=$("#menu"), label=$("#histLabel");
  const labelKey = [a,en,count].join(":");
  const changedLabel = label.dataset.key !== labelKey;
  if(changedLabel){
    label.dataset.key=labelKey;
    label.textContent=a?"":t("最近の質問","Recent");
  }
  menu.classList.toggle("hasUnread",!!count);
  if(count){
    menu.ariaLabel=t("履歴と設定、未読"+count+"件","History and settings, "+count+" unread");
    if(changedLabel)label.insertAdjacentHTML("beforeend",btn("readAll",t("すべて既読にする","Mark all as read")));
    if(a && changedLabel)label.insertAdjacentHTML("beforeend",btn("mode",t("未読の回答 "+count+"件",count+" unread replies"),"ask"));
  } else menu.ariaLabel=menu.title;
  const askTab = $('#model [data-id="ask"]');
  if (count) {
    const badge = askTab.querySelector(".unreadCount") || document.createElement("span");
    badge.className = "unreadCount";
    // Flex gap is visual only. Separate the count in the text used by voice controls.
    badge.textContent = count > 99 ? " 99+" : " "+count;
    badge.setAttribute("aria-hidden","true");
    if(!badge.isConnected)askTab.append(badge);
    askTab.ariaLabel = t("聞く"+badge.textContent+(count>99?"、未読の回答"+count+"件":"件の未読回答"),
      "Ask"+badge.textContent+(count>99?", "+count:"")+(count===1?" unread reply":" unread replies"));
  } else {
    askTab.querySelector(".unreadCount")?.remove();
    askTab.removeAttribute("aria-label");
  }
  if (dirty)
    try {
      localStorage.setItem(
        "read:" + scope,
        JSON.stringify([...readReplies].slice(-600)),
      );
    } catch {}
  // Keep one snapshot of displayed fields. Never retain whole prompts or attachments.
  const prior = historyCache;
  const matches = prior && prior.scope === scope && prior.en === en && prior.a === a;
  let changed = !matches || prior.rows.length !== hist.length;
  let rows;
  for (let i=0; i<hist.length; i++) {
    const {id,body} = hist[i], mark = !a && unread.has(id);
    const old = matches && prior.rows[i];
    if (old && old.id === id && old.body === body && old.mark === mark) continue;
    rows ??= matches ? prior.rows.slice(0,hist.length) : [];
    const dot = mark ? '<span class="unreadDot" aria-label="' + t("未読","Unread") + '">● </span>' : "";
    rows[i] = {id,body,mark,html:btn("open",dot+e(body),id)};
    changed = true;
  }
  if (!changed) return prior.html;
  rows ??= matches ? prior.rows.slice(0,hist.length) : [];
  const html = rows.map(r=>r.html).join("");
  historyCache = {scope,en,a,rows,html};
  return html;
}
function replyLanguage(text = "") {
  const s = text.replace(/https?:\/\/\S+/gi, "");
  if (/[ぁ-ヿ]/u.test(s)) return "ja";
  if (/[가-힣]/u.test(s)) return "ko";
  if (/[这们吗么说请个问为语车时你哪谁怎什歡謝嗎]/u.test(s)) return "zh";
  if (/\p{Script=Han}/u.test(s)) return en ? "zh" : "ja";
  if (/[¿¡ñ]|\b(cómo|qué|para|dónde|puedo|gracias)\b/iu.test(s)) return "es";
  if (/[ãõ]|\b(você|como posso|obrigado)\b/iu.test(s)) return "pt";
  if (/[ßäöü]|\b(wie|ich|eine|kann|warum)\b/iu.test(s)) return "de";
  if (/\b(quel|quelle|pourquoi|comment faire|bonjour|merci|vous)\b/iu.test(s))
    return "fr";
  if (
    /\b(hello|thanks|what|where|when|why|how|can|should|please|the|is|do|you|my|i)\b/i.test(
      s,
    )
  )
    return "en";
  return en ? "en" : "ja";
}
const subjects = [
  ["旅行", /旅行|観光|旅先|ホテル|空港|\b(travel|trip|hotel|flight)\b/i],
  ["料理", /料理|レシピ|食材|朝食|夕食|\b(recipe|cooking|dinner)\b/i],
  [
    "技術",
    /プログラ|開発|コード|エラー|\b(python|javascript|programming|coding|sql)\b/i,
  ],
  ["音楽", /音楽|楽器|ギター|ピアノ|\b(music|song|guitar)\b/i],
  ["映画", /映画|監督作品|\b(film|movie)\b/i],
  ["読書", /小説|読書|書籍|\b(books?|novel)\b/i],
  ["仕事", /仕事|転職|面接|\b(job|career)\b/i],
  ["勉強", /勉強|受験|試験|数学|\b(study|exam|math)\b/i],
];
function classify(text) {
  return subjects
    .filter(([, re]) => re.test(text))
    .slice(0, 2)
    .map(([name]) => name)
    .join(",");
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
  draft = $("textarea"),
  dialog = $("dialog");
let previousBalance;
let creditTimer;
function creditNotice(label,delta) {
  const o=$("#creditNotice");
  clearTimeout(creditTimer);
  o.textContent=label+"  +"+emp(delta);
  o.hidden=false;
  creditTimer=setTimeout(()=>{o.hidden=true},2200);
}
// A toast is a preview only. It never acknowledges a read or changes focus.
const threadTray = document.createElement("section");
threadTray.id="threadTray";
threadTray.setAttribute("aria-live","polite");
document.body.append(threadTray);
const cards=new Map();
let trayOwner;
function clearCards(){
  for(const card of cards.values())clearTimeout(card.timer);
  cards.clear();
  threadTray.replaceChildren();
}
// Dismiss on intentional interaction, never steal a tap meant for the card.
function dismissOnWork(event){
  if(cards.size && !threadTray.contains(event.target))clearCards();
}
for(const type of ["pointerdown","input","click","wheel"])
  document.addEventListener(type,dismissOnWork,{capture:true,passive:true});
document.addEventListener("keydown",event=>{
  if(event.key==="Escape")clearCards();
  else if(!["Shift","Control","Alt","Meta","Tab"].includes(event.key))dismissOnWork(event);
},true);
function threadNotice(p,r){
  if(p && p.id===active)return;
  if(!p || !data || (!r && (p.closed || p.expires<=serverSeconds())))return;
  if(trayOwner!==scope){clearCards();trayOwner=scope}
  let card=cards.get(p.id);
  if(!card){
    card=document.createElement("div");
    const open=document.createElement("button"), close=document.createElement("button");
    open.type=close.type="button";
    close.textContent="×";
    close.ariaLabel=t("閉じる","Dismiss");
    card.append(open,close);
    cards.set(p.id,card);
    card.dismiss=()=>{clearTimeout(card.timer);card.remove();cards.delete(p.id)};
    card.schedule=()=>{
      clearTimeout(card.timer);
      if(!card.contains(document.activeElement))card.timer=setTimeout(card.dismiss,7800);
    };
    card.addEventListener("focusin",()=>clearTimeout(card.timer));
    card.addEventListener("focusout",()=>{
      queueMicrotask(()=>{ if(card.isConnected)card.schedule() });
    });
    close.onclick=card.dismiss;
    open.onclick=async()=>{
      if(scope!==trayOwner || busy || sendingQuick || preparing || modeFlight || composingQuick)return;
      const item=data?.prompts.find(x=>x.id===p.id);
      if(!item || (!item.mine && (item.closed || item.expires<=serverSeconds() || data.replies.some(x=>x.mine&&x.p===p.id))))return card.dismiss();
      card.dismiss();
      if(item.mine){
        // Park, don't discard. A reply notification opens its thread in one tap.
        const owner=scope;
        if(mode==="answer"){
          if(active && (draft.value || bundles.has(active)))shortDrafts.set(active,{body:draft.value,key:null});
          if(sideRoot)backToQuestion(true);
          else await changeMode("ask");
        }
        if(!data || scope!==owner || mode!=="ask" || !promptBy(p.id))return;
        if(!active)parkQuestion();
        reset(true);
        active=p.id;
        render();
        const rows=$("#feed .answerStream");
        rows?.lastElementChild?.scrollIntoView({block:"nearest"});
      }else{
        if(mode==="answer" && active && active!==p.id && draft.value && !bundles.has(composeKey()))
          shortDrafts.set(active,{body:draft.value,key:null});
        if(mode==="answer" && active!==p.id){
          if(bundles.has(composeKey()))return notice(t("添付を送信してから切り替えてください","Send your attachment before switching"));
          draft.value="";
        }
        if(mode==="ask"&&!active)return;
        await action("open",p.id);
      }
    };
  }
  const title=document.createElement("strong"),preview=document.createElement("span");
  title.textContent=r?t("新しい回答 · ","New reply · ")+p.body:t("届いた質問","New question");
  preview.textContent=(r?r.body:p.body)||t("添付","Attachment");
  if(preference("replyPreview")==="off"){
    title.textContent=r?t("新しい回答","New reply"):t("届いた質問","New question");
    preview.textContent=t("見る →","View →");
  }
  card.dataset.kind=r?"reply":"question";
  card.firstChild.replaceChildren(title,preview);
  if(threadTray.firstElementChild!==card){
    const focused = card.contains(document.activeElement) ? document.activeElement : null;
    threadTray.prepend(card);
    focused?.focus({preventScroll:true});
  }
  if(!threadTray.contains(document.activeElement))threadTray.scrollTop=0;
  card.schedule();
}

// A per-question confirmation must not follow the user to the next screen.
let noticeQuestion = "";
function notice(s, forQuestion = "") {
  noticeQuestion = forQuestion;
  if(/failed to fetch|networkerror|load failed|network request failed|timeout|aborted|unexpected token/i.test(String(s)))
    s=t("通信できませんでした。接続を確認して、もう一度お試しください。","Connection lost. Check your network and try again.");
  let o = $("output");
  (dialog.open ? $("#sheet") : document.body).append(o);
  o.hidden = false;
  o.textContent = s;
  clearTimeout(timer);
  timer = setTimeout(() => (o.hidden = true), 4200);
}
const errors = () => ({
  NOT_FOUND: t(
    "この質問は終了したか、利用できません。",
    "Question closed or unavailable.",
  ),
  TRANSFER_LOCKED: t(
    "従来の懸賞は登録24時間後、または初報酬後に可能です",
    "Legacy bounties unlock after 24 hours or your first award",
  ),
  REFRESH_CONTEXT: t(
    "以前の質問を表示できません。再読み込みしてください。",
    "Reload to view the earlier question.",
  ),
  INSUFFICIENT_EMP: t("EMPが不足しています", "Insufficient EMP"),
  CONFLICT: t(
    "同じ質問への回答と同じ回答へのチップは1回までです。",
    "One answer per question and one tip per answer.",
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
  EXPIRED: t("確認の有効期限が切れました。やり直してください。","Verification expired. Try again."),
  INVALID_INPUT: t("入力内容を確認してください。","Check your input."),
  EMP_MUTATIONS_PAUSED: t("EMPの取引は一時停止中です。","EMP transactions are temporarily paused."),
  RATE_LIMIT: t("操作が集中しています。少し待ってからお試しください。","Too many requests. Try again shortly."),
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
            if(Array.isArray(x)){
              const [at,set,unset]=x;
              if(!Number.isInteger(at)||!rows[at]||!Array.isArray(unset))throw Error("Missing queue base");
              const row={...rows[at],...set};
              for(const key of unset)delete row[key];
              return row;
            }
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
// Only a confirmed offline -> online transition can bypass the ordinary
// disconnect cooldown. Never bypass a server pause or repeated failed opens.
let networkEpoch = 0, connectionFailures=0;
$("#retrySync").onclick=()=>{
  if(!navigator.onLine)return notice(t("オフラインです","You are offline"));
  if(Date.now()<retryReadAt)return notice(t("少し待ってからお試しください","Please wait before retrying"));
  void resumeConnection();
};
let recovering = false, lostNetwork = false, nextFastOpen = 0,
  serverPause = 0, failedOpens = 0, normalCadenceAt = 0, catchupAt = 0;
function deferLive(reason) {
  if (reason === "renew") { retryLive = 0; return; }
  const now = Date.now();
  failedOpens = Math.min(failedOpens + 1, 4);
  retryLive = now + Math.min(300000, 60000 * 2 ** (failedOpens - 1)) +
    Math.floor(Math.random() * 3000);
  if (reason === "pause" || reason === "invalid") serverPause = Math.max(serverPause,retryLive);
  else if(navigator.onLine)retryLive=now+Math.min(30000,2500*2**(failedOpens-1))+Math.random()*500;
}
async function resumeConnection() {
  if (recovering || document.hidden || !navigator.onLine || (!data && !offline)) return;
  recovering = true;
  try {
    if (lostNetwork && data && !data.pressure && window.WebSocket &&
        Date.now() >= Math.max(nextFastOpen, serverPause) && failedOpens < 2) {
      nextFastOpen = Date.now() + 60000;
      normalCadenceAt = nextFastOpen;
      // Re-elect immediately after offline released the tab lease.
      group?.elect();
      // Spread simultaneous network restoration across clients.
      await new Promise(resolve => setTimeout(resolve, Math.random() * 120));
      if (!navigator.onLine || document.hidden || !data) return;
      if (!data.pressure && Date.now() >= serverPause) {
        retryLive = 0;
        liveRead(null);
        const s = streamSocket;
        // One sync, using HTTPS only if the upgrade fails or takes too long.
        if (s?.readyState === 0) await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timer);
            s.removeEventListener("open", finish);
            s.removeEventListener("close", finish);
            resolve();
          };
          const timer = setTimeout(finish, 180);
          s.addEventListener("open", finish);
          s.addEventListener("close", finish);
        });
      }
    }
    if (!navigator.onLine || document.hidden) return;
    lostNetwork = false;
    if (!busy && !syncing && (data || offline)) {
      await sync(true);
      if (!offline && Date.now() < normalCadenceAt) catchupAt = Date.now();
    }
  } finally {
    recovering = false;
    networkEpoch++;
  }
}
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
  if(group && (!group.leader || group.read()?.id!==group.id))return null;
  if (
    (!data && !postLogin) ||
    document.hidden ||
    data?.pressure >= 3 ||
    !navigator.onLine ||
    Date.now() < Math.max(retryLive,serverPause) ||
    !window.WebSocket
  )
    return null;
  if (!streamSocket) {
    try {
      const s = (streamSocket = new WebSocket(
        "wss://" + location.host + "/api/live?q=1",
      ));
      const openedAt = Date.now();
      s.addEventListener("open",()=>{
        // Wake only the existing timer chain after a slow reconnect.
        if(s===streamSocket && Date.now()-openedAt>1200 &&
           Date.now()<normalCadenceAt && Date.now()>=retryReadAt &&
           navigator.onLine && !document.hidden && !data?.pressure && active &&
           !busy && !syncing && !recovering) networkEpoch++;
      },{once:true});
      s.onclose = (event) => {
        recordLimit(["renew","pause","invalid","retry"].includes(event.reason) ? "ws-"+event.reason : "ws-close",event.code);
        if (s === streamSocket) {
          deferLive(event.reason);
          stopLive();
        }
      };
      s.onmessage = (e) => {
        if (s !== streamSocket) return;
        try {
          const [key, status, body] = JSON.parse(e.data);
          if(key==="unsubscribed"){
            s.queueNotice=0;
            s.idleLease=0;
            networkEpoch++;
            return;
          }
          if(key==="local"){s.localHint=true;return;}
          if(key==="inbox"){s.inbox=true;return;}
          if(key==="watch"){s.presence=status===1;s.push=true; s.checked=Date.now();return;}
          if(key==="h"){
            if(s.lastTicket!==status || s.lastNumber!==body)s.send(JSON.stringify(["gap",status,body]));
            return;
          }
          if(key==="answer"){
            s.lastTicket=status.ticket;
            s.lastNumber=status.n;
            delete status.ticket;
            delete status.n;
          }
          if(key==="answer" && !syncing && !busy && !recovering && !document.hidden){
            const r=status;
            const p=data?.prompts.find(x=>x.id===r.p && x.mine && !x.closed);
            if(p && data.replies.length<300){
              if(data.replies.some(x=>x.id===r.id))return;
              threadNotice(p,r);
              markArrival(r);
              arrivals.set(r.id,performance.now());
              const replies=[r,...data.replies];
              data={...data,replies,prompts:data.prompts.map(x=>
                x===p?{...x,covered:1,writing:false,delivered:1}:x)};
              const saved=archive.find(x=>x.id===r.p);
              if(saved){saved.replies=replies.filter(x=>x.p===r.p);void cache(true).catch(()=>{});}
              render();
              return;
            }
          }
          if(key==="dirty"||key==="answer"){
            if(key==="dirty" && status===1){
              s.queueNotice=Date.now();
              s.idleLease ||= 24000+Math.floor(Math.random()*6000);
            }
            if(s.dirty)return;
            s.dirty=true;
            const flush=()=>{
              if(s!==streamSocket)return;
              if(document.hidden || !navigator.onLine){s.dirty=false;return;}
              if(busy || syncing || recovering){setTimeout(flush,50);return;}
              s.dirty=false;
              void sync(true);
            };
            // An idle responder or an asker awaiting their first reply should
            // not pay a batching delay on both legs of the exchange.
            const waitingFirst=mode==="ask" && active && !data?.replies.some(r=>r.p===active && !r.mine);
            if(!busy && !syncing && !recovering && (waitingFirst || (mode==="answer" && !shortId)))flush();
            else setTimeout(flush,25);
            return;
          }
          const done = pendingReads.get(key);
          if (!done) return;
          if(status===200 && done.sync)s.checked=Date.now();
          if (status === 200) failedOpens = 0;
          if(done.sync && body?.full?.replies){
            for(const r of body.full.replies)if(r.reuse){
              const old=data?.replies.find(x=>x.id===r.id && x.p===r.p);
              if(!old){stopLive();return}
              r.body=old.body;delete r.reuse;
            }
          }
          const v =
            status === 200 && done.sync && !body?.unchanged ? decodeSnapshot(body, data) : body;
          done({ status, viaSocket:true, ok: status === 200, json: async () => v });
        } catch {
          stopLive();
        }
      };
    } catch {
      deferLive();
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
      recordLimit("ws-reply-timeout",6500);
      deferLive();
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
              ? [key, packRead(path, streamSocket), wireVersion,...(!wireVersion && data?.replies.length?[null,null,data.replies.map(r=>r.id),revision]:[])]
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
  if (document.hidden) hiddenTimer = setTimeout(() => { recordLimit("app-hidden-close"); stopLive(); }, 15000);
});
async function fallback(path,init){
  const s=streamSocket;
  if(!path.startsWith("sync/") || mode!=="ask" || !active || data?.pressure ||
    s?.readyState!==0 || Date.now()>=normalCadenceAt || document.hidden ||
    path.includes("typing=") || path.includes("work="))return observedRequest(path,init);
  const ticket=s.recovery?.active===active && !recovering ? s.recovery.ticket : null;
  const question=active;
  init.headers["X-NE3XS-Recovery"]=ticket||"start";
  const cancel=new AbortController();
  const opened=()=>cancel.abort();
  if(ticket){
    init.signal=cancel.signal;
    s.addEventListener("open",opened,{once:true});
  }
  try{
    const r=await observedRequest(path,init);
    const next=r.ok && r.headers.get("X-NE3XS-Recovery");
    s.recovery=next?{active:question,ticket:next}:null;
    return r;
  }catch(e){
    if(!cancel.signal.aborted)throw e;
    const response=s===streamSocket && await liveRead(path);
    if(response)return response;
    return observedRequest(path,{headers:{"X-NE3XS-Client":"1","X-NE3XS-UI":"simple","X-NE3XS-Revision":revision||"-"}});
  }finally{s.removeEventListener("open",opened)}
}
let httpRows;
async function api(path, payload, requestKey) {
  let headers = { "X-NE3XS-Client": "1" },
    init = { headers };
  if (payload) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = requestKey || crypto.randomUUID();
    init.method = "POST";
    init.body = JSON.stringify(payload);
    if (["prompt", "reply", "mode"].includes(path) && AbortSignal.timeout)
      init.signal = AbortSignal.timeout(20000);
  }
  if (["finish", "logout"].includes(path)) {
    stopLive();
    httpRows=undefined;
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
  const base=revision && httpRows?.revision===revision && path.startsWith("sync/") ? httpRows : null;
  if(base)headers["X-NE3XS-Patch"]="1";
  let res =
      (payload &&
        ["prompt", "reply", "mode", "skip", "rate", "close"].includes(path) &&
        init.body.length < 85000 &&
        (await liveRead(path, init.body, headers["Idempotency-Key"]))) ||
      (!payload &&
        /^sync\/events\?/.test(path) &&
        (await liveRead(path))) ||
      (await fallback(path, init)),
    v = await res.json();
  if(res.ok && !res.viaSocket && path.startsWith("sync/") && !v.unchanged){
    if(v.patch){
      for(const kind of ["prompts","replies"]){
        v[kind]=v[kind].map(row=>{
          if(typeof row!=="number")return row;
          if(!base?.[kind][row]){httpRows=undefined;revision="";throw Error("Missing HTTP base")}
          return base[kind][row];
        });
      }
      delete v.patch;
    }
    httpRows=v.revision && {revision:v.revision,prompts:v.prompts,replies:v.replies};
  }
  if (!res.ok) {
    if (res.viaSocket || res.headers?.get("X-Ne3xs-Origin")==="worker") {
      const code = v.error;
      recordLimit(["read","write","storage"].includes(v.limitReason) ? "app-limit-"+v.limitReason :
        code === "CONTEXT_REDUCED" ? "app-limit-storage" :
        code === "QUEUE_SATURATED" ? "app-saturated" :
        code === "BUDGET_PAUSE" ? "app-budget" :
        v.source === "storage" ? "storage-error" :
        v.source === "d1" ? "d1-error" : "worker-error",res.status);
    }
    if(v.limitReason==="read" && v.retryMs>0 && v.retryMs<=60000){
      retryReadAt=Date.now()+v.retryMs+Math.floor(Math.random()*250);
      group?.channel.postMessage({type:"limit",until:retryReadAt});
      recordLimit("read-backoff",v.retryMs);
    }
    const messages = errors();
    const message = Object.hasOwn(messages,v.error) ? messages[v.error] :
      res.status === 429 ? messages.RATE_LIMIT : messages.UNAVAILABLE;
    const err = new Error(message);
    err.code = v.error;
    if (v.error === "PRICE_CHANGED") setTimeout(() => sync(true), 0);
    throw err;
  }
  if (path === "finish") postLogin = true;
  if(payload && ["prompt","reply","release","tip","close"].includes(path)) queueReplicaAudit();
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
// One same-document entry per open dialog, including nested policy screens.
const sheetKey="ne3xsSheet";
if(history.state?.[sheetKey])history.replaceState(null,"");
window.addEventListener("popstate",()=>{
  if(dialog.open && !history.state?.[sheetKey])dialog.close();
});
dialog.addEventListener("close",()=>{
  if(!dialog.open && history.state?.[sheetKey])history.back();
});
function sheet(title, body, submit, fn, presentation = null) {
  if(!history.state?.[sheetKey])history.pushState({...history.state,[sheetKey]:true},"");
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
let policyOrigin = null;
function leavePolicy() {
  if ($("#fields .legal") && ["#terms","#privacy"].includes(location.hash))
    history.replaceState(history.state, "", location.pathname + location.search);
  if (!$("#fields .legal") || !policyOrigin) return false;
  const {kind, checked, source, top} = policyOrigin;
  policyOrigin = null;
  if (kind === "signin") {
    signin(intent);
    $("#age").checked = checked; $("#apply").disabled=!checked;
  } else if (kind === "guide") guide();
  else settings();
  dialog.scrollTop = 0;
  $("#fields").scrollTop = top;
  $('#fields [data-a="' + source + '"]')?.focus({preventScroll:true});
  return true;
}
dialog.addEventListener("cancel", ev => { if (leavePolicy()) ev.preventDefault(); });
$("#x").onclick = () => {
  if (leavePolicy()) return;
  if (surface) dismissPanel();
  else dialog.close();
};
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
    $("#apply").disabled = !!$("#age") && !$("#age").checked;
  }
};
let usedKey = "", accountKeys = [], keyBusy = false;
async function forgetKeys(ids) {
  if (!window.PublicKeyCredential?.signalUnknownCredential) return;
  const rpId = location.hostname;
  await Promise.allSettled([...new Set(ids)].map(async credentialId =>
    PublicKeyCredential.signalUnknownCredential({rpId, credentialId})));
}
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
  if (kind === "erase" && data?.keys.length)
    a.options.allowCredentials = data.keys.map(id => ({type:"public-key",id}));
  let credential;
  try {
    credential = ["login", "erase"].includes(kind)
      ? await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(a.options),
        })
      : await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(a.options),
        });
  } catch (error) {
    if (error.name === "InvalidStateError")
      throw Error(t("この端末には登録済みのパスキーがあります。別の保存先を選ぶかログインしてください。","A passkey already exists here. Choose another provider or sign in."));
    if (["AbortError","NotAllowedError"].includes(error.name))
      throw Error(t("パスキーの確認が完了しませんでした。もう一度お試しください。","Passkey verification did not finish. Try again."));
    throw Error(t("パスキーを利用できません。端末の設定をご確認ください。","Passkey unavailable. Check your device settings."));
  }
  const accountScope = scope;
  const finished = await api("finish", {
    credential: credential.toJSON(),
    ...(kind === "signup" ? { lang: cfg.lang } : {}),
    challenge: a.challenge,
  });
  if (kind === "erase" && finished.deleted) {
    forgetText();
    const signals = forgetKeys(finished.revoked || [credential.id]);
    syncGeneration++;
    data = null;
    group?.channel.postMessage({type:"invalidate"});
    leaveGroup();retryReadAt=0;
    scope = "";
    archive = [];
    stopLive();
    try {
      for (const key of ["read:", "portrait:", "whileWaiting:", "rewardHint:"])
        localStorage.removeItem(key + accountScope);
      const tx = (await archiveDB()).transaction("archive", "readwrite");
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
    await Promise.race([signals, new Promise(resolve=>setTimeout(resolve,1200))]);
    history.replaceState(null, "", "/#deleted");
    location.reload();
    return;
  }
  usedKey = credential.id;
  await sync(true, finished.starter);

  if (kind !== "add" && draft.value.trim() && mode === "ask")
    dialog.addEventListener("close", () => draft.focus(), { once: true });
}
// Remember the exact action, never infer consent to post from a non-empty draft.
let intent = null;
dialog.addEventListener("close", () => {
  if (!dialog.open) { intent = null; policyOrigin = null; trackReader(); }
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
  if (pending.mode === "answer") {
    // Text typed before signing in is still a question, never an answer.
    parkQuestion();
    dialog.close();
    await changeMode("answer");
    return false;
  }
  if (mode !== pending.mode) {
    await api("mode", {
      mode: pending.mode,
      lang: data.lang.split(","),
      tags: "",
    });
    await sync(true);
  }
  if (!dialog.open || !data || mode !== pending.mode) return;
  dialog.close();
  if (
    pending.mode === "ask" &&
    pending.body === draft.value &&
    (pending.body.trim() || (pending.bundle && pending.bundle===bundles.get("question")))
  ) {
    $("#composer").requestSubmit();
  }
  return false;
}
function signin(next = null) {
  intent = next;
  sheet(
    next?.mode==="ask" ? t("質問を送信", "Send your question") : t("NE3XSに参加", "Join NE3XS"),
    '<p class="credentialIntro">' +
      t(
        "パスキーの登録は無料です。<wbr>相手に名前は表示されません。",
        "Create a free passkey to post. Others won’t see your name.",
      ) +
      '</p><p class="credentialCaution">' + icon("key") + "<span>" +
      t(
        "すべてのパスキーを失うと、<wbr>アカウントを復旧できません。",
        "If you lose all your passkeys, you can’t recover your account.",
      ) +
      "</span></p>" +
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
        : t("パスキーを作成して送信", "Create passkey and send")
      : t("パスキーを作成", "Create a passkey"),
    () => completeAuth("signup"),
  );
  $("#apply").disabled=true;
  $("#age").onchange=()=>{$("#apply").disabled=!$("#age").checked || submitting};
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
      "質問と回答","Questions and replies",
      "質問は回答できる人に自動で配信されます。相手の名前は表示されません。ゲームのお題も含め、同じ質問に回答できるのは1人1回です。投稿の権利は投稿者に残り、運営に配信・表示・安全対応に必要な利用を許諾します。回答の有無・速さ・正確さは保証しません。",
      "Questions are matched automatically without showing names. Each person may answer once per question, including game prompts. You retain your rights and allow delivery, display and safety processing. Replies, speed and accuracy are not guaranteed.",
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
      "EMPはサービス内の無償ポイントで、購入・換金・外部売買はできません。初期残高は0 EMPです。通常質問は1件3 EMP。残高が3 EMP未満なら初回を含め24時間に1回無料です。ブースト・期間延長は無料枠の対象外です。ブーストは混雑時の優先配信です。順番が繰り上がったときだけ1 EMPかかります。優先配信を受けた人には、回答の送信確定時に表示額を還元します。回答数は無制限です。読んだ順に3人まで各1 EMPを付与。料金表示から上限を設定すると、4人目以降は追加予算から各1 EMPを支払います。未使用分は終了時または期限後の精算で返還します。質問者は届いた回答ごとに1回、1 EMPを回答者に贈れます。退会で残高と利用権を失い、復元できません。",
      "EMP is a free in-service point. No purchase, cash redemption or external sale. You start with 0 EMP. Standard questions cost 3 EMP. Below 3 EMP, one is free per rolling 24 hours, including the first. Excludes boosts and extensions. Boost costs 1 EMP only when your question moves ahead in a busy queue. The priority recipient earns the displayed bonus when their reply is saved. Replies are unlimited. The first three distinct respondents read earn 1 EMP each. Tap the price to fund more at 1 EMP each. Unused funds return on close or cleanup after expiry. You can tip 1 EMP once per answer to your question. Closing your account permanently ends access to the balance.",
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
      "NE3XS運営は認証、配信、EMP計算、不正防止、利用状況の集計に情報を使用します。広告販売やAIによる投稿の監視は行いません。",
      "NE3XS uses data for authentication, routing, EMP, abuse prevention and usage statistics. No ad sales or AI monitoring of posts.",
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
      "質問とゲームのお題は配信先に表示します。回答を読めるのは質問者とその回答を書いた人です。旧版で共有した引用は、引用先の相手にも表示されます。新しい質問に過去の回答は自動で付きません。本文は受付期限の24時間後から順次消去します。旧版で引用された部分は、最後の参照先の期限から24時間後まで保持します。",
      "Matched recipients see questions and game prompts. Each answer is shown to its author and the asker. Recipients of older quotes can also see the quoted text. New questions do not automatically include past answers. Text cleanup begins 24 hours after expiry. Legacy quotes are kept until 24 hours after the last referencing question expires.",
    ],
    [
      "配信と集計","Matching and statistics",
      "端末で推定した言語や分野、質問の長さ、回答履歴、過去の評価、スキップなどを配信に使います。利用状況や回答にかかった時間は本文を含めずに日別に集計し、過去分は月別にまとめます。",
      "Matching uses device-estimated language and topic, question length, answer history, past ratings and skips. Daily usage and response time statistics exclude post text. Older data is summarized monthly.",
    ],
    [
      "この端末の履歴とEMPの控え","Device history and EMP copies",
      "自分の質問と届いた回答を、このブラウザに最大150問分保存します。任意のEMP相互保管に参加すると、自分の暗号化した取引履歴を最大3人に預け、この端末に他の参加者の暗号化履歴を最大6件保管します。停止後も他の端末には次の同期まで控えが残ります。",
      "This browser stores up to 150 of your questions and their answers. Optional EMP mutual storage shares your encrypted transaction history with up to three participants and stores up to six encrypted histories from others on this device. Copies on other devices remain until their next sync after you opt out.",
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
      "投稿添付はサーバーで暗号化して一時保存します。閲覧できるのは送信者と配信先（回答の場合は質問者）で、最長24時間です。期限後は順次削除します。受信者が保存した控えは残ります。外部事業者による国外での処理があり得ます。",
      "Post attachments are encrypted by the server, stored temporarily and available to the sender and matched responders (questions) or asker (replies) for up to 24 hours. Cleanup follows expiry. Recipients can retain copies. Providers may process data abroad.",
    ],
    [
      "削除・開示等",
      "Deletion and access",
      "アカウントから退会すると登録鍵・セッション・自分の投稿本文を削除し利用を停止します。照合用の無効ID、取引・監査記録は整合性維持のため運用中保持します。通報等は上記の期間保持します。相手の控え、引用、別端末の履歴や保存済みファイルは残ります。対応環境ではパスキー管理機能に削除を通知します。端末に残った場合は手動で削除してください。",
      "Closure removes registered keys, sessions and your post text. Disabled identifiers, transaction and audit records remain during operation for integrity. Report retention still applies. Quotes, others’ copies, other devices, and downloads remain. We notify supported passkey providers of revoked credentials. Remove any remaining device copies manually.",
    ],
  ],
};
function policy(name) {
  if (!dialog.open || !$("#fields .legal")) {
    const kind = $("#age") ? "signin" : $("#fields .preferences") ? "settings"
      : $("#fields .guideText") ? "guide" : null;
    policyOrigin = dialog.open && kind
      ? {kind, checked:!!$("#age")?.checked, source:name, top:$("#fields").scrollTop}
      : null;
  }
  sheet(
    name === "terms"
      ? t("利用規約", "Terms")
      : t("プライバシーポリシー", "Privacy policy"),
    '<div class="legal"><small>NE3XS · 2026-12-23</small>' +
      policyText[name]
        .map(([j, h, x, y]) => "<h3>" + t(j, h) + "</h3><p>" + t(x, y) + "</p>")
        .join("") +
      "</div>" +
      terms() +
      (!data && !policyOrigin ? btn("join", t("登録・ログインへ", "Sign up or sign in")) : ""),
  );
  dialog.scrollTop = 0;
}
function deepLink() {
  const a = location.hash.slice(1);
  if (a === "privacy" || a === "terms") policy(a);
}
window.addEventListener("hashchange", deepLink);
let dbp;
function archiveDB() {
  return dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open("ne3xs_local_v1", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("archive");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }).catch(error => { dbp=undefined; throw error; });
}
async function cache(save, generation = syncGeneration) {
  if (!scope) return;
  const accountScope = scope,
    saved = archive;
  let db = await archiveDB(),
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
      {
        archive = cleanArchive(result);
        if(JSON.stringify(result)!==JSON.stringify(archive))await cache(true);
      }
  }
}
let lastWork = -Infinity,
  touched = -Infinity,
  sentPulse = -Infinity,
  editing = "";
// A round is an ordinary question. Never trust message text to authorize spending.
const wordDecks=[
 ["月","鏡","郵便局","砂漠","水族館","雲","灯台","駅"],
 ["猫","ロボット","幽霊","探偵","宇宙人","魔女","ペンギン","王様"],
 ["鍵","手紙","プリン","長靴","傘","時計","切符","花束"],
 ["moon","mirror","airport","desert","aquarium","cloud","lighthouse","station"],
 ["cat","robot","ghost","detective","alien","witch","penguin","king"],
 ["key","letter","pudding","boots","umbrella","clock","ticket","flowers"]
];
function wordPrompt(words,english){
  return (english?"Three in one":"三語でひとこと")+" ✦ "+words.join(" / ")+"\n"+
    (english?"Use all three words in one short story.":"この3語をすべて使って、短い物語を作ってください。");
}
function readWords(body){
  if(!body || body.length>180 || !body.includes(" ✦ "))return null;
  const english=body.startsWith("Three in one");
  const words=body.split("\n")[0].split(" ✦ ")[1]?.split(" / ");
  if(words?.length!==3 || !words.every((w,i)=>wordDecks[i+(english?3:0)].includes(w)))return null;
  return body===wordPrompt(words,english)?words:null;
}
function wordHits(words,text){
  const parts=text.normalize("NFKC").toLowerCase().split(/[^a-z]+/);
  return words.filter(w=>/^[a-z]/.test(w)?parts.includes(w):text.normalize("NFKC").includes(w));
}
function tiles(words,hits=[]){
  return '<div class="wordTiles">'+words.map(w=>'<span class="'+(hits.includes(w)?"hit":"")+'">'+(hits.includes(w)?"✓ ":"")+e(w)+'</span>').join("")+'</div>';
}
function gameList(){
  return [
    {title:t("三語でひとこと","Three in one"),hint:t("3つの言葉を使って物語を作る","Tell a story with three words"),mark:"✦"},
    {title:t("究極の二択","Pick a side"),hint:t("どちらかを選んで理由を一言","Choose one and say why"),mark:"⇄",
     items:en?[["Fly","Breathe underwater"],["Visit the past","See the future"],["Talk to animals","Speak every language"]]:
       [["空を飛べる","海の中で暮らせる"],["過去に戻れる","未来を見られる"],["動物と話せる","世界中の言葉を話せる"]],
     rule:t("どちらを選ぶ？ 理由も一言添えてください。","Which would you pick? Tell us why.")},
    {title:t("続きの一行","One more line"),hint:t("物語の続きを一行だけ書く","Continue the story in one line"),mark:"✎",
     items:en?[["A letter arrived from my future self."],["The last train stopped on the moon."],["My shadow took the day off."]]:
       [["明日の自分から、手紙が届いた。"],["終電で眠って、目を覚ますと月だった。"],["今朝、影が仕事を休むと言い出した。"]],
     rule:t("この物語の続きを一行で書いてください。","What happens next? Add just one line.")}
  ];
}
function roundText(game,items){
  return game.title+" ✦ "+items.join(" / ")+"\n"+game.rule;
}
function matchRound(body){
  if(!body?.includes(" ✦ ")||body.length>180)return;
  for(const game of gameList().slice(1)){
    const items=game.items.find(v=>roundText(game,v)===body);
    if(items)return {game,items};
  }
}
function openGames(){
  const games=gameList();
  sheet(t("遊ぶ","Play"),'<div class="gameList">'+games.map((g,i)=>
    '<button type="button" data-game="'+i+'"><span>'+g.mark+'</span><div><b>'+e(g.title)+'</b><small>'+e(g.hint)+'</small></div>›</button>'
  ).join("")+'</div><p>'+t("お題を送ると、ほかの人が回答で参加します。通常の質問と同じ配信条件です。","Send a prompt to play through replies. Standard question costs apply.")+'</p>');
  $("#sheetTitle").tabIndex=-1; $("#sheetTitle").focus({preventScroll:true});
  for(const button of all("[data-game]"))button.onclick=()=>{
    const g=games[Number(button.dataset.game)];
    if(!g.items)return threeWords();
    let current;
    sheet(g.title,'<div class="roundCard"><div id="roundTiles"></div><p>'+e(g.rule)+'</p><button type="button" id="redeal">↻ '+t("引き直す","Shuffle")+'</button></div>',t("お題をセット","Use prompt"),()=>{
      if(busy||mode!=="ask"||draft.value.trim())return;
      draft.value=roundText(g,current);
      draft.dispatchEvent(new Event("input"));
      requestAnimationFrame(()=>draft.focus());
    });
    const deal=()=>{
      const pool=g.items.filter(v=>v!==current);
      current=pool[Math.floor(Math.random()*pool.length)];
      $("#roundTiles").innerHTML=tiles(current);
    };
    $("#redeal").onclick=deal;
    deal();
  };
}
function roundCard(body){
  const round=matchRound(body);
  if(round)return '<div class="roundCard"><b>✦ '+e(round.game.title)+'</b>'+tiles(round.items)+e(round.game.rule)+'</div>';
  const words=readWords(body);
  return words?'<div class="roundCard"><b>✦ '+e(body.split(" ✦ ")[0])+'</b>'+tiles(words)+e(body.split("\n")[1])+'</div>':e(body);
}
function wordScore(body,text){
  const words=readWords(body);
  if(!words)return "";
  const hits=wordHits(words,text);
  return '<small class="wordScore">'+(hits.length===3?"✦ ":"")+hits.length+" / 3 "+t("語","words")+"</small>";
}
function trackWords(input,body){
  const words=readWords(body);
  let bar=input.parentElement.querySelector(".wordTrack");
  if(!words){bar?.remove();return}
  if(!bar){
    bar=document.createElement("div");
    bar.className="wordTrack";
    bar.setAttribute("aria-live","polite");
    input.before(bar);
  }
  const hits=wordHits(words,input.value);
  bar.innerHTML=tiles(words,hits)+"<b>"+hits.length+"/3</b>";
}

$("#games").onclick=()=>{
  if(busy||mode!=="ask"||draft.value.trim())return;
  openGames();
};
function threeWords(){
  if(busy||draft.value.trim()||mode!=="ask")return;
  const english=en;
  let words;
  const deal=()=>{
    const prior=words;
    words=wordDecks.slice(english?3:0,english?6:3).map((deck,i)=>{
      const choices=deck.filter(w=>w!==prior?.[i]);
      return choices[Math.floor(Math.random()*choices.length)];
    });
    $("#roundTiles").innerHTML=tiles(words);
  };
  sheet(t("三語でひとこと","Three in one"),
    '<div class="roundCard"><b>'+t("お題のカード","Your cards")+'</b><div id="roundTiles"></div><button id="redeal" type="button">↻ '+t("引き直す","Shuffle")+'</button></div><p>'+
    t("3つの言葉で短い物語を募集します。全部使えたらクリア。好きな作品にはチップを贈れます。","Invite tiny stories using all three words. Tip your favorites.")+
    '</p><p>'+t("お題は下書きに入ります。通常の質問と同じ配信条件で、ゲーム専用の参加費はありません。","This creates a draft. Standard question costs apply. There is no game entry fee.")+'</p>',
    t("お題をセット","Use these words"),()=>{
      if(draft.value.trim()||busy||mode!=="ask")return;
      draft.value=wordPrompt(words,english);
      draft.dispatchEvent(new Event("input"));
      requestAnimationFrame(()=>draft.focus());
    });
  deal();
  $("#redeal").onclick=deal;
};
function fitAsk(){
  if(CSS.supports("field-sizing","content"))return;
  draft.style.height="";
  if(mode==="ask" && draft.offsetWidth){draft.style.height="auto";draft.style.height=draft.scrollHeight+"px"}
}
window.addEventListener("resize",fitAsk);
draft.addEventListener("input", () => {
  memo(composeKey(),draft.value);
  fitAsk();
  editing = mode === "answer" && draft.value.trim() ? active : "";
  touched = performance.now();
  lastEditedPrompt = active;
  leaseLabel();
  updateSend();
});
function writingHint() {
  const now = performance.now();
  if (
    shortId &&
    shortText.value.trim() &&
    now - quickAt < 4000 &&
    now - sentPulse >= 3000
  ) {
    sentPulse = now;
    return "&typing=" + shortId;
  }
  if (
    !active ||
    editing !== active ||
    !draft.value.trim() ||
    now - touched > 6000 || touched <= sentPulse || document.hidden ||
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
let leaseTimer, lastEditedPrompt = "";
function leaseLabel() {
  clearTimeout(leaseTimer);
  const hint = $("#lease");
  const p = mode === "answer" && active && data?.prompts.find(x => x.id === active);
  const live = !document.hidden && p?.opinion === 2 && !p.closed && p.extraUntil &&
    !data.replies.some(r => r.mine && r.p === active);
  const left = live ? (Math.min(p.expires, p.extraUntil) - serverSeconds()) * 1000 : 0;
  const idle = lastEditedPrompt === active ? performance.now() - touched : Infinity;
  const delay = Math.max(left - 10000, 6000 - idle);
  const show = left > 0 && delay <= 0;
  hint.hidden = !show;
  const message = show ? t("まもなく次の人に移ります。入力を続けると延長できます。",
    "Your turn is ending soon. Keep typing to extend it.") : "";
  if (hint.textContent !== message) hint.textContent = message;
  if (left > 0) leaseTimer = setTimeout(leaseLabel, Math.ceil(show ? left : Math.min(delay, left)));
}
document.addEventListener("visibilitychange", leaseLabel);
const serverSeconds = () => (Date.now() + clockOffset) / 1000;
let modeFlight = null, parkedAsk = null;
let syncGeneration = 0,
  syncing = false;
// One short election lock per origin/account. Snapshots only cross tabs in the same authenticated session.
let group, retryReadAt=0;
function leaveGroup(){
  const g=group;
  if(!g)return;
  group=null;
  clearInterval(g.timer);
  g.channel.close();
  stopLive();
  try { if(g.read()?.id===g.id)localStorage.removeItem(g.key); } catch {}
}
function joinGroup(account){
  if(group?.account===account && group?.session===data?.tabScope)return;
  leaveGroup();
  if(!account || !data?.tabScope || !navigator.locks || !window.BroadcastChannel)return;
  const key="ne3xs-live:"+account;
  try {localStorage.getItem(key)} catch{return}
  const g=group={key,account,id:crypto.randomUUID(),leader:false,
    session:data.tabScope,channel:new BroadcastChannel(key+":"+data.tabScope),read:()=>{try{return JSON.parse(localStorage.getItem(key))}catch{return null}}};
  g.channel.onmessage=({data:m})=>{
    if(group!==g || scope!==account)return;
    if(m.type==="heartbeat"){g.peer=m;return}
    if(m.type==="invalidate"){
      retryReadAt=0;
      leaveGroup();
      void sync(true);
    }else if(m.type==="limit"){
      if(Number.isFinite(m.until))retryReadAt=Math.max(retryReadAt,Math.min(m.until,Date.now()+61000));
    }else if(m.type==="changed" && !g.leader && !document.hidden){
      if(g.read()?.id!==m.id || m.snapshot?.local!==scope || m.snapshot.tabScope!==g.session)return;
      g.dirty=true;
      if(!syncing&&!busy && m.at>=(g.at||0))void sync(false,m.snapshot);
    }
  };
  g.elect=()=>{
    if(g.pending || group!==g)return;
    g.pending=true;
    navigator.locks.request(key,()=>{
      if(group!==g)return;
      const lease=g.read(),now=Date.now();
      const eligible=!document.hidden && navigator.onLine && !g.suspended;
      const elected=eligible && (!lease || lease.id===g.id || !(lease.until>now && lease.until<=now+4000));
      if(elected){
        localStorage.setItem(key,JSON.stringify({id:g.id,until:now+3000}));
        g.channel.postMessage({type:"heartbeat",id:g.id,active,mode});
      }
      else if(lease?.id===g.id)localStorage.removeItem(key);
      if(elected!==g.leader || !g.ready){
        g.leader=elected;
        recordLimit(elected?"leader":"follower");
        if(!elected)stopLive();
        else if(data && !offline && !recovering){
          liveRead(null);
          if(g.ready) {networkEpoch++; if(!syncing&&!busy)void sync(true);}
        }
        g.ready=true;
      }
    }).catch(()=>{if(group===g)leaveGroup()}).finally(()=>{g.pending=false});
  };
  g.timer=setInterval(g.elect,800);
  g.elect();
}
window.addEventListener("storage",e=>{if(group && e.key===group.key && !e.newValue)group.elect()});
window.addEventListener("pagehide",leaveGroup);
window.addEventListener("pageshow",e=>{if(e.persisted && data)joinGroup(scope)});
document.addEventListener("visibilitychange",()=>group?.elect());
document.addEventListener("freeze",()=>{if(group){group.suspended=true;stopLive();group.elect()}});
document.addEventListener("resume",()=>{if(group){group.suspended=false;group.elect()}});
let firstOffer = "";
async function sync(force = false, starter) {
  if (!force && ((!data && !offline) || document.hidden || busy || syncing)) return;
  if(!starter && Date.now()<retryReadAt)return;
  if(!starter && !force && group && !group.leader && !group.dirty && !shortId &&
     !(mode==="answer" && active && !data?.replies.some(r=>r.p===active && r.mine) && performance.now()-lastWork<30000)){
    const lease=group.read();
    if(lease && lease.until>Date.now() && group.peer?.id===lease.id && group.peer.active===active && group.peer.mode===mode)return;
  }
  if(group)group.dirty=false;
  const generation = ++syncGeneration;
  syncing = true;
  try {
    const offer =
      data &&
      mode === "ask" &&
      active &&
      !document.hidden &&
      offersOn() &&
      (!data.replies.some((r) => r.p === active && !r.mine) || promptBy(active)?.created > serverSeconds()-300) &&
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
            ? "&wait=" + active + writingHint()
            : shortId &&
                shortText.value.trim() &&
                performance.now() - quickAt < 30000
              ? "&work=1" + writingHint()
              : mode === "answer" &&
                  active &&
                  !document.hidden &&
                  performance.now() - lastWork < 30000
                ? "&work=1" + writingHint()
                : ""),
      ));
    if (generation !== syncGeneration) return;
    if(retryReadAt && !starter){retryReadAt=0;recordLimit("read-restored");}
    if (offered && offered === firstOffer) firstOffer = "";
    if (offline) force = true;
    connectionFailures=0;
    $("#retrySync").hidden=true;
    offline = false;
    // Clock updates must not trigger a redraw while the user is reading.
    const serverStamp=v.serverTime;
    if (Number.isFinite(v.serverTime)) clockOffset = v.serverTime - Date.now();
    delete v.serverTime;
    if (v.unchanged) {
      if (force || offline) render();
      return;
    }
    revision = v.revision || "";
    delete v.revision;
    if (!data || scope !== v.local) {
      parkedAsk = null;
      archive = [];
      cursor = 0;
      if (scope && scope !== v.local){forgetText();reset();}
      if(!scope && draft.value && mode==="ask"){
        memo("question","");scope=v.local;memo("question",draft.value);
      }
      featured = null;
      sideRoot = "";
      pausedReply = null;
      scope = v.local;
      tips.clear();paying.clear();deckRows=[];
      readReplies = new Set();
      try {
        readReplies = new Set(
          JSON.parse(localStorage.getItem("read:" + scope) || "[]"),
        );
      } catch {}
      // Only clear this account's retired device-local profile thumbnail.
      try { localStorage.removeItem("portrait:" + scope); } catch {}
      if (!starter) await cache(false, generation).catch(() => {});
      if (generation !== syncGeneration) return;
    }
    cursor = v.events.at(-1)?.id || cursor;
    const sameAccount=data && data.local===v.local;
    const oldIds=new Set(sameAccount?data.replies.map(r=>r.id):[]);
    if(sameAccount && (data.replies!==v.replies || data.prompts!==v.prompts)){
      const promptsById=new Map(v.prompts.map(p=>[p.id,p]));
      const known=new Set(data.prompts.map(p=>p.id));
      const answered=new Set(v.replies.filter(r=>r.mine).map(r=>r.p));
      for(const r of [...v.replies].reverse()){
        if(!r.mine && !oldIds.has(r.id) && promptsById.get(r.p)?.mine)
          threadNotice(promptsById.get(r.p),r);
      }
      if(mode==="answer" || (active && offersOn()))
        for(const p of [...v.prompts].reverse()){
          if(!p.mine && !known.has(p.id) && !answered.has(p.id))threadNotice(p);
        }
    }
    // An unchanged HTTP revision or socket tick has already returned above.
    const changed =
      force ||
      v.prompts !== data?.prompts ||
      v.replies !== data?.replies ||
      Object.keys(v).some((k) => k !== "events" && v[k] !== data?.[k]);
    if(v.pressure !== data?.pressure) recordLimit("app-pressure", v.pressure);
    if (v.pressure >= 3 || (data && v.local !== data.local)) stopLive();
    blockedMonth =
      v.pressure === 3 ? new Date().toISOString().slice(0, 7) : null;
    if (v.pressure === 3 && data?.pressure !== 3) notice(errors().BUDGET_PAUSE);
    const auditChanged = !data || data.local!==v.local || data.balance!==v.balance || data.reserved!==v.reserved;
    const nextTimes=new Map();
    for(const r of v.replies){
      if(sameAccount && arrivals.has(r.id))nextTimes.set(r.id,arrivals.get(r.id));
      else if(sameAccount && !oldIds.has(r.id)){
        markArrival(r);
        nextTimes.set(r.id,performance.now());
      }
    }
    arrivals=nextTimes;
    if (data?.local === v.local && !document.hidden && v.balance > data.balance) {
      const gain=v.balance-data.balance;
      const [h,second]=v.history;
      const single=h?.delta===gain && (!second || second.at<h.at);
      const label=single && h.kind==="tip" ? t("チップ","Tip")
        : single && ["view_reward","extra_reward"].includes(h.kind) ? t("回答が読まれました","Your answer was read")
        : single && ["shortage","contribution","view_reward","priority_bonus"].includes(h.kind)
        ? t("回答報酬","Answer reward") : t("残高","Balance");
      creditNotice(label,gain);
    } else if (data?.local!==v.local) $("#creditNotice").hidden=true;
    data = v;
    joinGroup(scope);
    if(group){
      group.at=serverStamp||Date.now();
      if(group.leader && !starter && group.read()?.id===group.id)
        group.channel.postMessage({type:"changed",id:group.id,at:group.at,snapshot:{...v,serverTime:group.at}});
    }
    if(auditChanged) queueReplicaAudit();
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
    mode = sideRoot ? "answer" : modeFlight?.owner === scope ? modeFlight.target
      : v.mode === "idle" ? "ask" : v.mode;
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
  } catch (err) {
    if (generation !== syncGeneration) return;
    if (err.code === "LOGIN") {
      $("#retrySync").hidden=true;offline=false;
      group?.channel.postMessage({type:"invalidate"});
      stopLive();
      revision = "";
      mode = "ask";
      featured = null;
      sideRoot = "";
      pausedReply = null;
      leaveGroup();retryReadAt=0;
      if(scope)forgetText();
      scope = "";
      cursor = 0;
      data = null;
      archive = [];
      render();
    } else {
      offline = true;
      connectionFailures++;
      $("#retrySync").hidden=false;
      $("#retrySync").textContent=t("今すぐ再接続","Retry now");
      $("#note").textContent = t(
        "接続が不安定です。下書きを保持して再試行しています。",
        "Reconnecting. Your draft stays here.",
      );
      if (force) notice(t("再接続しています。送信は自動で行いません。","Reconnecting. Nothing will be sent automatically."));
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
function baseFee(v){
  return data && (v.priority || v.days!==1) ? 3 : data?.fee??0;
}
let spendLimit=null;
function estimate(v) {
  return (
    baseFee(v) + (data?.boostPrices??[0,1,1])[v.priority] + 2*(v.days-1)
  );
}
function price() {
  const base=estimate(cfg);
  if(spendLimit && (spendLimit.scope!==scope || spendLimit.base!==base))spendLimit=null;
  const amount=spendLimit?.max??base;
  $("#price").disabled=busy || mode!=="ask" || !data;
  $("#price").title=data?t("最大支払額を設定","Set spending limit"):"";
  $("#price").textContent =
    mode !== "ask"
      ? ""
      : amount
        ? (cfg.priority||spendLimit?t("最大","Up to "):"")+amount+" EMP"
        : data?.dailyFree ? t("無料枠","Free turn") : t("初回無料", "First free");
  if(data && mode==="ask")$("#price").ariaLabel=$("#price").textContent+" · "+$("#price").title;
  else $("#price").removeAttribute("aria-label");
  const boost=$("#boost");
  boost.hidden = mode !== "ask" || !data;
  boost.disabled = busy;
  boost.setAttribute("aria-pressed", String(!!cfg.priority));
  const boostLabel=t("ブースト","Boost");
  boost.ariaLabel=boostLabel;
  const boostState=boostLabel+(cfg.priority?" ✓":"");
  if(boost.textContent!==boostState)boost.innerHTML=icon("boltA")+boostState;
  boost.title=t("優先配信の成立時のみ","Only when moved ahead")+" +"+(data?.boostPrices??[0,1,1])[1]+" EMP";
  const missing = mode==="ask" && shortage(amount);
  const row = $("#earnRow");
  row.hidden = !missing;
  if(missing){
    $("#shortfall").textContent = missing;
    $("#earnRule").textContent = t("先に読まれた3人に各1 EMP","The first 3 replies read earn 1 EMP each");
    const earn = row.querySelector("button");
    earn.textContent = t("答えて稼ぐ","Answer to earn");
    earn.disabled = busy || preparing || !!modeFlight;
  }
  return amount;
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
    (id ? t("回答の操作", "Reply actions") : t("質問の操作", "Question actions")) +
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
// The acceptance deadline is the server's expiry, not a prediction of reply time.
const deadlineFormats = new Map();
function questionProgress(p, showOffers) {
  const locale = en ? "en-US" : "ja-JP";
  if (!deadlineFormats.has(locale)) {
    deadlineFormats.set(locale, new Intl.DateTimeFormat(locale, {
      month: en ? "short" : "numeric", day: "numeric", hour: "numeric", minute: "2-digit",
    }));
  }
  const end = new Date(p.expires * 1000);
  if (!Number.isFinite(end.getTime())) return showOffers ? offerSwitch() : "";
  const deadline = deadlineFormats.get(locale).format(end);
  return '<div class="questionProgress"><div><strong role="status" aria-atomic="true"></strong><time datetime="' +
    end.toISOString() + '">' + e(t(deadline+" まで受付","Until "+deadline)) + '</time></div>' +
    (showOffers ? offerSwitch() : "") + '</div>';
}
function offerSwitch() {
  return '<button type="button" class="offerSwitch" role="switch" data-a="offers" aria-checked="' +
    offersOn() + '"><span></span>' + t("ほかの質問も表示","Show other questions") + "</button>";
}
function historyHint() {
  return innerWidth <= 760
    ? t("回答はあとで左上のメニューから読めます。","Read replies later from the top-left menu.")
    : t("画面を閉じても「最近の質問」から読めます。","You can leave and read replies later under Recent.");
}
// The quick form is outside the live feed. Repainting the feed must not
// replace the focused input, break IME composition or retarget a draft.
function invitation(q, side = false, paused = false) {
  const continued =
    q.returningToMe ||
    q.kind === "follow" ||
    q.continuation ||
    JSON.parse(q.context || "[]").length;
  const inline = !paused && !continued && (side || !active);
  const label = paused
    ? t("書きかけの回答", "Unsent reply")
    : continued
      ? t("会話の続き", "Shared context")
      : side
        ? t("ほかの人の質問", "Another question")
        : t("届いた質問", "Incoming question");
  const open = btn(
    "open",
    paused
      ? t("続きを書く", "Resume")
      : continued
        ? t("会話を読む", "Read conversation")
        : t("質問を開く", "Open question"),
    q.id,
  );
  const skip = paused ? "" : btn("skip", t("スキップ", "Skip"), q.id);
  const expand =
    '<button type="button" data-a="open" data-id="' +
    e(q.id) +
    '" aria-label="' +
    t("質問を開く", "Open question") +
    '"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/></svg></button>';
  const bounty = q.bounty ? " · " + t("懸賞 ", "Bounty ") + emp(q.bounty) : "";
  return (
    '<article class="incoming solo' +
    (inline ? " inlineOffer" : "") +
    '" data-card="' +
    e(q.id) +
    '"><div class="entryTag">' +
    (side ? label : "<h2>" + label + "</h2>") +
    bounty + (q.reward ? " · "+t("回答で +","Reply +")+emp(q.reward) : "") +
    (inline ? '<div class="choices">' + expand + skip + "</div>" : "") +
    '</div><div class="previewText"' +
    (inline ? ' id="quickQuestion"' : "") +
    ">" +
    roundCard(q.body) +
    "</div>" + fileLinks(q) +
    (inline ? "" : '<div class="choices">' + open + skip + "</div>") +
    "</article>"
  );
}
function countText(field,indicator){
  const left=field.maxLength-field.value.length;
  indicator.hidden=field===shortText ? left>500 : !field.value.length;
  indicator.classList.toggle("nearLimit",left<=100);
  indicator.textContent=left?t("残り"+left,""+left+" left"):t("入力上限です","Limit reached");
}
function resizeShort() {
  countText(shortText,$("#quickRemaining"));
  trackWords(shortText,promptBy(shortId)?.body);
  if (!quick.hidden && !CSS.supports("field-sizing","content")) {
    const top=shortText.scrollTop;
    shortText.style.height="auto";
    shortText.style.height=Math.min(160,shortText.scrollHeight)+"px";
    shortText.scrollTop=top;
  }
  showDraftFiles(quick,shortId);
  quickSend.disabled = preparing || !!modeFlight || busy || sendingQuick || (!shortText.value.trim() && !bundles.has(shortId));
}
function quickForm() {
  if (shortScope !== scope || !data) {
    const restore=!!data && shortScope!==scope;
    shortDrafts.clear();
    shortScope = scope;
    if(restore)restoreText(scope);
    shortId = "";
    shortText.value = "";
  }
  for (const id of shortDrafts.keys())
    if (
      !data?.prompts.some(
        (p) => p.id === id && !p.closed && p.expires > serverSeconds(),
      )
    )
      shortDrafts.delete(id);
  const id = $("#feed .inlineOffer")?.dataset.card || "";
  if (shortId !== id) {
    if (document.activeElement === shortText) shortText.blur();
    composingQuick = false;
    shortId = id;
    quickAt = -Infinity;
    shortText.value = shortDrafts.get(id)?.body || "";
  }
  quick.hidden = !id;
  if (!id) return;
  shortText.placeholder = t("回答を書く", "Write your answer");
  shortText.setAttribute(
    "aria-label",
    t("この質問に答える", "Reply to this question"),
  );
  quickSend.setAttribute("aria-label", t("回答を送信", "Send reply"));
  resizeShort();
}
let composingQuick = false;
shortText.addEventListener("compositionstart",()=>{composingQuick=true});
shortText.addEventListener("compositionend",()=>{composingQuick=false});
shortText.addEventListener("blur",()=>{composingQuick=false});
shortText.oninput = () => {
  memo(shortId,shortText.value);
  quickAt = lastWork = performance.now();
  if (shortText.value || bundles.has(shortId))
    shortDrafts.set(shortId, {
      body: shortText.value,
      key: null,
    });
  else shortDrafts.delete(shortId);
  resizeShort();
};
shortText.onkeydown = (ev) => {
  if (
    ev.key === "Enter" &&
    !ev.shiftKey &&
    !composingQuick &&
    !ev.isComposing &&
    ev.keyCode !== 229 &&
    (preference("shortcut") !== "mod" || ev.ctrlKey || ev.metaKey) &&
    innerWidth > 760
  ) {
    ev.preventDefault();
    quick.requestSubmit();
  }
};
quick.onsubmit = async (ev) => {
  ev.preventDefault();
  const id = shortId,
    bundle = bundles.get(id),
    entry = shortDrafts.get(id) || (bundle ? {body:""} : null),
    owner = scope;
  if (!id || modeFlight || busy || sendingQuick || preparing || (!entry?.body.trim() && !bundle) || quick.hidden)
    return;
  const q = data?.prompts.find(
    (p) => p.id === id && !p.mine && !p.closed && p.expires > serverSeconds(),
  );
  if (!q) return notice(t("受付が終了しました", "Question closed"));
  sendingQuick = busy = true;
  shortText.readOnly = true;
  resizeShort();
  ++syncGeneration;
  syncing = false;
  try {
    const body=postBody(entry.body,bundle);
    const stored=await uploadBundle(bundle);
    if(owner!==scope||!data)return;
    const result = await api(
      "reply",
      { p: id, body, ask: 0, ...stored },
      (entry.key ??= crypto.randomUUID()),
    );
    if (owner !== scope || !data || !result.id) return;
    arrivals.set(result.id,performance.now());
    discardBundle(id);
    memo(id,"");
    shortDrafts.delete(id);
    if (shortId === id) {
      shortText.value = "";
      quick.hidden = true;
      shortId = "";
    }
    if (featured?.id === id) featured = null;
    if (mode === "ask") firstOffer = active;
    if (!data.replies.some((r) => r.id === result.id)) {
      data = {
        ...data,
        replies: [
          {
            id: result.id,
            p: id,
            body,media:bundle?.kinds,
            ask: 0,
            mine: 1,
          },
          ...data.replies,
        ],
      };
    }
    render();
    notice(t("回答を送りました", "Answer sent"));
    refreshAfterAnswer();
  } catch (err) {
    notice(err.message);
  } finally {
    sendingQuick = busy = false;
    shortText.readOnly = false;
    resizeShort();
    updateSend();
  }
};
// A committed answer is already rendered. A notification (including a
// view award) or a newer foreground read supersedes this fallback refresh.
function refreshAfterAnswer(){
  const socket=streamSocket;
  if(socket?.readyState!==1 || offline || (!socket.queueNotice && !socket.localHint))return sync(true);
  const generation=syncGeneration, owner=scope;
  setTimeout(function refresh(){
    if(!data || owner!==scope || generation!==syncGeneration)return;
    if(busy || syncing || recovering){setTimeout(refresh,75);return}
    void sync(true);
  },1400);
}
function backToQuestion(keep) {
  const id = sideRoot;
  if (keep) pausedReply = { root: id, id: active, text: draft.value };
  else pausedReply = null;
  sideRoot = "";
  reset(keep);
  active = id;
  mode = "ask";
  render();
  $("#scroll").scrollTop = 0;
}
function replyContent(p,r){
  return '<div class="replyText" data-reply="'+e(r.id)+'">'+e(r.body)+"</div>"+
    fileLinks(r)+wordScore(p.body,r.body);
}
// Cache only the inputs that affect an attached row. Never retain a whole
// snapshot. Wallet changes replace controls without interrupting a reveal,
// text selection or an audio clip in the same article.
const displayedAnswers=new WeakMap();
function updateAnswers(list,p,{rows,live,award}){
  const canTip=live && !tipReason(), newCards=[];
  let cursor=list.firstElementChild, byId, changed=false;
  for(const r of rows){
    // Normal delivery appends in order. Build an index only for a reordering
    // or removal, never search the entire subtree once for each arrival.
    if(cursor && cursor.dataset.answer!==r.id && !byId){
      const prev=cursor.previousElementSibling, keep=new Set(rows.map(row=>row.id));
      byId=new Map();
      while(cursor){
        const next=cursor.nextElementSibling;
        if(keep.has(cursor.dataset.answer))byId.set(cursor.dataset.answer,cursor);
        else { cursor.remove(); changed=true; }
        cursor=next;
      }
      cursor=prev?prev.nextElementSibling:list.firstElementChild;
    }
    let el=byId?byId.get(r.id):cursor;
    const old=displayedAnswers.get(el);
    const tip=!live ? "" : r.tipped||tips.has(r.id) ? "sent" : canTip ? "tip" : "";
    const same=old && old.en===en && old.question===p.body && old.body===r.body && old.media===r.media;
    if(!same || old.tip!==tip || old.award!==award){
      if(!el){
        el=document.createElement("article");
        el.className="response";
        el.dataset.answer=r.id;
      }
      if(!same){
        finishReveal(el);
        el.innerHTML=replyContent(p,r)+'<div class="row actions"></div>';
        changed=true;
      }
      el.lastElementChild.innerHTML=
        (tip==="sent"?'<small>'+t("贈りました","Tip sent")+'</small>':
         tip==="tip"?btn("tip",t("1 EMPを贈る","Tip 1 EMP"),r.id):"")+
        (award?btn("release",t("懸賞を渡す","Award"),r.id):"")+moreBtn(r.id);
      displayedAnswers.set(el,{en,question:p.body,body:r.body,media:r.media,tip,award});
    }
    if(el!==cursor)list.insertBefore(el,cursor);
    cursor=el.nextElementSibling;
    if(!old && freshAnswers.delete(r.id) && !document.hidden && !dialog.open){
      el.classList.add("justArrived");
      newCards.push(el);
    }
  }
  // Only the last three eligible arrivals can animate. A catch-up snapshot
  // should not segment hundreds of long replies just to cancel them immediately.
  if(newCards.length){
    const plans=[];
    for(let i=newCards.length-1;i>=0 && plans.length<maxReveals;i--){
      const plan=planReveal(newCards[i]);
      if(plan)plans.push(plan);
    }
    for(const plan of plans.reverse())revealReply(plan);
  }
  while(cursor){
    const next=cursor.nextElementSibling;
    cursor.remove();
    cursor=next;
    changed=true;
  }
  if(changed)releaseFiles();
}
// A receipt or arrival changes no navigation labels. Keep their SVG and
// text nodes mounted through a burst of updates.
let controlsKey;
function renderControls(a){
  const key=[en,!!data,mode].join(":");
  if(controlsKey===key)return;
  document.documentElement.lang = en ? "en" : "ja";
  const language = $("#language");
  language.querySelector("span").textContent = en ? "JA" : "EN";
  language.lang = en ? "ja" : "en";
  language.title = en ? "日本語に切り替える" : "Switch to English";
  language.ariaLabel = (en ? "JA · " : "EN · ") + language.title;
  const title="NE3XS";
  if (document.title !== title) document.title = title;
  $("#new").innerHTML = icon("plus") + t("新しい質問", "New question");
  $("#menu").title=data?t("履歴と設定","History and settings"):t("設定","Settings");
  $("#games").innerHTML=icon("playCube")+t("遊ぶ","Play");
  $("#games").ariaLabel=$("#games").title=t("遊ぶ・お題を選ぶ","Play or choose a prompt");
  $("#settings").innerHTML = icon("settings") + t("設定", "Settings");
  $("#account").innerHTML = data
    ? icon("profileA")
    : t("ログイン", "Sign in");
  $("#account").ariaLabel = data
    ? t("アカウント", "Account")
    : t("ログイン", "Sign in");
  $("#x").ariaLabel = t("閉じる", "Close");
  $("#hide").ariaLabel = t("履歴を閉じる", "Close history");
  $("#menu").ariaLabel = data
    ? t("履歴と設定", "History and settings")
    : t("設定", "Settings");
  $("#menu").innerHTML = icon(data ? "menuLines" : "settings");
  const note = $("#passkeyNote");
  note.hidden = !!data || a;
  if (!note.hidden) {
    note.lastElementChild.textContent=t("初めて送るときはパスキー登録が必要です","Your first question requires a passkey.");
    $("#send").setAttribute("aria-describedby","passkeyNote");
  } else $("#send").removeAttribute("aria-describedby");
  $("#send").ariaLabel = a ? t("回答を送信","Send answer") : t("質問を送信","Send question");
  for (const item of all("#model [data-a=mode]")) {
    const ask=item.dataset.id==="ask";
    if(item.dataset.locale!==document.documentElement.lang){
      item.dataset.locale=document.documentElement.lang;
      item.innerHTML=icon(ask?"ask":"answer")+(ask?t("聞く","Ask"):t("答える","Answer"));
      item.firstElementChild.setAttribute("aria-hidden","true");
    }
    item.classList.toggle("active", item.dataset.id === mode);
    item.setAttribute("aria-pressed", String(item.dataset.id === mode));
  }
  $("#model").ariaLabel = t(
    "質問・回答の切り替え",
    "Switch between ask and answer",
  );
  draft.rows = a ? 2 : 1;
  draft.placeholder = a
    ? t("回答を書く", "Write your answer…")
      : t("質問を書く", "Write a question");
  draft.setAttribute("aria-label", draft.placeholder);
  controlsKey=key;
}
let lastFeed, lastHistory, lastSelected;
function render() {
  if (noticeQuestion && (!data || active !== noticeQuestion)) {
    clearTimeout(timer);
    $("output").hidden = true;
    noticeQuestion = "";
  }
  if(!data || scope!==trayOwner)clearCards();
  else for(const [id,card] of cards){
    const item=data.prompts.find(x=>x.id===id);
    if(id===active || !item || (!item.mine && (item.closed || item.expires<=serverSeconds() ||
       data.replies.some(x=>x.mine&&x.p===id) || (mode==="ask" && (!active || !offersOn())))))card.dismiss();
  }
  fileScope();
  let a = mode === "answer",
    p = promptBy(active),
    thread = !!p || mode !== "ask",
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
  // Remove fulfilled offers from selection only. Do not revoke the assignment:
  // a composer in this tab (or on another device) may still submit.
  const writing = shortScope === scope && shortId &&
    (shortText.value || bundles.has(shortId) || preparing || sendingQuick || composingQuick);
  const pinned = x => !!writing && x.id === shortId;
  const eligible = x => !x.covered || x.opinion===2 || x.extraUntil>clock || x.reward ||
    x.continuation || pinned(x);
  const queue = inbox
    .filter(x=>!answered.has(x.id) && eligible(x))
    .sort(
      (a, b) =>
        Number(pinned(b)) - Number(pinned(a)) ||
        Number(!!b.returningToMe || b.kind === "follow") -
          Number(!!a.returningToMe || a.kind === "follow") ||
        Number(!!a.covered) - Number(!!b.covered) ||
        rank(a) - rank(b) ||
        a.created - b.created,
    );
  // Keep the visible card on equal priority, but not ahead of an unanswered one.
  function selectOffer(id) {
    const current = queue.find(x=>x.id===id);
    return current && (pinned(current) || !current.covered || queue[0]?.covered)
      ? current : queue[0];
  }
  renderControls(a);
  $("#balance").hidden=!data;
  if(!data) $("#creditNotice").hidden=true;
  const walletButton=$("#balance");
  const amountLabel=data?compactEmp(data.balance):"— EMP";
  if(walletButton.textContent!==amountLabel){
    const unit=document.createElement("small");
    unit.textContent=" EMP";
    walletButton.replaceChildren(amountLabel.slice(0,-4),unit);
  }
  walletButton.ariaLabel=t("ウォレットを開く","Open wallet")+" · "+amountLabel;
  if (
    data &&
    previousBalance != null &&
    previousBalance !== data.balance &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    $("#balance").animate(
      [{ backgroundColor: "var(--tint)" }, { backgroundColor: "transparent" }],
      850,
    );
  previousBalance = data?.balance;
  document.body.classList.toggle("guest", !data);
  if (!data && document.body.classList.contains("open")) closeDrawer();
  drawerState();
  const menu=$("#menu"), right=$("header .right");
  if(!data)menu.classList.remove("hasUnread");
  if(!data && menu.parentElement!==right)right.append(menu);
  if(data && menu.parentElement===right)$("header").prepend(menu);
  if(right.firstElementChild.id==="language")right.append($("#language"),...(!data?[menu]:[]));
  let stream;
  $("main").classList.toggle("thread", thread);
  const home = !p;
  if(data && shortScope!==scope){shortDrafts.clear();shortScope=scope;shortId="";shortText.value="";restoreText(scope);}
  document.body.dataset.mode=mode;
  document.body.classList.toggle("home",home);
  $("#hero").hidden = !home;
  const selector=$("#model"), slot=home?$("#feed"):$("header .right");
  if(selector.parentElement!==slot.parentElement){
    const focused=selector.contains(document.activeElement)?document.activeElement:null;
    slot.before(selector);
    focused?.focus({preventScroll:true});
  }
  $("#composer").toggleAttribute("data-ask",!a);
  leaseLabel();
  $("#composer").hidden =
    (!a && p) ||
    (a && (!p || answered.has(p.id) || p.closed || p.expires < serverSeconds()));
  fitAsk();
  $("#note").textContent = t(
    "名前は非公開です。個人情報は書かないでください。",
    "Your name is hidden. Keep personal information private.",
  );
  // Keep an in-progress reply attached only to its original, still-open question.
  // The quick form lives outside #feed so a delivery cannot break composition.
  const writingElsewhere = !a && p && !pausedReply && shortId &&
    shortScope === scope && featured?.root === p.id && featured.id === shortId &&
    offersOn() && writing;
  let out = "", showOffers = false;
  if (!p) deckRows=[];
  if (a && !p) {
    // A new match may change the order of the queue, never the target of
    // an open or skip action already under the user's finger.
    const visibleId = $("#feed.inbox [data-card]")?.dataset.card;
    const shown = selectOffer(visibleId);
    out = shown
      ? invitation(shown)
      : '<div class="row"><h2>' +
        t("届いた質問", "Incoming questions") +
        '</h2></div><div class="standby"><div class="beacon">' +
        icon("answer") +
        "</div><strong>" +
        t("質問を待っています", "Listening for questions") +
        "</strong></div>";
  }
  if (p) {
    let live = data.prompts.some((x) => x.id === p.id),
      rs = (
        live ? data.replies.filter((r) => r.p === p.id) : p.replies || []
      ).slice().reverse();
    const closed = !live || p.closed || p.expires <= clock;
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
    if(a&&p.reward)out+="<small>"+t("回答で +","Reply +")+emp(p.reward)+"</small>";
    out += '<div class="bubble">' + roundCard(p.body) + "</div>" + fileLinks(p);
    deckRows=a?[]:rs;
    const accepting = !a && p.mine && !closed && p.kind === "adaptive";
    // Keep the switch above incoming replies. Inserting an answer below it
    // must not shift a touch target while someone is reaching for it.
    showOffers = !a && !closed && !pausedReply && p.kind !== "follow" &&
      (!rs.length || (p.mine && (writingElsewhere || p.created > clock - 300)));
    if (accepting) out += questionProgress(p, showOffers);
    else if (showOffers) out += offerSwitch();
    if (!rs.length && !a && !closed) {
      const waiting = p.accepted
        ? t("送信しました", "Sent")
        : p.writing
          ? t("相手が回答を書いています", "Someone is typing")
          : p.delivered
            ? t(
                "回答を待っています",
                "Waiting for answers",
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
      const card =
        offersOn() &&
        !pausedReply &&
        selectOffer(featured?.root===p.id ? featured.id : null);
      if (card) {
        featured = { id: card.id, root: p.id };
        out += invitation(card, true);
      } else if (!pausedReply) {
        out += '<small id="waitHint">' + historyHint() + "</small>";
      }
    }
    if (!a && pausedReply?.root === p.id) {
      const saved = promptBy(pausedReply.id);
      if (saved) out += invitation(saved, true, true);
    }
    if(a){
      for(const r of rs)out+='<article class="response">'+replyContent(p,r)+"</article>";
    }else if(rs.length){
      stream={rows:rs,live,award:!!(live && !closed && p.bounty)};
      out+='<section class="answerStream" aria-label="'+t("回答一覧","Replies")+'"></section>';
      if (accepting)
        out+='<div class="delivery moreWaiting"><span class="waiting" aria-hidden="true"><i></i><i></i><i></i></span>'+historyHint()+'</div>';
    }
  }
  if (showOffers && deckRows.length) {
    const original = queue.find(x => x.id === shortId);
    const card = writingElsewhere ? original : selectOffer(shortId);
    if (offersOn() && card) {
      featured = {id:card.id,root:p.id};
      out += invitation(card,true);
    }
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
  $("#feed").inert = !!modeFlight;
  $("#feed").classList.toggle("inbox", a && !p);
  renderHistory(a);
  // A wallet refresh or unchanged snapshot should not disturb text selection.
  const keepCaret = writingElsewhere && deckRows.length &&
    document.activeElement === shortText && !$("#feed .response");
  if(out!==lastFeed){
    const focusedSwitch = document.activeElement?.matches("#feed .offerSwitch");
    $("#feed").innerHTML=out;
    if (focusedSwitch) $("#feed .offerSwitch")?.focus({preventScroll:true});
    releaseFiles();
    lastFeed=out;
  }
  // Keep the count outside the HTML diff so a new reply never remounts earlier replies.
  const progress=$("#feed .questionProgress strong");
  if (progress) {
    const n=stream?.rows.length||0;
    const label=n ? t("回答 "+n+"件",n===1 ? "1 reply" : n+" replies") : t("送信済み","Sent");
    if (progress.textContent!==label) progress.textContent=label;
  }
  const list=$("#feed .answerStream");
  if(list && stream){
    updateAnswers(list,p,stream);
    const dots=$("#feed .moreWaiting .waiting");
    if(dots && dots.dataset.last!==stream.rows.at(-1)?.id){
      dots.dataset.last=stream.rows.at(-1)?.id;
      for(const animation of dots.getAnimations({subtree:true}))animation.currentTime=0;
    }
    trackReader();
  }
  freshAnswers.clear();
  quickForm();
  if (keepCaret && !quick.hidden && document.activeElement === shortText) {
    requestAnimationFrame(() => {
      if (document.activeElement !== shortText || quick.hidden || featured?.id!==shortId) return;
      const card = $("#quickQuestion");
      if (card && card.getBoundingClientRect().bottom > quick.getBoundingClientRect().top)
        reader.scrollTop += card.getBoundingClientRect().bottom - quick.getBoundingClientRect().top + 8;
    });
  }
  if (surface) {
    surface.trigger()?.setAttribute("aria-expanded", "true");
    requestAnimationFrame(positionPanel);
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
function reset(keepMedia=false) {
  if(!keepMedia && !$("#composer").hidden)discardBundle(composeKey());
  editing = "";
  clearDelivery();
  retryDraft = null;
  active = "";
  draft.value = "";
  document.body.classList.remove("open");
  $("main").inert = false;
}
function displayLanguage(locale) {
  setPreference("locale", locale);
  en = locale === "en" || (locale === "auto" && deviceEnglish());
  cfg.lang = replyLanguage(draft.value);
  render();
}
$("#language").onclick = () => displayLanguage(en ? "ja" : "en");
function settings() {
  sheet(
    t("設定", "Settings"),
    '<div class="preferences"><small id="prefStatus" role="status" hidden></small>' +
      select(
        t("表示言語", "Display language"),
        "locale",
        [
          ["auto", t("端末に合わせる","System")],
          ["ja", "日本語"],
          ["en", "English"],
        ],
        preference("locale") || "auto",
      ) +
      select(t("通知のプレビュー","Notification previews"),"replyPreview",
        [["on",t("質問と回答を表示","Show questions and replies")],["off",t("本文を隠す","Hide content")]],preference("replyPreview")||"on") +
      (innerWidth > 760
        ? select(
            t("送信キー", "Send shortcut"),
            "shortcut",
            [
              ["enter", t("Enter で送信", "Enter to send")],
              ["mod", t("Ctrl / ⌘ + Enter で送信", "Ctrl / ⌘ + Enter to send")],
            ],
            preference("shortcut") || "enter",
          )
        : "") +
      (data
        ? select(
            t("待つ間にほかの質問も表示", "Show other questions while I wait"),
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
            "質問履歴はこのブラウザに保存されます。",
            "Question history stays in this browser.",
          ) +
          "</p>" +
          btn("clear", t("端末の履歴を消去", "Clear local history")) +
          "</details>"
        : "") +
      (data ? btn("prefs",t("回答言語","Answer languages")) : "") +
      btn("guide",t("使い方","How it works")) +
      terms() +
      "</div>",
    t("完了", "Done"),
    (v) => {
      if(v.replyPreview){setPreference("replyPreview", v.replyPreview);clearCards()}
      if (v.shortcut) setPreference("shortcut", v.shortcut);
      if (data && v.offers)
        setPreference("whileWaiting:" + scope, v.offers);
      displayLanguage(v.locale);
      preferenceStatus();
    },
  );
  function preferenceStatus(){
    const note=$("#prefStatus");
    note.hidden= !["locale","shortcut","replyPreview","whileWaiting:"+scope].some(key=>transientPrefs.has(key));
    if(!note.hidden)note.textContent=t("設定を保存できません。変更はこのページでのみ有効です。","Cannot save settings. Changes only apply on this page.");
  }
  preferenceStatus();
  if(data && scope) replicaSettings($("#fields"),scope);
  $("#fields").onchange = (ev) => {
    if (!ev.target.matches("select")) return;
    const wasEnglish = en;
    cb(Object.fromEntries(new FormData($("#sheet"))));
    if (en !== wasEnglish) {
      settings();
      $('#fields [name="locale"]').focus({preventScroll:true});
    }
  };
}
$("#account").onclick = () => {
  accountKeys = data?.keys.slice() || [];
  return data
    ? sheet(
        t("アカウント", "Account"),
        "<p>" +
          t(
            "最後のパスキーは退会時に削除されます。別の鍵を追加すると、個別に削除できます。",
            "Add a second passkey to remove the first. Deleting your account removes all registered passkeys.",
          ) +
          "</p>" +
          accountKeys.map((key,i) =>
            '<div class="row"><span>' + t("パスキー ", "Passkey ") + e(key.slice(-6)) +
            (key === usedKey ? t("（この端末で使用）"," (used here)") : "") + "</span>" +
            (accountKeys.length > 1 ? btn("remove",t("削除","Remove"),i) : "") +
            "</div>").join("") +
          btn("add", t("パスキー追加", "Add passkey")) +
          btn("logout", t("ログアウト", "Sign out")) +
          btn("erase", t("アカウント削除", "Delete account")) +
          terms(),
      )
    : signin();
};
$("#new").onclick = () =>
  action("mode", "ask").catch((err) => notice(err.message));
$("#balance").onclick = () =>
  data
    ? sheet(
        t("ウォレット", "Wallet"),
        '<h2 class="funds">' +
          emp(data.balance) +
          "</h2><p>" + (data.fee?shortage(3)||t("次の質問は3 EMP","Next question: 3 EMP"):data.dailyFree?t("通常質問を1回無料で送れます。次の無料枠は利用から24時間後、残高3 EMP未満の場合に使えます。","One free standard question available. After use, wait 24 hours and have less than 3 EMP to qualify again."):t("初回の質問は無料","First question free")) + "</p><p>" +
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
        mode==="ask" && data.fee && shortage(3) ? t("答えてEMPをためる","Answer to earn EMP") : "",
        () => changeMode("answer"),
      )
    : signin();
function guide() {
  sheet(
    t("NE3XSの使い方", "How it works"),
    '<div class="steps">'+[
      [t("聞く","Ask"),t("名前は表示されません。EMPは質問やチップに使うポイントです。通常質問は1件3 EMP。残高が3 EMP未満なら初回を含め24時間に1回無料です。ブースト・期間延長は無料枠の対象外です。","Others won’t see your name. Use EMP for questions and tips. A question costs 3 EMP. If you have less than 3 EMP, one standard question is free every 24 hours. Boosts and extensions cost extra.")],
      [t("答えが届く","Receive replies"),t("届いた回答は順番に読めます。回答が来ないこともあります。報酬は読まれた順に3人まで各1 EMP。追加予算があれば4人目以降も対象です。","Replies are not guaranteed. The first three people whose replies you read earn 1 EMP each. A larger budget can reward more people.")],
      [t("チップ","Tip"),t("チップは回答ごとに1回、1 EMPを贈れます。","You can tip 1 EMP once per reply.")]
    ].map(([title,body],i)=>'<section><h3><span>'+(i+1)+'</span>'+title+'</h3><p>'+body+'</p></section>').join("")+"</div>"+
      terms(),
    t("閉じる", "Close"),
    () => {},
  );
}
$("#settings").onclick = settings;
$("#menu").onclick = () => {
  if (!data) return settings();
  document.body.classList.remove("collapsed");
  if (innerWidth <= 760) {
    document.body.classList.add("open");
    $("main").inert = true;
  }
  drawerState();
  $("#hide").focus();
};
function drawerState(){
  const menu=$("#menu");
  if(data){
    menu.setAttribute("aria-controls","sidebar");
    menu.setAttribute("aria-expanded",String(innerWidth<=760 ?
      document.body.classList.contains("open") : !document.body.classList.contains("collapsed")));
  }else{
    menu.removeAttribute("aria-controls");
    menu.removeAttribute("aria-expanded");
  }
}
$("#hide").onclick = () => {
  if (innerWidth > 760) document.body.classList.add("collapsed");
  closeDrawer();
};
function closeDrawer() {
  document.body.classList.remove("open");
  $("main").inert = false;
  drawerState();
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
  else drawerState();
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
$("#price").onclick=()=>{
  if(busy || !data || mode!=="ask")return;
  const base=estimate(cfg), limit=Math.max(base,Math.min(1000000,Math.floor(data.balance/1e6)));
  const enabled=data.transferUnlocked && limit>base, account=scope;
  sheet(t("最大支払額","Spending limit"),
    "<p>"+t("回答は何件でも届きます。読んだ順に3人まで各1 EMP。4人目からは追加予算で各1 EMPを支払います。","Replies are unlimited. The first three people whose replies you read earn 1 EMP each. Each additional reward costs you 1 EMP.")+"</p>"+
    "<p>"+t("基本料金・オプション込み ","Including fees and options ")+base+" EMP</p>"+
    (enabled?'<label class="spendLimit">'+t("合計上限（EMP）","Maximum total (EMP)")+
     '<input required type="number" name="limit" inputmode="numeric" step="1" min="'+base+'" max="'+limit+'" value="'+(spendLimit?.max??base)+'"></label><p id="awardCount" aria-live="polite"></p>':
     "<p>"+(data.transferUnlocked?t("追加予算を設定するには残高が必要です。","More balance is needed for extra rewards."):t("追加予算は原則、登録24時間後から設定できます。","Extra rewards normally unlock after 24 hours."))+"</p>")+
    "<p>"+t("追加分は投稿時に確保し、終了時または期限後の精算で未使用分を返します。チップは別料金です。","Extra funds are reserved on posting. Unused funds return on close or during cleanup after expiry. Tips are separate.")+"</p>",
    enabled?t("設定する","Apply"):t("閉じる","Close"),({limit:value})=>{
      if(account!==scope || base!==estimate(cfg) || mode!=="ask")return;
      const max=Number(value);
      spendLimit=enabled&&Number.isSafeInteger(max)&&max>base&&max<=limit?{scope,base,max}:null;
      price();updateSend();
    });
  if(enabled){
    const input=$('#fields [name=limit]');
    input.oninput=()=>{
      $("#apply").disabled=!input.validity.valid;
      $("#awardCount").textContent=input.validity.valid?t("報酬は最大"+(3+Number(input.value)-base)+"人まで","Up to "+(3+Number(input.value)-base)+" rewarded respondents"):t(base+"〜"+limit+"の整数で指定してください","Enter a whole number from "+base+" to "+limit);
    };
    input.oninput();
  }
};
function clearDelivery() {
  spendLimit=null;
  delete cfg.goal;
  Object.assign(cfg, { priority: 0, days: 1, bounty: 0, tag: "" });
}
$("#boost").onclick = () => {
  if (busy || mode!=="ask") return;
  cfg.priority=cfg.priority?0:1;
  if(cfg.priority)cfg.goal="speed";
  else delete cfg.goal;
  price();
};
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
  if (action !== "release") return;
  const max=500;
  panel(
    "money",
    byAction(action,id),
    t("懸賞を渡す","Award bounty"),
    input(
      "EMP",
      "value",
      1,
      "number",
      "required min=1 max=" + max,
    ) +
      '<div class="quickAmounts">' +
      [1, 5, 10, 20]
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
        "通常質問は1件3 EMP。残高が3 EMP未満なら初回を含め24時間に1回無料です。ブースト・期間延長は無料枠の対象外です。報酬は読まれた順に3人まで各1 EMP。追加予算があれば4人目以降も対象です。",
        "Standard questions cost 3 EMP. Below 3 EMP, one is free per rolling 24 hours, including the first. Excludes boosts and extensions. The first three respondents read earn 1 EMP each. Extra rewards depend on the budget.",
      ) +
      "</p>",
    confirmText(),
    async (v) => {
      await api(action, { r: id, amount: +v.value });
      await sync(true);
    },
  );
  $(".quickAmounts").onclick = (ev) => {
    const opt = ev.target.closest("[data-emp]");
    if (!opt) return;
    const field = $("#fields [name=value]");
    field.value = opt.dataset.emp;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
}
// Paint immediately. Serialize presence writes so rapid taps end on the last choice.
function parkQuestion() {
  if (draft.value || bundles.has("question") || spendLimit || cfg.priority)
    parkedAsk = {owner:scope, text:draft.value, config:{...cfg}, retry:retryDraft, limit:spendLimit};
}
function resumeQuestion() {
  if (parkedAsk?.owner !== scope) return;
  draft.value = parkedAsk.text;
  Object.assign(cfg, parkedAsk.config);
  retryDraft = parkedAsk.retry ?? null;
  // price() still invalidates the limit if the base fee changed.
  spendLimit = parkedAsk.limit ?? null;
  parkedAsk = null;
}
function showMode(target) {
  if (mode === "ask" && !active && target === "answer") parkQuestion();
  sideRoot = "";
  reset((mode==="ask" && target==="answer") || (mode==="answer" && !!active && shortDrafts.has(active)));
  mode = target;
  if (target === "ask") resumeQuestion();
  render();
  reader.scrollTop = 0;
}
async function changeMode(target) {
  if (modeFlight?.owner === scope) {
    modeFlight.target = target;
    showMode(target);
    return;
  }
  const flight = modeFlight = {owner:scope, target};
  const current = () => modeFlight === flight && data && flight.owner === scope;
  let confirmed = data.mode === "answer" ? "answer" : "ask";
  $("#model").setAttribute("aria-busy","true");
  try {
    showMode(target);
    while (current() && confirmed !== flight.target) {
      const next = flight.target;
      await api("mode", { mode:next, lang:data.lang.split(","), tags:"" });
      if (!current()) return;
      confirmed = next;
    }
  } catch {
    if (current()) {
      if (mode !== confirmed) showMode(confirmed);
      notice(t("切り替えできませんでした。通信を確認してください。","Couldn't switch. Check your connection."));
    }
  } finally {
    if (modeFlight === flight) {
      modeFlight = null;
      $("#model").removeAttribute("aria-busy");
      if (data && scope === flight.owner) {
        // Ignore reads begun before the write, including a read under backoff.
        syncGeneration++;
        syncing = false;
        data = {...data, mode:confirmed};
        render();
        // Coalesce a local switch to Ask with an immediately submitted prompt.
        if(confirmed==="ask" && streamSocket?.localHint && !offline){
          const generation=syncGeneration;
          setTimeout(()=>{
            if(scope===flight.owner && generation===syncGeneration && data && !busy && !syncing)void sync(true);
          },350);
        }else void sync(true);
      }
    }
  }
}
async function action(a, id) {
  if (modeFlight && ["prefs","skip","open","back","logout","erase"].includes(a)) {
    notice(t("切り替え中です", "Switching…"));
    return;
  }
  if (sendingQuick) return;
  if(a==="readAll" && data){
    const focused = $("#histLabel").contains(document.activeElement);
    for(const r of data.replies)if(!r.mine)readReplies.add(r.id);
    try{localStorage.setItem("read:"+scope,JSON.stringify([...readReplies].slice(-600)))}catch{}
    clearCards();render();
    if(focused)($("#hist button") || $("#new")).focus({preventScroll:true});
    return;
  }
  if(a==="guide")return guide();
  if (a === "offers") {
    const saved=setPreference("whileWaiting:" + scope, offersOn() ? "off" : "on");
    notice((offersOn()?t("ほかの質問が届いたら、この画面に表示します","Other questions will appear here when they arrive"):t("自分の質問だけ表示します","My questions only")) +
      (saved?t("。このブラウザに保存しました"," · saved in this browser"):t("（このページのみ）"," · this page only")), active);
    render();
    $("[data-a=offers]")?.focus({ preventScroll: true });
    return;
  }
  if (a === "join") return signin(intent);
  if (a === "terms" || a === "privacy") return policy(a);
  if (keyBusy && ["erase","logout"].includes(a)) return;
  if (a === "erase")
    return sheet(
      t("アカウント削除", "Delete account"),
      "<p>" +
        t(
          "全端末からログアウトし、登録鍵・自分の投稿本文とこのブラウザの履歴を消去します。残高は利用できなくなり、復元できません。取引・監査記録、通報、相手の控え等はプライバシーポリシーのとおり残ります。",
          "Sign out everywhere, erase registered keys, your post text and this browser’s history. You permanently lose your balance. Ledger, audit, reports and recipients’ copies remain as explained in Privacy.",
        ) +
        "</p><p>" + t("端末に残ったパスキーは、パスワード管理画面から削除してください。","Remove any remaining passkeys from your password manager.") + "</p>",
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
    backToQuestion(!!draft.value.trim() || bundles.has(active));
    return;
  }
  if (
    a === "open" &&
    mode === "ask" &&
    active &&
    data?.prompts.some((x) => x.id === id && !x.mine && !x.closed)
  ) {
    if (draft.value.trim()) return;
    sideRoot = active;
    lastWork = performance.now();
    reset();
    active = id;
    mode = "answer";
    if (shortDrafts.has(id)) {
      draft.value = shortDrafts.get(id).body;
      shortDrafts.delete(id);
    }
    if (pausedReply?.id === id) {
      draft.value = pausedReply.text;
      pausedReply = null;
    }
    render();
    $("#scroll").scrollTop = 0;
    draft.focus({ preventScroll: true });
    return;
  }
  if (a === "login") {
    if ((await completeAuth("login")) !== false) dialog.close();
    return;
  }
  if (
    a === "mode" && !(mode === "ask" && id === "answer") &&
    (draft.value.trim() || (!$("#composer").hidden && bundles.has(composeKey()))) &&
    !confirm(t("下書きを破棄しますか？", "Discard draft?"))
  )
    return;
  if(a==="mode" && !(mode==="ask" && id==="answer") && draft.value) memo(composeKey(),"");
  if (!data && a === "mode" && id === "ask") {
    reset();
    render();
    return;
  }
  if (!data)
    return signin(a === "mode" && id === "answer" ? { mode: "answer" } : null);
  if (a === "mode" && id === "ask" && mode === "ask" && data.mode === "ask") {
    reset();
    resumeQuestion();
    render();
    draft.focus({ preventScroll: true });
    return;
  }
  if (a === "mode") return changeMode(id);
  if (a === "open" || a === "back") {
    if (a === "open" && id && id === active && !sideRoot) {
      if (document.body.classList.contains("open")) closeDrawer();
      return;
    }
    if (
      (draft.value.trim() || (!$("#composer").hidden && bundles.has(composeKey()))) &&
      !confirm(t("下書きを破棄しますか？", "Discard draft?"))
    )
      return;
    if(draft.value)memo(composeKey(),"");
    reset();
    active = id;
    if (!id && mode==="ask") resumeQuestion();
    if (shortDrafts.has(id)) {
      draft.value = shortDrafts.get(id).body;
      shortDrafts.delete(id);
    }
    if (id && pausedReply?.id === id) {
      draft.value = pausedReply.text;
      pausedReply = null;
    }
    render();
    reader.scrollTop=0;
    if (((id && mode==="answer") || (!id && mode==="ask")) && !$("#composer").hidden && !draft.disabled)
      draft.focus({preventScroll:true});
    return;
  }
  if (a === "prefs") {
    const current = data.lang.split(","),
      other = current.filter((k) => !langs.some(([c]) => c === k));
    sheet(
      t("回答言語", "Answer languages"),
      '<div class="preferences"><small id="prefStatus" role="status" hidden></small>' +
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
        '<p id="langError" role="alert"></p></div>',
      save(),
      async () => {
        await api("mode", {
          mode,
          tags: "",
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
  if (a === "clear") {
    if (!confirm(t("この端末の履歴を消去しますか？", "Clear device history?")))
      return;
    archive = [];
    readReplies.clear();
    tips.clear();paying.clear();deckRows=[];
    try { localStorage.removeItem("read:" + scope); } catch {}
    await cache(true);
    dialog.close();
    render();
    return;
  }
  if (a === "add") {
    if (keyBusy) return;
    keyBusy = true;
    try {
      await auth("add");
      if (dialog.open && $('[data-a="add"]')) $("#account").onclick();
    } finally { keyBusy = false; }
    return;
  }
  if (a === "logout") {
    await api(a, {});forgetText();
    group?.channel.postMessage({type:"invalidate"});
    syncGeneration++;
    syncing = false;
    data = null;
    featured = null;
    sideRoot = "";
    pausedReply = null;
    leaveGroup();retryReadAt=0;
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
    const key = accountKeys[id], owner = scope;
    if (keyBusy || !key || !data.keys.includes(key)) return;
    if (!confirm(t("このパスキーを削除しますか？　","Remove this passkey?  ") + key.slice(-6))) return;
    keyBusy = true;
    try {
      const receipt = await api("remove", {key});
      void forgetKeys([key]);
      if (!data || owner !== scope) return;
      if (usedKey === key) usedKey = "";
      if (receipt.keys?.length) {
        ++syncGeneration;
        syncing = false;
        data = {...data, keys:receipt.keys};
      } else await sync(true);
      if (dialog.open && $('[data-a="add"]')) $("#account").onclick();
      notice(t("登録を削除しました。端末に残る場合はパスワード管理画面で削除してください。","Passkey removed. Delete any remaining copy in your password manager."));
    } finally { keyBusy = false; }
    return;
  }

  if(a==="release" || (a==="tip" && tipReason()))return amount(a,id);
  if(a==="tip"){
    if(replyBy(id)?.tipped||tips.has(id)||paying.has(id))return;
    paying.add(id);
    try{
      await api("tip",{r:id,amount:1},id);
      tips.add(id);render();await sync(true);
    }finally{paying.delete(id)}
    return;
  }
  if (a === "more") {
    if (!id) {
      if (mode === "answer")
        return panel(
          "more",
          byAction("more", id),
          t("質問の管理", "Question options"),
          '<div class="extras">' +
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
        (!r.tipped && !tips.has(id) && data.replies.some((x) => x.id === id) && tipReason()
          ? btn("tip", t("チップについて", "About tips"), id)
          : "") +

        (data.prompts.some((p) => p.id === active) ? safety(id) : "") +
        "</div>",
    );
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
        if (a === "block") {
          if (sideRoot) backToQuestion(false);
          else reset();
        }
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
      (draft.value.trim() || shortDrafts.get(target)?.body.trim() || bundles.has(target)) &&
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
    discardBundle(target);
    shortDrafts.delete(target);memo(target,"");
    if (mode === "ask" && a === "skip") firstOffer = active;
    if (pausedReply?.id === target) pausedReply = null;
    if (sideRoot) backToQuestion(false);
    else if (!(a === "skip" && target !== active)) reset();
  }
  await sync(true);
}
document.addEventListener("click", async (ev) => {
  let el = ev.target.closest("[data-a]");
  if (!el) return;
  if (el.closest("#model") && el.dataset.id === mode) {
    if (!$("#composer").hidden) draft.focus();
    else if (!quick.hidden) shortText.focus();
    else if (mode!=="ask" || !active) return;
    else return action("mode","ask").catch(err=>notice(err.message));
    return;
  }
  if (el.closest("#model")) {
    return action("mode", el.dataset.id).catch(err => notice(err.message));
  }
  el.disabled = true;
  try {
    await action(el.dataset.a, el.dataset.id);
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
let cooldownTimer;
function updateSend() {
  countText(draft,$("#remaining"));
  $("#games").hidden=mode!=="ask" || !!draft.value.trim();
  trackWords(draft,mode==="answer"?promptBy(active)?.body:null);
  clearTimeout(cooldownTimer);
  const mine =
    mode === "answer" && active
      ? data?.replies.filter((r) => r.mine && r.p === active) || []
      : [];
  const limit = mine.length>0;
  showDraftFiles($("#composer"),composeKey());
  $("#send").disabled = preparing || !!modeFlight || busy || limit || (!draft.value.trim() && !bundles.has(composeKey()));
  draft.disabled = limit;
  if(mode==="answer")$("#price").textContent="";
}
let composingDraft = false;
draft.addEventListener("compositionstart",()=>{composingDraft=true});
draft.addEventListener("compositionend",()=>{composingDraft=false});
draft.addEventListener("blur",()=>{composingDraft=false});
draft.onkeydown = (ev) => {
  if (
    ev.key === "Enter" &&
    !ev.shiftKey &&
    !composingDraft &&
    !ev.isComposing &&
    ev.keyCode !== 229 &&
    (preference("shortcut") !== "mod" || ev.ctrlKey || ev.metaKey) &&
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
  const key=composeKey(),bundle=bundles.get(key);
  if (preparing||(!draft.value.trim() && !bundle)) return;
  if (mode === "ask") {
    cfg.lang = replyLanguage(draft.value);
    cfg.tag = classify(draft.value);
  }
  if (!data) return signin({ mode: "ask", body: draft.value, bundle });
  if (busy || $("#send").disabled) return;
  let body = postBody(draft.value,bundle);
  const approvedFee = baseFee(cfg);
  const approvedBase=estimate(cfg);
  const approvedBoost=(data.boostPrices??[0,1,1])[cfg.priority];
  let send = async () => {
    busy = true;
    $("#send").disabled = true;
    draft.readOnly = true;
    $("#composer").setAttribute("aria-busy", "true");
    $("#price").disabled=true;
    $("#price").removeAttribute("aria-label");
    $("#price").textContent = t("送信中…", "Sending…");
    try {
      const owner=scope;
      const stored=await uploadBundle(bundle);
      if(owner!==scope||!data||key!==composeKey())throw Error(t("送信先が変わりました","Destination changed"));
      if (mode === "answer") {
        const result = await submitDraft("reply", { p: active, body, ask: 0, ...stored });
        if(result.id)arrivals.set(result.id,performance.now());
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
                body, media:bundle?.kinds,
                ask: 0,
                mine: 1,
              },
              ...data.replies,
            ],
          };
        }
        try {
          localStorage.setItem("rewardHint:" + scope, "1");
        } catch {}
      } else {
        let result = await submitDraft("prompt", {
          ...cfg, ...stored,
          fee: approvedFee,
          ...(cost>approvedBase?{maxSpend:cost}:{}),
          ...(cfg.goal==="speed"?{boostFee:approvedBoost}:{}),
          body,
          context: [],
        });
        if(data){data.fee=3;delete data.dailyFree;}
        active = result.id;
        firstOffer = active;
        if (
          data &&
          result.expires &&
          !cost &&
          !data.prompts.some((x) => x.id === active)
        ) {
          data = {
            ...data,
            prompts: [
              {
                ...cfg,
                body, media:bundle?.kinds,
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
        clearDelivery();
      }
      discardBundle(key);
      memo(key,"");
      draft.value = "";
      const returning = !!sideRoot;
      if (returning) {
        backToQuestion(false);
        notice(t("回答を送りました", "Answer sent"));
      }
      if (!returning && data && data.prompts.some((x) => x.id === active))
        render();
      const visible = !!data?.prompts.some((x) => x.id === active);
      const refresh = visible && mode==="answer" && !returning ? refreshAfterAnswer() : sync(true);
      // Confirmation owns the form only until the server accepts. A slower
      // follow-up refresh may not steal focus, clear the next draft or scroll.
      if (!visible) await refresh;
      if(returning || mode==="ask")reader.scrollTop=0;else reader.scrollTop=reader.scrollHeight;
    } finally {
      busy = false;
      draft.readOnly = false;
      $("#composer").removeAttribute("aria-busy");
      price();
      updateSend();
    }
  };
  let cost = price();
  if (mode === "ask" && shortage(cost))
    return sheet(shortage(cost),
      "<p>"+t("読まれた順に3人まで各1 EMP。追加予算があれば4人目以降も対象です。","The first three respondents read earn 1 EMP each. Extra rewards depend on the budget.")+"</p><p>"+
      t("下書きはそのまま残ります。","Your draft will be saved.")+"</p>",
      t("答える","Answer"), () => changeMode("answer"));
  if (mode === "ask" && cost)
    return sheet(
      t("送信内容の確認", "Review question"),
      "<p>" +
        (cfg.priority?t("混雑時に順番が繰り上がったときだけ＋1 EMP。回答は保証されません。","Only pay 1 EMP extra if your question moves ahead. Replies are not guaranteed."):t("通常配信", "Standard delivery")) +
        " · " +
        e(languageName(cfg.lang)) +
        " · " +
        cfg.days +
        t("日</p><p>", "d</p><p>") +
        (cost>approvedBase?t("追加報酬の確保 "+(cost-approvedBase)+" EMP。未使用分は終了後に返還。","Reserving "+(cost-approvedBase)+" EMP for extra rewards. Unused funds are returned.")+"</p><p>":"")+
        (cfg.priority?t("送信後の残高は最低 ", "Minimum remaining balance: "):t("送信後の残高 ", "Remaining balance: "))+compactEmp(data.balance-cost*1e6)+"</p>",
      t("送信", "Send") + " · " + (cfg.priority||spendLimit?t("最大","Up to "):"")+cost+" EMP",
      send,
    );
  try {
    await send();
  } catch (err) {
    notice(err.message);
  }
};
if(document.body.hasAttribute("data-guest"))restoreText("");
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
  const epoch = networkEpoch;
  // A write or a foreground refresh already owns the connection. Recheck
  // readiness locally instead of falling into the five-second quiet interval.
  if (recovering || (data && !document.hidden && (busy || syncing))) {
    setTimeout(loop, 250);
    return;
  }
  if (!navigator.onLine || (data && document.hidden)) {
    setTimeout(loop, 1000);
    return;
  }
  // No timer pushes out an outstanding question or a timed offer. In
  // particular keep D1's responder lease fresh even with a live subscription.
  if(data && !data.pressure && !offline && !active && !sideRoot && !shortId &&
     !data.prompts.length && !data.replies.length && streamSocket?.readyState===1){
    const age=Date.now()-streamSocket.checked;
    const limit=streamSocket.idleLease
      ? (mode==="answer" ? streamSocket.idleLease : 4*streamSocket.idleLease)
      : mode==="answer" ? 5000 : 0;
    if(age<limit){
      setTimeout(loop,Math.min(500,limit-age));
      return;
    }
  }
  // Local hints can miss other isolates. Keep polling before the first
  // answer, during typing, and on a bounded timer for all other states.
  if(streamSocket?.localHint && streamSocket.readyState===1 && data && !offline &&
     !data.pressure && !sideRoot && !data.prompts.some(p=>p.opinion)){
    const age=Date.now()-streamSocket.checked;
    const waiting=data.prompts.some(p=>p.mine&&!p.closed&&!p.covered&&p.expires>serverSeconds());
    const typing=mode==="answer"&&shortId&&shortText.value.trim()&&performance.now()-quickAt<30000;
    const due=data.prompts.some(p=>p.extraUntil&&p.extraUntil<=serverSeconds()&&p.extraUntil>serverSeconds()-age/1000);
    const answered=mode==="answer" && data.replies.some(r=>r.mine && recentReply(r,15));
    // Give a quick submit a chance to consume the draft before sending a typing lease.
    const freshDraft=typing && quickAt>sentPulse && performance.now()-quickAt>=200;
    // Delivery hints interrupt this fallback. Don't refetch the whole inbox
    // on every timer tick while the user is reading their own submission.
    const next=waiting?2000:freshDraft?3000:answered || typing || (mode==="answer" && shortId)?8000:mode==="answer"?5000:8000;
    if(!due&&age<next){
      setTimeout(loop,250);return;
    }
  }
  // Assignment events interrupt this local wait via dirty. Retain the
  // five-second routing pulse for leases, refill and missed notifications.
  if(mode==="answer" && streamSocket?.inbox && streamSocket.readyState===1 &&
     !offline && !data?.pressure && !(shortId && shortText.value.trim() && performance.now()-quickAt<30000) &&
     !(active && !data?.replies.some(r=>r.p===active && r.mine) && performance.now()-lastWork<30000) &&
     !data?.prompts.some(p=>p.opinion || p.extraUntil) &&
     Date.now()-streamSocket.checked<5000){
    setTimeout(loop,250);
    return;
  }
  // D1 fallback stays below the 45s lease. Cluster sockets use separate liveness.
  if(typeof streamSocket!=="undefined" && streamSocket?.push && streamSocket.readyState===1 &&
     !offline && !data?.pressure && !shortId &&
     !(mode==="answer" && active && !data?.replies.some(r=>r.p===active && r.mine) && performance.now()-lastWork<30000) &&
     !data?.prompts.some(p=>p.opinion || p.extraUntil) &&
     Date.now()-streamSocket.checked<(streamSocket.presence?300000:30000)){
    setTimeout(loop,500);
    return;
  }
  // Push wakes sync immediately. Recheck timed offers at their deadline,
  // even if no other notification arrives. Preserve short typing leases.
  if(streamSocket?.readyState===1 && Date.now()-streamSocket.queueNotice<45000 &&
     !offline && !data?.pressure && !recovering && !data?.prompts.some(p=>p.opinion)){
    const age=Date.now()-streamSocket.checked;
    const unresolved=id=>id && !data.replies.some(r=>r.p===id && r.mine);
    // A paused draft cannot produce a new composing lease. Input after
    // the last pulse restores the fast cadence on the next local tick.
    const typing=(shortId && shortText.value.trim() && quickAt>sentPulse && performance.now()-quickAt>=200) ||
      (mode==="answer" && unresolved(active) && touched>sentPulse && performance.now()-touched>=200);
    // Push remains immediate. After an accepted answer there is no draft
    // lease to renew. Keep a reconciliation tick below the presence timeout.
    const settled=mode==="answer" && !shortId && !typing && !sideRoot &&
      data.replies.some(r=>r.mine) && !data.prompts.some(p=>!p.mine && !p.closed && unresolved(p.id));
    const now=serverSeconds();
    const due=data?.prompts.some(p=>!p.mine && p.extraUntil && p.extraUntil<=now &&
      p.extraUntil>now-age/1000 && !data.replies.some(r=>r.p===p.id && r.mine));
    if(!due && age<(typing?4000:settled?20000:10000)){
      setTimeout(loop,250);
      return;
    }
  }
  // Do not repeat a successful recovery sync on the next loop tick.
  const canWait=streamSocket?.readyState===0 && streamSocket.recovery?.active===active &&
    !data?.pressure && mode==="ask" && Date.now()<normalCadenceAt;
  if (!canWait && Date.now() - catchupAt < 1900 && !offline) {
    setTimeout(loop, 250);
    return;
  }
  const started = performance.now();
  if (
    data?.pressure !== 3 ||
    new Date().toISOString().slice(0, 7) !== blockedMonth
  )
    await sync();
  // Budget round trips inside each interval, including the opening window.
  // Responders return to the normal cadence after their own send settles.
  const recentAnswer =
    mode === "answer" &&
    active &&
    data?.replies.some(
      (r) => r.p === active && r.mine && recentReply(r,5),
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
  // Preserve the previous HTTP polling budget during the former cooldown.
  const fastTicks = Date.now() >= normalCadenceAt;
  const opening = fastTicks && bridgeOpening(
    streamSocket,
    performance.now(),
    (pendingQuestion || !!sideRoot) && !document.hidden,
    !data || offline || data?.pressure,
  );
  const urgent =
    opening ||
    (fastTicks && waiting && streamSocket?.readyState === 1 && !data?.pressure);
  const justAnswered =
    mode === "ask" &&
    active &&
    data?.replies.some(
      (r) => !r.mine && r.p === active && recentReply(r,90),
    );
  // Once the missed reply is visible, ease off until the former fast
  // follow-up window ends. New unanswered prompts retain the waiting cadence.
  const caughtUp = justAnswered && !waiting && !sideRoot &&
    Date.now() < normalCadenceAt + 30000 && !offline;
  // A slow upgrade can leave HTTPS as the only transport for several
  // seconds. Budget the first checks from the successful catch-up, not
  // the start of the handshake. Never accelerate under pressure.
  const recoveryAge = Date.now() - catchupAt;
  let followDelay = 7500;
  if (caughtUp && catchupAt && recoveryAge >= 0 && !data?.pressure &&
      data.prompts.some(p => p.id === active && !p.closed && p.expires > serverSeconds())) {
    const received = data.replies.filter(r => !r.mine && r.p === active).length;
    const live = streamSocket?.readyState === 1;
    const elapsed = performance.now() - started;
    if (received < 3 && recoveryAge < 8500)
      followDelay = canWait && streamSocket?.readyState===0 ? 100 : Math.max(400, (live ? 1500 : 2300) - elapsed);
    else if (received >= 3) followDelay = 14000;
    else if (live) followDelay = 10500;
  }
  // Only fast WebSocket follow-ups use this shorter interval.
  const followCadence = data?.replies.some(
    r => !r.mine && r.p === active && recentReply(r,8),
  ) ? 900 : 1350;
  const interval = caughtUp ? followDelay :
    waiting && !document.hidden && data
      ? Math.max(
          urgent ? 300 : 750,
          (urgent
            ? 1000
            : fastTicks && mode === "ask" && streamSocket?.readyState === 1
              ? 1600
              : 2200) -
            (performance.now() - started),
        )
      : fastTicks && justAnswered &&
          streamSocket?.readyState === 1 &&
          !data?.pressure
        ? Math.max(300, followCadence - (performance.now() - started))
        : 5000;
  const slow =
    waiting || streamSocket?.readyState === 1
      ? 0
      : data?.pressure === 2
        ? 15000
        : data?.pressure === 1
          ? 7000
          : 0;
  const quiet = data && mode === "ask" && !active && !waiting;
  if (!quiet) quietSince = 0;
  else if (!quietSince) quietSince = Date.now();
  const delay = retryReadAt>Date.now() ? Math.max(50,retryReadAt-Date.now()) : offline
    ? navigator.onLine ? Math.min(12000,1500*2**Math.min(3,Math.max(0,connectionFailures-1))) : 30000
    : quiet
      ? Date.now() - quietSince >= 60000
        ? 120000
        : 30000
      : Math.max(slow, interval);
  if (quiet || slow || offline) recordLimit(offline ? "app-retry-delay" : quiet ? "app-quiet" : "app-pressure-delay",delay);
  const original = active,
    originalMode = mode,
    awaitingOpen = (waiting || (caughtUp && recoveryAge < 8500 && followDelay < 7500)) &&
      streamSocket?.readyState === 0,
    since = Date.now();
  function tick() {
    const late = Date.now()-since-delay;
    if(late>1500) recordLimit("timer-late",late);
    // Interrupt stale offline/quiet timers without starting a second loop.
    if (epoch !== networkEpoch) return loop();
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
window.addEventListener("offline", () => {
  if (!data) return;
  networkEpoch++;
  lostNetwork = true;
  offline = true;
  retryLive = Math.max(retryLive, Date.now() + 60000);
  stopLive();
  $("#note").textContent = t("オフラインです。下書きはこの画面に残ります。", "Offline. Your draft stays here.");
});
window.addEventListener("online", resumeConnection);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (data || offline)) resumeConnection();
});
// Consent is local to this device. No plaintext peer history is returned.
function replicaStore(account,value){
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open("ne3xs_emp_v1",1);
    r.onupgradeneeded=()=>r.result.createObjectStore("copies");
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>{
      const db=r.result,tx=db.transaction("copies",value===undefined?"readonly":"readwrite");
      const store=tx.objectStore("copies");
      const req=value===undefined?store.get(account):value===null?store.delete(account):store.put(value,account);
      tx.oncomplete=()=>{db.close();resolve(req.result)};
      tx.onabort=()=>{db.close();reject(tx.error)};
    };
  });
}
async function replicaHash(box){
  const h=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(box));
  return Array.from(new Uint8Array(h),x=>x.toString(16).padStart(2,"0")).join("");
}
// Scheduling hints only. These values never authorize spending or sanctions.
const auditStates=new Map();
function auditState(account){
  if(!auditStates.has(account))auditStates.set(account,{
    last:null,events:0,score:0,fingerprint:null,peerHashes:new Map()
  });
  return auditStates.get(account);
}
async function localFingerprint(record){
  if(!record)return null;
  return replicaHash(JSON.stringify([record.seq,record.digest,record.box,record.copies]));
}
function raiseAudit(state){
  state.score=2;
}
async function expandReplica(res,old){
  async function apply(patch,prior){
    const box=patch.box ?? ((prior?.box??"")+(patch.append??""));
    if(!box || await replicaHash(box)!==patch.checksum)throw Error("CHECKSUM");
    return box;
  }
  const box=await apply(res,old);
  const copies=await Promise.all(res.copies.map(async patch=>{
    if(Number.isInteger(patch)){
      const saved=old?.copies[patch];
      if(!saved?.box)throw Error("CHECKSUM");
      return saved;
    }
    const prior=old?.copies.find(x=>x.slot===patch.slot);
    return {slot:patch.slot,box:await apply(patch,prior)};
  }));
  delete res.append;
  return {...res,box,copies};
}
let replicaBusy=false;
async function replicaSync(account,enabled,join=false){
  if(replicaBusy||!account||account!==scope)throw Error();
  clearTimeout(replicaExpiry);
  replicaBusy=true;
  try{
    const old=enabled?await replicaStore(account):null;
    const checks=await Promise.all((old?.copies||[]).map(async x=>({slot:x.slot,size:x.box.length,digest:await replicaHash(x.box)})));
    const state=auditState(account);
    const damagedPeer=checks.some(c=>state.peerHashes.has(c.slot) &&
      state.peerHashes.get(c.slot)!==c.digest);
    const payload={enabled,account,checks,join,delta:true};
    if(old?.box && old.box.length<=1900000 && Number.isInteger(old.seq) && old.seq>=0)
      payload.own={seq:old.seq,digest:await replicaHash(old.box),size:old.box.length};
    let res=await api("emp/replica",payload);
    const repair=old?.copies.find(c=>res.requests?.includes(c.slot));
    if(repair)res=await api("emp/replica",{...payload,join:false,repair});
    if(res.requests?.length)return t("保管データの復旧待ち","Waiting for replica recovery");
    if(res.off){
      auditStates.delete(account);
      localStorage.removeItem("replica:"+account);
      await replicaStore(account,null);
      return t("この端末で停止しました","Stopped on this device");
    }
    if(res.delta){
      try{res=await expandReplica(res,old)}
      catch{raiseAudit(state);return t("同期保留。控えの照合失敗","Sync paused. Copy mismatch.")}
    }
    state.last=Date.now();
    state.events=0;
    if(res.warning==="LEDGER_GAP" || res.warning==="RELAY_DAMAGE") raiseAudit(state);
    const invalidCopy=!res.warning && await replicaHash(res.box)!==res.checksum;
    if(invalidCopy)raiseAudit(state);
    if(res.warning||invalidCopy)
      return t("同期保留。既存の控えを維持しました。","Sync paused. Previous copy retained.")+" "+(res.warning||"CHECKSUM");
    if(old && (old.seq>res.seq || (old.seq===res.seq&&old.digest!==res.digest))){
      raiseAudit(state);
      state.lastAttempt=await localFingerprint(old);
      return t("履歴が一致しません。同期保留。","History mismatch. Sync paused.");
    }
    const repaired=old && old.seq===res.seq && await replicaHash(old.box)!==res.checksum;
    await replicaStore(account,res);
    state.lastAttempt=undefined;
    state.fingerprint=await localFingerprint(res);
    state.peerHashes=new Map(await Promise.all(res.copies.map(async c=>[c.slot,await replicaHash(c.box)])));
    if(repaired || damagedPeer) raiseAudit(state);
    else state.score=Math.max(0,state.score-1);
    localStorage.setItem("replica:"+account,"on");
    showReplicaCount(account,res.ttl);
    return (repaired?t("控えを修復。","Copy repaired. "):"")+t("直近60秒の照合 ","Verified in last 60s ")+res.confirmed+"/3";
  }finally{replicaBusy=false}
}
function replicaEnabled(account) {
  try { return localStorage.getItem("replica:"+account)==="on"; } catch { return false; }
}
function replicaSettings(parent,account){
  const area=document.createElement("details");
  const summary=document.createElement("summary"),note=document.createElement("p"),status=document.createElement("p");
  summary.textContent=t("EMP 相互保管（試験版）","EMP mutual storage (pilot)");
  note.textContent=t("参加するとこの端末に他の人の暗号化履歴を最大6件保存し、自分の暗号化履歴を最大3人に預けます。停止後も他端末には次の同期まで残ります。","Store up to six encrypted histories and share yours with up to three volunteers. Remote copies remain until their next sync.");
  status.setAttribute("role","status");
  status.id="replica-status";
  status.dataset.account=account;
  if(replicaEnabled(account)){
    status.textContent=t("照合待ち","Pending verification");
    area.addEventListener("toggle",()=>{if(area.open)queueReplicaAudit(true)});
  }
  area.append(summary,note,status);
  for(const enable of [true,false]){
    const button=document.createElement("button");
    button.type="button";
    button.textContent=enable?t("同意して同期","Agree and sync"):t("参加停止・端末の控えを削除","Leave and remove local copies");
    button.onclick=async()=>{
      try{status.textContent=await replicaSync(account,enable,true)}
      catch{status.textContent=t("同期できません。再試行してください。","Sync unavailable. Retry.")}
    };
    area.append(button);
  }
  parent.append(area);
}
let replicaExpiry, replicaEvent;
function replicaStatus(account,msg){
  const el=document.getElementById("replica-status");
  if(el && scope===account && el.dataset.account===account) el.textContent=msg;
}
// Local countdown only. Expiration must not cause polling.
function showReplicaCount(account,ttl){
  const start=Date.now();
  function expire(){
    const remaining=ttl.map(x=>x*1000-(Date.now()-start)).filter(x=>x>0);
    replicaStatus(account,t("直近60秒の照合 ","Verified in last 60s ")+remaining.length+"/3");
    if(remaining.length) replicaExpiry=setTimeout(expire,Math.min(...remaining)+1);
  }
  expire();
}
let scheduledAccount,forceAudit=false;
function queueReplicaAudit(force=false){
  const account=scope;
  if(!data || !account || !replicaEnabled(account))return;
  if(!navigator.onLine)return;
  if(scheduledAccount!==account){
    clearTimeout(replicaEvent);
    replicaEvent=null;
    scheduledAccount=account;
    forceAudit=false;
  }
  forceAudit ||= force===true;
  if(document.hidden || replicaEvent!=null)return;
  replicaEvent=setTimeout(async()=>{
    replicaEvent=null;
    if(scope!==account || !data || document.hidden || !navigator.onLine ||
        !replicaEnabled(account))return;
    if(replicaBusy){queueReplicaAudit();return}
    const forced=forceAudit;
    forceAudit=false;
    try{
      const state=auditState(account);
      const old=await replicaStore(account);
      const fingerprint=await localFingerprint(old);
      const changed=state.fingerprint!==fingerprint && state.lastAttempt!==fingerprint;
      const age=state.last===null ? Infinity : Date.now()-state.last;
      state.events++;
      // A local change bypasses batching. No timer ever initiates an idle audit.
      const due=state.score>0 ? age>=2000 : age>=300000 || (state.events>=8 && age>=10000);
      if(!forced && !changed && !due && age>=0)return;
      if(scope!==account || !navigator.onLine || document.hidden || replicaBusy)return;
      const msg=await replicaSync(account,true);
      if(scope!==account)return;
      replicaStatus(account,msg);
      if(/GAP|DAMAGE|LIMIT|保留|paused|復旧待ち|Waiting for replica|修復|repaired/.test(msg)) notice(msg);
    }catch{
      replicaStatus(account,t("照合待ち","Pending verification"));
    }
  },300);
}
window.addEventListener("online",()=>queueReplicaAudit(true));
window.addEventListener("pageshow",()=>queueReplicaAudit());
document.addEventListener("visibilitychange",()=>{if(!document.hidden)queueReplicaAudit()});
window.addEventListener("offline",()=>{
  clearTimeout(replicaExpiry);
  replicaStatus(scope,t("オフライン・照合待ち","Offline · pending verification"));
});
