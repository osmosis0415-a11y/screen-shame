"use strict";
/* Everything lives on this device: settings in localStorage, recordings and videos in IndexedDB. */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const LEVELS = {1: "Warning", 2: "Detention", 3: "Parents called"};
const WHEN = {1: "when you reach your limit", 2: "at 1.5 times your limit", 3: "at twice your limit"};
const WHOLE = "Whole phone";

const defaults = () => ({
  name: "", limit: 180, voice: "", tab: "today", level: 1,
  apps: {Instagram: 45, YouTube: 60, WhatsApp: 0},
  days: {}, timer: null,
  shame: {
    1: {emoji: true, emojis: "👀 🙄 📱", audio: true, src: "voice", video: false, lines:
`{name}, {time} on your phone today. The limit was {limit}.
Your charger works harder than you do, {name}.
{app} says thank you for your service. Nobody else does.`},
    2: {emoji: true, emojis: "🤡 😬 🫵 📵", audio: true, src: "voice", video: false, lines:
`{name}. {time}. You set the limit yourself and still lost.
{over} over the limit. That was a whole chapter, {name}.
Your thumb has done more cardio than the rest of you today.`},
    3: {emoji: true, emojis: "🤡 💀 🚨 🗑️ 🫵", audio: true, src: "voice", video: false, lines:
`{time}, {name}. Double your limit. Even the algorithm is worried.
Everyone, look at {name}. {time} today, and nothing to show for it.
{name}, the phone needs a break from you. Put it down. Now.`}
  }
});
let S = load();
function load() {
  const d = defaults();
  try {
    const s = JSON.parse(localStorage.getItem("shame") || "{}");
    const out = {...d, ...s, shame: {}};
    for (const l of [1, 2, 3]) out.shame[l] = {...d.shame[l], ...(s.shame || {})[l]};
    return out;
  } catch { return d; }
}
function save() {
  const keys = Object.keys(S.days).sort();
  while (keys.length > 60) delete S.days[keys.shift()];
  try { localStorage.setItem("shame", JSON.stringify(S)); } catch { toast("This browser is blocking storage, so nothing will be saved"); }
}

/* ---------- media store ---------- */
let dbp;
const db = () => dbp || (dbp = new Promise((ok, no) => {
  const r = indexedDB.open("shame", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("media");
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { dbp = null; no(r.error); };
}));
async function media(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction("media", mode), q = fn(t.objectStore("media"));
    t.oncomplete = () => ok(q.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}
// Stored as raw bytes, because some Safari versions lose Blobs in IndexedDB.
async function putMedia(key, blob, name) {
  const buf = await blob.arrayBuffer();
  await media("readwrite", s => s.put({buf, type: blob.type, name}, key));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
const getMedia = key => media("readonly", s => s.get(key)).catch(() => null);
const delMedia = key => media("readwrite", s => s.delete(key));

/* ---------- time ---------- */
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fmt = m => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m`; };
const spoken = m => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60, p = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`; return [h && p(h, "hour"), (r || !h) && p(r, "minute")].filter(Boolean).join(" and "); };
const day = (k = dayKey()) => S.days[k] || {total: 0, apps: {}, caught: {}, done: 0};
const editDay = () => S.days[dayKey()] || (S.days[dayKey()] = day());
const total = d => Math.max(d.total || 0, Object.values(d.apps).reduce((a, b) => a + b, 0));
const step = r => r >= 2 ? 3 : r >= 1.5 ? 2 : r >= 1 ? 1 : 0;

function verdict() {
  const d = day(), t = total(d);
  let best = {level: S.limit ? step(t / S.limit) : 0, app: "Your phone", time: t, limit: S.limit};
  for (const [a, m] of Object.entries(d.apps)) {
    const lim = S.apps[a];
    if (lim && step(m / lim) > best.level) best = {level: step(m / lim), app: a, time: m, limit: lim};
  }
  if (best.app === "Your phone") {
    const top = Object.entries(d.apps).sort((a, b) => b[1] - a[1])[0];
    if (top) best.app = top[0];
  }
  return best;
}
function findTimes(text) {
  const re = /(\d{1,2})\s*(?:hours?|hrs?|h)(?![a-z])[.,]?\s*(?:(?:and\s*)?(\d{1,2})\s*(?:minutes?|mins?|m)(?![a-z]))?|(\d{1,3})\s*(?:minutes?|mins?|m)(?![a-z])/gi;
  const out = [];
  for (const line of text.split("\n")) for (const m of line.matchAll(re)) {
    const v = m[3] ? +m[3] : +m[1] * 60 + +(m[2] || 0);
    if (v > 0 && v <= 1440 && !out.some(o => o.v === v)) out.push({v, line: line.trim().slice(0, 40)});
  }
  return out.slice(0, 8);
}

/* ---------- shame ---------- */
let stopShame = () => {};
function fill(line, v, talk) {
  const f = talk ? spoken : fmt;
  const map = {name: S.name || "you there", time: f(v.time), limit: f(v.limit), over: f(Math.max(0, v.time - v.limit)), app: v.app};
  return line.replace(/\{(name|time|limit|over|app)\}/g, (_, k) => map[k]);
}
async function shame(level, v, text) {
  stopShame();
  const c = S.shame[level], stage = $("#stage"), urls = [];
  const lines = c.lines.split("\n").map(s => s.trim()).filter(Boolean);
  const line = text || lines[Math.floor(Math.random() * lines.length)] || "{time}, {name}.";
  let audio, live = true;
  stopShame = () => {
    live = false; stopShame = () => {};
    if (audio) audio.pause();
    const vid = $("video", stage); if (vid) vid.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    urls.forEach(u => URL.revokeObjectURL(u));
    stage.hidden = true; stage.innerHTML = "";
  };
  const useVoice = c.audio && c.src === "voice" && window.speechSynthesis;
  // Speech and playback must begin inside the tap, before anything is awaited.
  if (useVoice) {
    const u = new SpeechSynthesisUtterance(fill(line, v, true));
    const vo = speechSynthesis.getVoices().find(x => x.voiceURI === S.voice);
    if (vo) { u.voice = vo; u.lang = vo.lang; }
    u.rate = .95; u.pitch = level === 3 ? .7 : .9;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } else if (c.audio && c.src === "file") { audio = new Audio(); audio.loop = level === 3; }

  stage.className = "l" + level;
  stage.innerHTML = `<div class="stamp">${LEVELS[level]}</div><p class="say">${esc(fill(line, v))}</p><button class="btn">I'm putting it down</button>`;
  stage.hidden = false;
  $(".btn", stage).onclick = () => stopShame();
  $(".btn", stage).focus({preventScroll: true});
  if (c.emoji) storm(stage, c.emojis, 12 + level * 10);

  const [a, vi] = await Promise.all([audio ? getMedia("a" + level) : null, c.video ? getMedia("v" + level) : null]);
  if (!live) return;
  const url = m => { const u = URL.createObjectURL(new Blob([m.buf], {type: m.type})); urls.push(u); return u; };
  const retry = el => el.play().catch(() => {
    if (!live || $(".retry", stage)) return;
    const b = document.createElement("button");
    b.className = "btn retry"; b.style.marginBottom = "10px"; b.textContent = "Play it, I can take it";
    b.onclick = () => { b.remove(); if (audio && audio.src) audio.play().catch(() => {}); const x = $("video", stage); if (x) x.play().catch(() => {}); };
    stage.insertBefore(b, stage.lastElementChild);
  });
  if (vi) {
    const el = document.createElement("video");
    el.playsInline = true; el.setAttribute("playsinline", ""); el.loop = true;
    el.muted = !!(useVoice || a); el.src = url(vi);
    stage.classList.add("vid"); stage.prepend(el); retry(el);
  }
  if (a) { audio.src = url(a); retry(audio); }
}
function split(s) {
  s = s.replace(/\s+/g, "");
  return window.Intl && Intl.Segmenter ? [...new Intl.Segmenter().segment(s)].map(x => x.segment) : Array.from(s);
}
function storm(stage, set, n) {
  const list = split(set); if (!list.length) return;
  for (let i = 0; i < n; i++) {
    const e = document.createElement("span");
    e.className = "em"; e.setAttribute("aria-hidden", "true"); e.textContent = list[i % list.length];
    const dur = 2.6 + Math.random() * 3;
    e.style.cssText = `left:${Math.random() * 92}%;font-size:${30 + Math.random() * 40}px;animation-duration:${dur}s;animation-delay:-${Math.random() * dur}s;--r:${Math.random() * 500 - 250}deg;--t:${Math.random() * 90}%`;
    stage.append(e);
  }
}
/* Shame only when a new level is reached, so logging five minutes is not punished five times. */
function judge() {
  const v = verdict(), d = editDay();
  const worse = v.level > (d.done || 0);
  d.done = v.level; save(); render();
  if (worse) shame(v.level, v);
}

/* ---------- views ---------- */
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 3200); }
let tick;
function render() {
  clearInterval(tick);
  document.querySelectorAll("#tabs button").forEach(b => b.dataset.tab === S.tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  ({today: viewToday, shaming: viewShaming, setup: viewSetup}[S.tab] || viewToday)();
}
function viewToday() {
  const d = day(), t = total(d), v = verdict(), who = esc(S.name || "This student");
  const caught = Object.values(d.caught).reduce((a, b) => a + b, 0);
  let remark;
  if (!t && !caught) remark = `${who} has not confessed any screen time today. Suspicious.`;
  else if (!t) remark = `${who} was caught on the phone ${caught === 1 ? "once" : caught + " times"} today.`;
  else if (v.level) remark = `${who} spent ${fmt(t)} on the phone today. ${v.limit !== S.limit || t < S.limit ? `${esc(v.app)} alone took ${fmt(v.time)}, limit ${fmt(v.limit)}.` : `The limit was ${fmt(S.limit)}.`}`;
  else remark = `${who} spent ${fmt(t)} on the phone today. ${fmt(S.limit - t)} left before we have a problem.`;
  const names = [...new Set([...Object.keys(d.apps), ...Object.keys(d.caught)])];
  const days = [...Array(7)].map((_, i) => { const x = new Date(); x.setDate(x.getDate() - 6 + i); return x; });
  const max = Math.max(S.limit * 1.2, ...days.map(x => total(day(dayKey(x)))), 1);
  $("#view").innerHTML = `
  <h1>${new Date().toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"})}</h1>
  <div class="remark ${v.level ? "over" : ""}">${remark}${v.level ? `<span class="stamp">${LEVELS[v.level]}</span>` : t ? `<span class="stamp ok">Behaving</span>` : ""}</div>
  <div style="margin-top:18px"><button class="btn red wide" id="now">Shame me now</button></div>
  <h2>Confess screen time</h2>
  ${S.timer ? `<p>You've been on <b>${esc(S.timer.app)}</b> for <b id="el"></b>.</p><div class="row"><button class="btn main" id="stop">Stop and log it</button><button class="btn" id="drop">Discard</button></div>`
  : `<div class="row"><button class="btn main" id="add">Type it in</button><button class="btn" id="shot">Read a screenshot</button><button class="btn" id="go">Start a timer</button></div>`}
  <input type="file" id="shotf" accept="image/*" hidden>
  ${names.length ? `<h2>Today by app</h2><ul class="list">${names.map(a => {
    const m = d.apps[a] || 0, lim = S.apps[a], c = d.caught[a];
    return `<li><span class="n">${esc(a)}${c ? ` <span class="soft">caught ${c}×</span>` : ""}</span><span class="num ${lim && m >= lim ? "late" : ""}">${m ? fmt(m) : ""}${m && lim ? ` of ${fmt(lim)}` : ""}</span><button class="link" data-rm="${esc(a)}" aria-label="Remove ${esc(a)}">Remove</button></li>`; }).join("")}</ul>` : ""}
  ${d.total ? `<p style="margin-top:10px">Whole phone set to ${fmt(d.total)}. <button class="link" id="rmt">Remove</button></p>` : ""}
  <h2>This week</h2>
  <div class="week">${days.map(x => { const m = total(day(dayKey(x))); return `<span>${x.toLocaleDateString(undefined, {weekday: "short"})}</span><span class="bar ${m >= S.limit ? "late" : ""}"><i style="width:${m / max * 100}%"></i><b style="left:${S.limit / max * 100}%"></b></span><span>${m ? fmt(m) : "–"}</span>`; }).join("")}</div>
  <p class="soft" style="margin-top:8px">The black line is your ${fmt(S.limit)} limit.</p>`;
  $("#now").onclick = () => shame(v.level || 1, v);
  if (S.timer) {
    const upd = () => { const s = Math.max(0, Math.floor((Date.now() - S.timer.start) / 1000)); $("#el").textContent = s < 60 ? s + "s" : fmt(Math.floor(s / 60)); };
    upd(); tick = setInterval(upd, 1000);
    $("#stop").onclick = () => addSheet({app: S.timer.app, mins: Math.max(1, Math.round((Date.now() - S.timer.start) / 60000)), timer: true});
    $("#drop").onclick = () => { S.timer = null; save(); render(); };
  } else {
    $("#add").onclick = () => addSheet({});
    $("#go").onclick = timerSheet;
    $("#shot").onclick = () => $("#shotf").click();
    $("#shotf").onchange = e => e.target.files[0] && readShot(e.target.files[0]);
  }
  document.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { const x = editDay(); delete x.apps[b.dataset.rm]; delete x.caught[b.dataset.rm]; x.done = verdict().level; save(); render(); });
  if ($("#rmt")) $("#rmt").onclick = () => { const x = editDay(); x.total = 0; x.done = verdict().level; save(); render(); };
}

function openSheet(html) {
  const s = $("#sheet"); s.innerHTML = html;
  if (!s.open) s.showModal();
  s.querySelectorAll("[data-close]").forEach(b => b.onclick = () => s.close());
  return s;
}
const appOpts = (sel, whole) => `${whole ? `<option>${WHOLE}</option>` : ""}${Object.keys(S.apps).map(a => `<option ${a === sel ? "selected" : ""}>${esc(a)}</option>`).join("")}<option value="+">Another app…</option>`;
function appPicker(s) {
  const upd = () => { $("#new", s).hidden = $("#app", s).value !== "+"; };
  $("#app", s).addEventListener("change", upd); upd();
  return () => {
    let a = $("#app", s).value;
    if (a === "+") { a = $("#new", s).value.trim().slice(0, 30); if (!a) { toast("Type the app's name"); return null; } if (!(a in S.apps)) S.apps[a] = 0; }
    return a;
  };
}
const newApp = `<input type="text" id="new" placeholder="App name" aria-label="App name" maxlength="30" hidden style="margin-top:8px">`;
function addSheet({app, mins = 0, timer, found}) {
  const s = openSheet(`<h2>${found ? "Which one is right?" : "How long was it?"}</h2>
  ${found ? (found.length ? `<div class="row">${found.map(f => `<button class="btn" data-v="${f.v}">${fmt(f.v)}</button>`).join("")}</div>` : `<p>No time was readable in that picture. Type it in instead.</p>`) : ""}
  <label class="f" for="app">Where</label><select id="app">${appOpts(app, !timer)}</select>${newApp}
  <div class="hm"><div><label class="f" for="h">Hours</label><input type="number" id="h" inputmode="numeric" min="0" max="24"></div><div><label class="f" for="m">Minutes</label><input type="number" id="m" inputmode="numeric" min="0" max="59"></div></div>
  <p class="soft" id="how" style="margin-top:8px"></p>
  <div class="row"><button class="btn main" id="ok">Confess</button><button class="btn" data-close>Cancel</button></div>`);
  const set = v => { $("#h", s).value = Math.floor(v / 60) || ""; $("#m", s).value = v % 60 || ""; };
  if (mins) set(mins);
  if (found && found.length) set(found[0].v);
  s.querySelectorAll("[data-v]").forEach(b => b.onclick = () => set(+b.dataset.v));
  const pick = appPicker(s);
  const how = () => { $("#how", s).textContent = $("#app", s).value === WHOLE ? "This replaces today's whole-phone total." : "This is added to the app's time today."; };
  $("#app", s).addEventListener("change", how); how();
  $("#ok", s).onclick = () => {
    const v = (+$("#h", s).value || 0) * 60 + (+$("#m", s).value || 0);
    if (!(v > 0 && v <= 1440)) return toast("Enter a time between 1 minute and 24 hours");
    const a = pick(); if (!a) return;
    const d = editDay();
    if (a === WHOLE) d.total = v; else d.apps[a] = Math.min(1440, (d.apps[a] || 0) + v);
    if (timer) S.timer = null;
    s.close(); judge();
  };
}
function timerSheet() {
  const s = openSheet(`<h2>What are you about to open?</h2><select id="app" aria-label="App">${appOpts()}</select>${newApp}
  <p class="soft" style="margin-top:10px">Start it, go scroll, then come back here and stop it. It keeps counting while this app is closed.</p>
  <div class="row"><button class="btn main" id="ok">Start timer</button><button class="btn" data-close>Cancel</button></div>`);
  const pick = appPicker(s);
  $("#ok", s).onclick = () => { const a = pick(); if (!a) return; S.timer = {app: a, start: Date.now()}; save(); s.close(); render(); };
}
let ocr;
async function readShot(file) {
  openSheet(`<h2>Reading your screenshot</h2><p>This takes a few seconds. The first time needs internet to fetch the text reader. The picture stays on your phone.</p><button class="btn" data-close>Cancel</button>`);
  try {
    if (!window.Tesseract) await (ocr = ocr || new Promise((ok, no) => {
      const x = document.createElement("script"); x.src = "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js";
      x.onload = ok; x.onerror = () => { ocr = null; x.remove(); no(new Error("offline")); }; document.head.append(x);
    }));
    const w = await Tesseract.createWorker("eng");
    let text; try { text = (await w.recognize(file)).data.text; } finally { w.terminate(); }
    if ($("#sheet").open) addSheet({found: findTimes(text)});
  } catch (e) {
    console.error(e);
    if ($("#sheet").open) { addSheet({}); toast("Couldn't read the screenshot. Check your internet, or type it in."); }
  }
}

async function viewShaming() {
  const l = S.level, c = S.shame[l];
  $("#view").innerHTML = `<h1>How should you be shamed?</h1>
  <div class="seg">${[1, 2, 3].map(i => `<button data-l="${i}" aria-pressed="${i === l}">${LEVELS[i]}</button>`).join("")}</div>
  <p class="soft">${LEVELS[l]} happens ${WHEN[l]}.</p>
  <button class="btn red wide" id="try">Try this shaming</button>
  <label class="f" for="lines">What it says</label>
  <textarea id="lines" rows="7">${esc(c.lines)}</textarea>
  <p class="soft">One roast per line, picked at random. These get filled in for you: {name} {time} {limit} {over} {app}</p>
  <label class="sw"><input type="checkbox" id="audio" ${c.audio ? "checked" : ""}>Audio</label>
  <div class="opts" ${c.audio ? "" : "hidden"}>
    <select id="src" aria-label="Audio type"><option value="voice" ${c.src === "voice" ? "selected" : ""}>Phone voice reads the roast</option><option value="file" ${c.src === "file" ? "selected" : ""}>My own recording or sound</option></select>
    ${c.src === "voice" ? `<label class="f" for="voice">Voice</label><select id="voice"><option value="">Phone default</option></select>`
    : `<p id="an" style="margin:10px 0"></p><div class="row"><button class="btn" id="rec">Record</button><button class="btn" id="apick">Choose a sound</button></div><input type="file" id="af" accept="audio/*" hidden>`}
  </div>
  <label class="sw"><input type="checkbox" id="video" ${c.video ? "checked" : ""}>Video</label>
  <div class="opts" ${c.video ? "" : "hidden"}><p id="vn"></p><button class="btn" id="vpick">Choose or film a video</button><input type="file" id="vf" accept="video/*" hidden>
  <p class="soft" style="margin:8px 0 0">The video's own sound plays only when Audio is off.</p></div>
  <label class="sw"><input type="checkbox" id="emoji" ${c.emoji ? "checked" : ""}>Emoji storm</label>
  <div class="opts" ${c.emoji ? "" : "hidden"}><input type="text" id="emojis" aria-label="Emojis" value="${esc(c.emojis)}"></div>`;
  document.querySelectorAll("[data-l]").forEach(b => b.onclick = () => { stopRec(); S.level = +b.dataset.l; save(); render(); });
  $("#try").onclick = () => { const f = {1: 1, 2: 1.6, 3: 2.2}[l]; shame(l, {app: Object.keys(S.apps)[0] || "Your phone", time: S.limit * f, limit: S.limit}); };
  $("#lines").oninput = e => { c.lines = e.target.value; save(); };
  $("#emojis").oninput = e => { c.emojis = e.target.value; save(); };
  for (const k of ["audio", "video", "emoji"]) $("#" + k).onchange = e => { stopRec(); c[k] = e.target.checked; save(); render(); };
  $("#src").onchange = e => { stopRec(); c.src = e.target.value; save(); render(); };
  const vs = $("#voice");
  if (vs && window.speechSynthesis) {
    const fillV = () => { if (!vs.isConnected) return; vs.innerHTML = `<option value="">Phone default</option>` + speechSynthesis.getVoices().map(x => `<option value="${esc(x.voiceURI)}" ${x.voiceURI === S.voice ? "selected" : ""}>${esc(x.name)} (${esc(x.lang)})</option>`).join(""); };
    fillV(); speechSynthesis.onvoiceschanged = fillV;
    vs.onchange = () => { S.voice = vs.value; save(); };
  }
  $("#vpick").onclick = () => $("#vf").click();
  $("#vf").onchange = e => keep("v" + l, e.target.files[0], 80);
  if ($("#rec")) {
    $("#apick").onclick = () => $("#af").click();
    $("#af").onchange = e => keep("a" + l, e.target.files[0], 25);
    $("#rec").onclick = () => record("a" + l);
    showName($("#an"), "a" + l, "No sound chosen yet, so this level will be silent.");
  }
  showName($("#vn"), "v" + l, "No video chosen yet.");
}
async function showName(el, key, none) {
  const m = await getMedia(key); if (!el.isConnected) return;
  el.textContent = m ? m.name + " " : none;
  if (m) { const b = document.createElement("button"); b.className = "link"; b.textContent = "Delete"; b.onclick = async () => { await delMedia(key); render(); }; el.append(b); }
}
async function keep(key, file, mb) {
  if (!file) return;
  if (file.size > mb * 1048576) return toast(`That file is over ${mb} MB. Pick a shorter one.`);
  try { await putMedia(key, file, file.name || "Clip"); toast("Saved"); }
  catch { toast("Couldn't save it. Your phone may be low on space."); }
  render();
}
let rec;
function stopRec(discard = true) { if (rec) { rec.discard = discard; rec.mr.stop(); rec = null; } }
async function record(key) {
  if (rec) return stopRec(false);
  if (!navigator.mediaDevices || !window.MediaRecorder) return toast("Recording isn't available here. Choose a sound file instead.");
  let st; try { st = await navigator.mediaDevices.getUserMedia({audio: true}); } catch { return toast("Allow the microphone to record your own shaming"); }
  if (!$("#rec")) return st.getTracks().forEach(t => t.stop());
  const mr = new MediaRecorder(st), parts = [], me = rec = {mr, discard: false};
  mr.ondataavailable = e => parts.push(e.data);
  mr.onstop = () => { st.getTracks().forEach(t => t.stop()); if (!me.discard) keep(key, new File(parts, "My recording", {type: mr.mimeType}), 25); };
  mr.start(); $("#rec").textContent = "Stop recording"; $("#rec").classList.add("red");
  setTimeout(() => { if (rec === me) stopRec(false); }, 60000);
}

function viewSetup() {
  const base = location.origin + location.pathname.replace(/index\.html$/, "");
  const names = Object.keys(S.apps), link = a => `${base}?caught=${encodeURIComponent(a)}`;
  $("#view").innerHTML = `<h1>Who and how much?</h1>
  <label class="f" for="name">Name to shame</label><input type="text" id="name" maxlength="30" value="${esc(S.name)}" autocomplete="given-name">
  <label class="f">Daily limit for the whole phone</label>
  <div class="hm"><input type="number" id="lh" aria-label="Hours" inputmode="numeric" min="0" max="23" value="${Math.floor(S.limit / 60)}"><input type="number" id="lm" aria-label="Minutes" inputmode="numeric" min="0" max="59" value="${S.limit % 60}"></div>
  <p class="soft" style="margin-top:4px">Hours, then minutes.</p>
  <h2>App limits</h2>
  <ul class="list">${names.map(a => `<li><span class="n">${esc(a)}</span><input type="number" data-lim="${esc(a)}" aria-label="${esc(a)} limit in minutes" inputmode="numeric" min="0" max="1440" value="${S.apps[a] || ""}" placeholder="none" style="width:84px"><span class="soft">min</span><button class="link" data-del="${esc(a)}" aria-label="Remove ${esc(a)}">Remove</button></li>`).join("")}</ul>
  <button class="btn" id="addapp" style="margin-top:12px">Add an app</button>
  <h2>Put it on your phone</h2>
  <h3>iPhone</h3><p>In Safari, tap Share, then Add to Home Screen.</p>
  <h3>Android</h3><p>In Chrome, open the menu and tap Add to Home screen or Install. After that you can share a Digital Wellbeing screenshot straight to Screen Shame.</p>
  <h2>Get shamed automatically</h2>
  <p>Phones don't let web apps see your screen time. This link gets around part of that: your phone opens it each time you leave an app, and you get caught.</p>
  ${names.length ? `<select id="la" aria-label="App for the link">${names.map(a => `<option>${esc(a)}</option>`).join("")}</select><code id="lk">${esc(link(names[0]))}</code><button class="btn" id="cp">Copy link</button>` : ""}
  <h3>iPhone, with Shortcuts</h3><ol><li>Open Shortcuts, go to Automation and add a new one.</li><li>Choose App, pick the app, tick <b>Is Closed</b> and untick Is Opened.</li><li>Choose Run Immediately.</li><li>Add the Open URLs action and paste the link.</li></ol>
  <p class="soft">The link opens in Safari, which keeps separate data from the Home Screen app. Set your sounds and videos up in Safari too if you use this.</p>
  <h3>Android, with MacroDroid</h3><ol><li>Add a macro with the trigger Application Closed, and pick the app.</li><li>Add the Open Website action and paste the link.</li></ol>
  <p class="soft">Three catches in a day earn a Warning, six a Detention and ten a call to your parents. (Nobody is really called.)</p>
  <h2>Start over</h2><button class="btn" id="reset">Erase everything</button>`;
  $("#name").oninput = e => { S.name = e.target.value.trim(); save(); };
  const lim = () => { const v = (+$("#lh").value || 0) * 60 + (+$("#lm").value || 0); if (v > 0 && v < 1440) { S.limit = v; save(); } };
  $("#lh").oninput = $("#lm").oninput = lim;
  document.querySelectorAll("[data-lim]").forEach(i => i.oninput = () => { S.apps[i.dataset.lim] = Math.min(1440, Math.max(0, Math.round(+i.value || 0))); save(); });
  document.querySelectorAll("[data-del]").forEach(b => b.onclick = () => { delete S.apps[b.dataset.del]; save(); render(); });
  $("#addapp").onclick = () => {
    const s = openSheet(`<h2>Add an app</h2><input type="text" id="new" aria-label="App name" placeholder="App name" maxlength="30"><div class="row" style="margin-top:14px"><button class="btn main" id="ok">Add app</button><button class="btn" data-close>Cancel</button></div>`);
    $("#ok", s).onclick = () => { const a = $("#new", s).value.trim(); if (!a) return toast("Type the app's name"); if (!(a in S.apps)) S.apps[a] = 0; save(); s.close(); render(); };
  };
  if (names.length) {
    $("#la").onchange = e => $("#lk").textContent = link(e.target.value);
    $("#cp").onclick = () => navigator.clipboard ? navigator.clipboard.writeText($("#lk").textContent).then(() => toast("Link copied"), () => toast("Press and hold the link to copy it")) : toast("Press and hold the link to copy it");
  }
  $("#reset").onclick = () => {
    const s = openSheet(`<h2>Erase everything?</h2><p>Your history, roasts, recordings and videos will be deleted from this phone. This can't be undone.</p><div class="row"><button class="btn red" id="ok">Erase everything</button><button class="btn" data-close>Keep it</button></div>`);
    $("#ok", s).onclick = async () => { await media("readwrite", x => x.clear()).catch(() => {}); S = defaults(); save(); s.close(); render(); toast("Erased"); };
  };
}

/* ---------- start ---------- */
// Browsers only allow sound after a tap, so arrivals from a link get one button first.
function gate(level, v, title, text) {
  const st = $("#stage"); st.className = "l" + level;
  st.innerHTML = `<div class="stamp">${LEVELS[level]}</div><p class="say">${esc(title)}</p><button class="btn">Face it</button>`;
  st.hidden = false; $(".btn", st).onclick = () => shame(level, v, text);
}
function arrive() {
  const q = new URLSearchParams(location.search), app = (q.get("caught") || "").trim().slice(0, 30);
  if (location.search) history.replaceState(null, "", location.pathname);
  if (app) {
    const d = editDay(), n = d.caught[app] = (d.caught[app] || 0) + 1, v = verdict();
    const lv = Math.max(1, v.level, n >= 10 ? 3 : n >= 6 ? 2 : 1);
    S.tab = "today"; save(); render();
    const times = n === 1 ? "once" : `${n} times`;
    gate(lv, {...v, app}, `${app} again?`, v.level ? "" : `{name}, you've been on {app} ${times} today.${n >= 3 ? " It hasn't changed since last time." : ""}`);
    return;
  }
  if (q.get("shared") && window.caches) {
    S.tab = "today"; render();
    caches.open("shared").then(async c => { const r = await c.match("shot"); if (r) { const b = await r.blob(); await c.delete("shot"); readShot(b); } });
    return;
  }
  const v = verdict();
  if (v.level > (day().done || 0)) { editDay().done = v.level; save(); gate(v.level, v, "We need to talk."); }
}
$("#tabs").onclick = e => { const b = e.target.closest("button"); if (!b) return; stopRec(); S.tab = b.dataset.tab; save(); render(); scrollTo(0, 0); };
document.addEventListener("keydown", e => { if (e.key === "Escape") stopShame(); });
let shown = dayKey();
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return stopShame();
  if (shown !== dayKey()) { shown = dayKey(); render(); }
});
if (!S.name && !Object.keys(S.days).length) S.tab = "setup";
render(); arrive();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});
