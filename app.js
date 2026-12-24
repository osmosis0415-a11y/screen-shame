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
  days: {}, timer: null, habit: null, pet: null,
  shame: {
    1: {emoji: true, move: "rain", emojis: "👀 🙄 📱", audio: true, src: "voice", video: false, lines:
`{name}, {time} on your phone today. The limit was {limit}.
Your charger works harder than you do, {name}.
{app} says thank you for your service. Nobody else does.`},
    2: {emoji: true, move: "cannon", emojis: "🤡 😬 🫵 📵", audio: true, src: "voice", video: false, lines:
`{name}. {time}. You set the limit yourself and still lost.
{over} over the limit. That was a whole chapter, {name}.
Your thumb has done more cardio than the rest of you today.`},
    3: {emoji: true, move: "swarm", emojis: "🤡 💀 🚨 🗑️ 🫵", audio: true, src: "voice", video: false, lines:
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

/* ---------- habit training ----------
   One habit at a time. The limit drops in weekly steps, and a step is earned by keeping 5 days of 7. */
const NEED = 5;
const PRESETS = {
  "Scrolling in bed": {win: ["22:30", "07:00"], trigger: "I get into bed", instead: "put the phone on charge across the room"},
  "Scrolling while studying": {win: ["18:00", "21:00"], trigger: "I get stuck on a question", instead: "do 5 more MCQs"},
  "Checking it on waking up": {win: ["06:00", "09:00"], trigger: "I wake up", instead: "drink water and get dressed first"}
};
const HABIT_LINES = `{name}, the deal was: {instead}. Not {app}.
{app} again? You wrote this rule yourself, {name}.
When {trigger}, you {instead}. That was the whole plan, {name}. One line.
Every time you open {app}, you are training the wrong habit, {name}.`;
const shift = (k, n) => { const [y, m, d] = k.split("-").map(Number); return dayKey(new Date(y, m - 1, d + n)); };
const gap = (a, b) => { const f = k => { const [y, m, d] = k.split("-").map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((f(b) - f(a)) / 864e5); };
const stageLimit = (h, i = h.stage) => Math.max(1, Math.round(h.from - (h.from - h.to) * (Math.min(i, h.weeks - 1) + 1) / h.weeks));
const limitOf = a => S.habit && S.habit.app === a ? stageLimit(S.habit) : S.apps[a];
const clock = t => { const [h, m] = t.split(":").map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, {hour: "numeric", minute: "2-digit"}); };
function offLimits(now = new Date()) {
  const w = S.habit && S.habit.win; if (!w) return false;
  const t = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  return w[0] <= w[1] ? t >= w[0] && t < w[1] : t >= w[0] || t < w[1];
}
// "k" kept, "s" slipped, "" not marked. Logged evidence beats what you claim.
function mark(k) {
  const h = S.habit, d = day(k);
  if (gap(h.start, k) >= 0 && (d.broke || (d.apps[h.app] || 0) > stageLimit(h))) return "s";
  return h.marks[k] || "";
}
function run(want) {
  let k = dayKey(), n = 0;
  if (!mark(k)) k = shift(k, -1);
  while (mark(k) === want) { n++; k = shift(k, -1); }
  return n;
}
const weekDays = () => [...Array(7)].map((_, i) => shift(S.habit.start, i));
const kept = () => weekDays().filter(k => mark(k) === "k").length;
const habitLine = () => { const l = S.habit.lines.split("\n").map(s => s.trim()).filter(Boolean); return l[Math.floor(Math.random() * l.length)] || ""; };
const habitVerdict = () => ({level: 1, app: S.habit.app, time: day().apps[S.habit.app] || 0, limit: stageLimit(S.habit), habit: true});
function owe() { S.habit.owed = true; save(); }

function verdict() {
  const d = day(), t = total(d);
  let best = {level: S.limit ? step(t / S.limit) : 0, app: "Your phone", time: t, limit: S.limit};
  for (const [a, m] of Object.entries(d.apps)) {
    const lim = limitOf(a);
    if (S.habit && S.habit.app === a && m <= lim) continue; // "at most" includes the limit itself
    if (lim && step(m / lim) > best.level) best = {level: step(m / lim), app: a, time: m, limit: lim, habit: !!S.habit && S.habit.app === a};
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
let stopShame = () => {}, silence = () => {};
function clearStage() {
  const st = $("#stage"); stopStorm(); stopStorm = () => {};
  st.getAnimations().forEach(x => x.cancel()); st.style.pointerEvents = ""; st.token = {};
  st.hidden = true; st.innerHTML = "";
}
function fill(line, v, talk) {
  const f = talk ? spoken : fmt;
  const map = {name: S.name || "you there", time: f(v.time), limit: f(v.limit), over: f(Math.max(0, v.time - v.limit)), app: v.app,
    instead: S.habit ? S.habit.instead : "put it down", trigger: S.habit ? S.habit.trigger.replace(/^I /, "you ") : "you reach for it"};
  return line.replace(/\{(name|time|limit|over|app|instead|trigger)\}/g, (_, k) => map[k]);
}
async function shame(level, v, text) {
  stopShame(); clearStage();
  const c = S.shame[level], stage = $("#stage"), urls = [];
  const lines = c.lines.split("\n").map(s => s.trim()).filter(Boolean);
  const line = text || lines[Math.floor(Math.random() * lines.length)] || "{time}, {name}.";
  let audio, live = true;
  silence = () => {
    live = false; silence = () => {};
    if (audio) audio.pause();
    const vid = $("video", stage); if (vid) vid.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (navigator.vibrate) navigator.vibrate(0);
  };
  stopShame = () => { silence(); urls.forEach(u => URL.revokeObjectURL(u)); stopShame = clearStage; clearStage(); };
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
  stage.innerHTML = `<div class="stamp">${LEVELS[level]}</div><p class="sr" role="alert">${esc(fill(line, v))}</p><p class="say" aria-hidden="true"></p>${witness(level)}<button class="btn"></button>`;
  $(".btn", stage).textContent = v.habit && S.habit ? `OK, I'll ${S.habit.instead}` : "I'm putting it down";
  stage.hidden = false;
  $(".btn", stage).onclick = tear;
  $(".btn", stage).focus({preventScroll: true});
  sayIt(stage, fill(line, v), level);
  slam($(".stamp", stage)); jolt(stage, 340, level * 3);
  if (level === 2 && !c.video) writeLines(stage, v.app);
  if (level === 3 && !c.video && !calm()) stage.insertAdjacentHTML("afterbegin", '<div class="siren" aria-hidden="true"></div>');
  if (c.emoji) storm(stage, c.emojis, c.move, level);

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
  if (!vi && c.video && level === 2) writeLines(stage, v.app);
  if (vi) {
    const el = document.createElement("video");
    el.playsInline = true; el.setAttribute("playsinline", ""); el.loop = true;
    el.muted = !!(useVoice || a); el.src = url(vi);
    stage.classList.add("vid"); stage.querySelectorAll(".board,.siren").forEach(x => x.remove()); stage.prepend(el); retry(el);
  }
  if (a) { audio.src = url(a); retry(audio); }
}
function split(s) {
  s = s.replace(/\s+/g, "");
  return window.Intl && Intl.Segmenter ? [...new Intl.Segmenter().segment(s)].map(x => x.segment) : Array.from(s);
}
/* ---------- animation ----------
   Emojis are drawn once to small sprites, then moved on one canvas, so 60 of them stay smooth on a phone. */
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const rnd = (a, b) => a + Math.random() * (b - a);
let stopStorm = () => {};
function layer(host) {
  const cv = document.createElement("canvas"), W = innerWidth, H = innerHeight, k = Math.min(2, devicePixelRatio || 1);
  cv.className = "fx"; cv.setAttribute("aria-hidden", "true"); cv.width = W * k; cv.height = H * k;
  host.append(cv);
  const g = cv.getContext("2d"); g.scale(k, k);
  return {cv, g, W, H, k};
}
function loop(frame) {
  let id, last = 0;
  const f = t => { const dt = last ? Math.min(.04, (t - last) / 1000) : .016; last = t; if (frame(dt) !== false) id = requestAnimationFrame(f); };
  id = requestAnimationFrame(f);
  return () => cancelAnimationFrame(id);
}
function storm(stage, set, move, level) {
  stopStorm();
  const list = split(set); if (!list.length) return;
  const {g, W, H, k} = layer(stage), S0 = 72;
  const sprites = list.map(e => {
    const s = document.createElement("canvas"); s.width = s.height = S0 * 1.4 * k;
    const x = s.getContext("2d"); x.scale(k, k); x.font = `${S0}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
    x.textAlign = "center"; x.textBaseline = "middle"; x.fillText(e, S0 * .7, S0 * .75); return s;
  });
  const draw = p => {
    const s = S0 * 1.4 * p.s;
    g.save(); g.globalAlpha = p.o === undefined ? 1 : p.o; g.translate(p.x, p.y); g.rotate(p.r); g.drawImage(sprites[p.i], -s / 2, -s / 2, s, s); g.restore();
  };
  const N = move === "swarm" ? 34 : 18 + level * 8;
  const ps = [...Array(N)].map((_, i) => ({i: i % sprites.length, r: rnd(-.5, .5), vr: rnd(-2.5, 2.5), d: Math.random()}));
  if (calm()) { ps.slice(0, 16).forEach(p => { p.x = rnd(20, W - 20); p.y = rnd(20, H - 90); p.s = .6; draw(p); }); return; }
  const card = () => { const e = $(".say", stage); return e ? e.getBoundingClientRect() : {left: 0, right: 0, top: H, width: 0, height: 0}; };
  // Emojis land on the roast and bounce off it.
  const bounce = (p, b, was) => {
    const h = S0 * p.s * .45;
    if (p.vy > 0 && was + h <= b.top && p.y + h > b.top && p.x > b.left - 10 && p.x < b.right + 10) {
      p.y = b.top - h; p.vy *= -rnd(.35, .6); p.vx += (p.x < b.left + b.width / 2 ? -1 : 1) * rnd(30, 120); p.vr = p.vx / 40;
    }
  };
  if (move === "rain") {
    const drop = (p, first) => Object.assign(p, {x: rnd(0, W), y: first ? rnd(-H, 0) : rnd(-160, -50), s: .35 + p.d * .6, vx: rnd(-20, 20), vy: 80 + p.d * 160});
    ps.forEach(p => drop(p, true)); ps.sort((a, b) => a.d - b.d);
    stopStorm = loop(dt => {
      const b = card(); g.clearRect(0, 0, W, H);
      for (const p of ps) { const y = p.y; p.vy += 420 * dt * (.4 + p.d); p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; bounce(p, b, y); if (p.y > H + 60) drop(p); draw(p); }
    });
  } else if (move === "cannon") {
    let t = 0, side = 0; const G = 900, V = Math.sqrt(2 * G * H);
    ps.forEach((p, i) => { p.wait = Math.floor(i / 6) * .55 + (i % 6) * .03; p.y = H + 99; });
    const fire = p => { const left = p.lane; Object.assign(p, {x: left ? -20 : W + 20, y: H * .92, s: rnd(.45, .95), vx: (left ? 1 : -1) * rnd(.25, 1) * W * .75, vy: -V * rnd(.55, .92), vr: rnd(-7, 7), on: true}); };
    stopStorm = loop(dt => {
      t += dt; const b = card(); g.clearRect(0, 0, W, H);
      ps.forEach((p, i) => {
        if (!p.on) { if (t >= p.wait) { p.lane = Math.floor(i / 6) % 2 === side; fire(p); } return; }
        const y = p.y; p.vy += G * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; bounce(p, b, y); draw(p);
        if (p.y > H + 70) { p.on = false; p.wait = t + rnd(.2, .5); }
      });
    });
  } else {
    // Circles the roast in depth, then one by one flies into your face.
    ps.forEach((p, i) => { p.a = i / N * Math.PI * 2; p.tier = (i % 3) - 1; p.next = rnd(1.4, 7); p.t = 0; });
    let t = 0;
    stopStorm = loop(dt => {
      t += dt; const b = card(), cx = W / 2, cy = b.top + b.height / 2, grow = Math.min(1, t / .9), ease = 1 - (1 - grow) ** 3;
      g.clearRect(0, 0, W, H);
      for (const p of ps) {
        p.a += dt * (1.1 + .25 * p.tier); const z = Math.sin(p.a);
        const ox = cx + Math.cos(p.a) * W * .46 * ease, oy = cy + z * (b.height / 2 + 70) * ease + p.tier * H * .13 * ease;
        p.r += p.vr * dt * .5; p.next -= dt;
        if (p.next < 0 && !p.t) { p.t = .001; p.tx = rnd(W * .15, W * .85); p.ty = rnd(H * .15, H * .75); }
        if (p.t) {
          p.t += dt / .85; const q = Math.min(1, p.t), e = q * q * q;
          p.x = ox + (p.tx - ox) * e; p.y = oy + (p.ty - oy) * e; p.s = .5 + e * 5; p.o = q > .75 ? (1 - q) * 4 : 1; p.z = 2 + e;
          if (q >= 1) { p.t = 0; p.o = 1; p.next = rnd(3, 8); }
        } else { p.x = ox; p.y = oy; p.s = (.42 + .34 * (z + 1) / 2) * ease; p.o = 1; p.z = z; }
      }
      ps.sort((a, b) => a.z - b.z).forEach(draw);
    });
  }
}
function slam(el, delay = 0) {
  if (!el || calm()) return;
  el.animate([{transform: "rotate(-22deg) scale(4.5)", opacity: 0}, {opacity: 1, offset: .5}, {transform: "rotate(-8deg) scale(.9)", offset: .82}, {transform: "rotate(-8deg) scale(1)"}],
    {duration: 420, delay, easing: "cubic-bezier(.5,0,.9,.5)", fill: "backwards"});
}
function jolt(el, delay, px) {
  if (calm()) return;
  el.animate([{transform: "none"}, {transform: `translate(${-px}px,${px}px) rotate(-.6deg)`}, {transform: `translate(${px}px,${-px / 2}px) rotate(.5deg)`}, {transform: "none"}], {duration: 220, delay});
}
/* Warning and Detention write the roast out like a pen. Parents called slams it down word by word. */
function sayIt(stage, line, level) {
  const p = $(".say", stage), words = line.split(/\s+/).filter(Boolean);
  p.innerHTML = words.map(w => `<span>${esc(w)}</span>`).join(" ");
  if (calm()) return;
  const gapMs = Math.min(level === 3 ? 210 : 150, 2400 / words.length), start = 420;
  [...p.children].forEach((s, i) => {
    const delay = start + i * gapMs;
    if (level === 3) {
      s.animate([{transform: "scale(3.2)", opacity: 0}, {transform: "scale(.94)", opacity: 1, offset: .8}, {transform: "none", opacity: 1}], {duration: 200, delay, easing: "ease-in", fill: "backwards"});
      jolt(p, delay + 150, 4);
    } else s.animate([{clipPath: "inset(-20% 100% -20% 0)"}, {clipPath: "inset(-20% -10% -20% 0)"}], {duration: gapMs * 1.3, delay, fill: "backwards"});
  });
  if (navigator.vibrate) navigator.vibrate(level === 3 ? [0, start].concat(...words.slice(0, 20).map(() => [45, Math.max(20, gapMs - 45)])) : level === 2 ? [120, 80, 120] : 80);
}
/* The blackboard: the same line, written out again and again. */
function writeLines(stage, app) {
  const el = document.createElement("div"); el.className = "board"; el.setAttribute("aria-hidden", "true");
  const n = Math.ceil(innerHeight / 52);
  el.innerHTML = `<p>I will not open ${esc(app === "Your phone" ? "my phone" : app)} again.</p>`.repeat(n);
  stage.prepend(el);
  if (!calm()) [...el.children].forEach((p, i) => p.animate([{clipPath: "inset(0 100% 0 0)", offset: 0}, {clipPath: "inset(0 0 0 0)", offset: 1}], {duration: 900, delay: 500 + i * 620, fill: "backwards", easing: "steps(26)"}));
}
/* The page is torn off when you give in. */
function tear() {
  const st = $("#stage");
  if (calm() || st.hidden) return stopShame();
  silence(); st.style.pointerEvents = "none";
  const token = st.token;
  const done = () => { if (st.token === token) stopShame(); };
  st.animate([{transform: "none"}, {transform: "translateY(3%) rotate(1.5deg)", offset: .25}, {transform: "translate(-25%,-125%) rotate(-16deg)"}], {duration: 460, easing: "ease-in", fill: "forwards"}).finished.then(done, () => {});
}
/* Paper confetti for a day kept or a week passed. */
function cheer(x, y, n) {
  if (calm()) return;
  const {cv, g, W, H} = layer(document.body), col = ["#1d3f94", "#f2a900", "#20704a", "#c3d5ef", "#c8102e"];
  cv.classList.add("top");
  const ps = [...Array(n)].map((_, i) => { const a = rnd(-Math.PI * .92, -Math.PI * .08), v = rnd(260, 820); return {x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, w: rnd(6, 11), h: rnd(9, 16), r: rnd(0, 6), vr: rnd(-9, 9), f: rnd(0, 6), c: col[i % 5]}; });
  let t = 0;
  loop(dt => {
    t += dt; g.clearRect(0, 0, W, H); g.globalAlpha = Math.max(0, Math.min(1, (2.2 - t) * 2));
    for (const p of ps) { p.vx *= 1 - 1.6 * dt; p.vy = p.vy * (1 - 1.2 * dt) + 780 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; p.f += 9 * dt; g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.scale(1, Math.cos(p.f)); g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore(); }
    if (t > 2.2) { cv.remove(); return false; }
  });
}
/* Shame only when a new level is reached, so logging five minutes is not punished five times. */
function judge() {
  const v = verdict(), d = editDay();
  const worse = v.level > (d.done || 0);
  d.done = v.level;
  if (worse && v.habit) S.habit.owed = true;
  save(); render();
  if (worse) shame(v.level, v, v.habit ? habitLine() : "");
}

/* ---------- pet ----------
   Drawn from one number, g: 0 is newborn, 1 is fully grown. It grows only on kept days and never shrinks for a slip. */
const GROWN = 28;
const COATS = {Orange: ["#e2924a", "#b9682a", "#fbe6cc"], Grey: ["#8f98a9", "#646d80", "#e9edf3"], Black: ["#4b4757", "#312e3b", "#d9d5e0"], Cream: ["#efdcbc", "#c9a878", "#fffaf0"]};
const petDays = () => {
  const h = S.habit, own = h ? new Set([...Object.keys(h.marks), ...weekDays()]) : [];
  return (S.pet.base || 0) + [...own].filter(k => mark(k) === "k").length;
};
const bankPet = () => { if (S.pet && S.habit) S.pet.base = petDays(); };
const ageName = n => n >= GROWN ? "fully grown" : n >= 14 ? (S.pet.kind === "dog" ? "a young dog" : "a young cat") : n >= 5 ? (S.pet.kind === "dog" ? "a puppy" : "a kitten") : "a newborn";
function petMood() {
  const h = new Date().getHours();
  if (h >= 22 || h < 6 || offLimits()) return "asleep";
  if ((S.habit && mark(dayKey()) === "s") || verdict().level) return "sad";
  if (S.habit && mark(dayKey()) === "k") return "happy";
  return "waiting";
}
function petSVG(p, g, mood) {
  const [c, dk, lt] = COATS[p.coat] || COATS.Orange, dog = p.kind === "dog", ink = "#241f2e", R = Math.round;
  const bh = 40 + 58 * g, bw = 31 + 17 * g, hr = 33 + 5 * g, hy = 208 - bh - hr * .55, k = .8 + .2 * g, lw = 12 + 5 * g, sad = mood === "sad", zz = mood === "asleep";
  const top = hy + hr * .55, eyeX = hr * .42, eyeY = hr * (dog ? -.02 : .04), er = 6.6 - .9 * g;
  const tail = dog
    ? `<path d="M${100 + bw * .75} 196q${16 + 10 * g} ${-6 - 8 * g} ${14 + 14 * g} ${-26 - 22 * g}" fill="none" stroke="${c}" stroke-width="${8 + 3 * g}" stroke-linecap="round"/>`
    : `<path d="M${100 + bw * .75} 200c${20 + 14 * g} 4 ${26 + 10 * g} ${-20 - 14 * g} ${14 + 10 * g} ${-34 - 24 * g}s${-2} ${-14 - 8 * g} 9 ${-18 - 6 * g}" fill="none" stroke="${c}" stroke-width="${7 + 2.5 * g}" stroke-linecap="round"/>`;
  const el = 26 + 14 * g, droop = sad ? 6 : 0;
  const ear = s => dog
    ? `<g transform="scale(${s} 1)"><path class="ear" d="M${hr * .5} ${-hr * .86}C${hr * 1.15} ${-hr * 1.05 + droop} ${hr * 1.45} ${-hr * .3 + droop} ${hr * 1.22} ${-hr * .55 + el}C${hr * 1.05} ${-hr * .3 + el} ${hr * .82} ${-hr * .55 + el} ${hr * .8} ${-hr * .2}Z" fill="${dk}"/></g>`
    : `<g transform="scale(${s} 1)${sad ? " rotate(16)" : ""}"><path class="ear" d="M${hr * .28} ${-hr * .8}L${hr * .82} ${-hr * (1.32 + .14 * g)}Q${hr * .98} ${-hr * .9} ${hr * .98} ${-hr * .28}Z" fill="${c}"/><path d="M${hr * .5} ${-hr * .84}L${hr * .78} ${-hr * (1.12 + .1 * g)}L${hr * .86} ${-hr * .55}Z" fill="#f0a3a3"/></g>`;
  const eye = s => zz ? `<path d="M${s * eyeX - 7} ${eyeY + 1}q7 6 14 0" fill="none" stroke="${ink}" stroke-width="2.6" stroke-linecap="round"/>`
    : `<g transform="translate(${s * eyeX} ${eyeY})"><g class="blink"><ellipse rx="${er + 1.6}" ry="${er + 2.4}" fill="${p.coat === "Black" ? "#f4f0dc" : "#fff"}"/><g class="look"><ellipse rx="${er}" ry="${er + (dog ? .6 : 1)}" fill="${ink}"/><circle cx="2.2" cy="-2.6" r="2.1" fill="#fff"/><circle cx="-1.8" cy="2.4" r="1" fill="#fff"/></g></g>
      <path class="joy" d="M-8 2q8 -10 16 0" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>${sad ? `<path d="M${-s * 7} ${-er - 4}L${s * 7} ${-er - .5}" stroke="${ink}" stroke-width="2.6" stroke-linecap="round" transform="scale(1 1)"/>` : ""}</g>`;
  const my = hr * .42, face = dog
    ? `<ellipse cx="0" cy="${my}" rx="${hr * (.42 + .06 * g)}" ry="${hr * (.32 + .08 * g)}" fill="${lt}"/>
       ${mood === "happy" ? `<path d="M-5 ${my + 9}h10v7a5 5 0 0 1-10 0z" fill="#ee7f8c"/>` : ""}
       <path d="M0 ${my - 3}v8${sad ? "m-8 6q8 -7 16 0" : "m-9 0q4.500 6 9 0q4.500 6 9 0"}" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
       <ellipse cx="0" cy="${my - 6}" rx="${6 + 1.5 * g}" ry="${4.4 + g}" fill="${ink}"/>`
    : `<ellipse cx="0" cy="${my}" rx="${hr * .34}" ry="${hr * .22}" fill="${lt}"/>
       <path d="M-4 ${my - 5}h8l-4 5z" fill="#e2747f"/><path d="M0 ${my}v2${sad ? "m-6 5q6 -5 12 0" : "m-7 0q3.500 5 7 0q3.500 5 7 0"}" fill="none" stroke="${ink}" stroke-width="2.2" stroke-linecap="round"/>
       <path d="M${-hr * .5} ${my - 2}l${-hr * .62} -5M${-hr * .5} ${my + 4}l${-hr * .6} 3M${hr * .5} ${my - 2}l${hr * .62} -5M${hr * .5} ${my + 4}l${hr * .6} 3" stroke="${dk}" stroke-width="1.500" stroke-linecap="round"/>
       <path d="M0 ${-hr * .92}v${hr * .3}M${-hr * .22} ${-hr * .88}v${hr * .22}M${hr * .22} ${-hr * .88}v${hr * .22}" stroke="${dk}" stroke-width="4" stroke-linecap="round"/>`;
  return `<svg class="petsvg ${mood}" viewBox="0 0 200 215" role="img" aria-label="${esc(p.name)} the ${p.kind}, ${mood}">
  <ellipse cx="100" cy="207" rx="${(bw + 16) * k}" ry="5" fill="#1d3f9422"/>
  <g transform="translate(100 208) scale(${k}) translate(-100 -208)">
  <g class="tail" style="transform-origin:${R(100 + bw * .75)}px 197px">${tail}</g>
  <g class="breathe">
    <path d="M${100 - hr * .5} ${top - 6}C${100 - bw * 1.05} ${top + bh * .3} ${100 - bw * 1.15} 208 ${100 - bw * .8} 208H${100 + bw * .8}C${100 + bw * 1.15} 208 ${100 + bw * 1.05} ${top + bh * .3} ${100 + hr * .5} ${top - 6}Z" fill="${c}"/>
    <ellipse cx="100" cy="${top + bh * .42}" rx="${bw * .46}" ry="${bh * .36}" fill="${lt}"/>
    ${[-1, 1].map(s => `<ellipse cx="${100 + s * bw * .78}" cy="${206 - bh * .15}" rx="${bw * .36}" ry="${bh * .2}" fill="${c}"/><rect x="${100 + s * bw * .3 - lw / 2}" y="${208 - bh * .5}" width="${lw}" height="${bh * .5}" rx="${lw / 2}" fill="${c}"/><ellipse cx="${100 + s * bw * .32}" cy="204" rx="${lw * .68}" ry="5" fill="${lt}"/><ellipse cx="${100 + s * bw * .88}" cy="205" rx="${lw * .7}" ry="4.500" fill="${lt}"/>`).join("")}
  </g>
  <g transform="translate(100 ${hy + (zz ? 7 : sad ? 5 : 0)})${zz ? " rotate(5)" : ""}"><g class="head">
    ${dog ? "" : ear(-1) + ear(1)}
    ${g > .1 ? `<path d="M${-hr * .55} ${hr * .84}Q0 ${hr * 1.2} ${hr * .55} ${hr * .84}" fill="none" stroke="#1d3f94" stroke-width="6" stroke-linecap="round"/><circle cx="0" cy="${hr * 1.12}" r="${4 + 2 * g}" fill="${g >= 1 ? "#f2a900" : "#dfe6f3"}" stroke="#1b2540" stroke-width="1.200"/>` : ""}
    <ellipse rx="${hr * 1.08}" ry="${hr * .96}" fill="${c}"/>
    ${dog ? `<path d="M${-hr * .13} ${-hr * .94}Q0 ${-hr * .3} ${-hr * .14} ${hr * .2}H${hr * .14}Q0 ${-hr * .3} ${hr * .13} ${-hr * .94}Z" fill="${lt}"/>` + ear(-1) + ear(1) : ""}
    ${face}${eye(-1)}${eye(1)}
  </g></g></g>
  ${zz ? `<g fill="#1d3f94" font-family="Kalam,cursive" font-weight="700"><text class="z" x="140" y="${R(208 - (208 - hy + hr * .6) * k)}" font-size="20">z</text><text class="z z2" x="156" y="${R(190 - (208 - hy + hr * .6) * k)}" font-size="26">z</text></g>` : ""}</svg>`;
}
const bowlSVG = full => `<svg class="bowl" viewBox="0 0 80 44" aria-hidden="true">${full ? `<path d="M14 18q26 -24 52 0z" fill="#8a5a3a"/><circle cx="30" cy="12" r="4" fill="#a87148"/><circle cx="44" cy="9" r="4" fill="#a87148"/><circle cx="54" cy="14" r="3.500" fill="#a87148"/>` : ""}<path d="M8 17h64l-7 24H15z" fill="#c8102e"/><ellipse cx="40" cy="17" rx="32" ry="4" fill="${full ? "#8a5a3a" : "#8d0b20"}"/></svg>`;
function petSays(mood, n) {
  const p = esc(S.pet.name), rule = S.habit;
  if (mood === "asleep") return `${p} is asleep. You should be too, or at least off the phone.`.replace("You should be too, or at least off the phone.", offLimits() ? "These are your off-limits hours, so why are you here?" : "It's late. Put the phone down quietly.");
  if (!rule) return `${p} can't grow yet. Choose a habit, and every day you keep it feeds ${p}.`;
  if (mood === "sad") return S.habit.owed ? `${p} is upset with you. Make up for the slip.` : `${p} is having a hungry day. Tomorrow is a new bowl.`;
  if (mood === "happy") return `${p} has eaten and grew a little today.`.replace("grew a little today", n > GROWN ? "is proud of you" : "grew a little today");
  return `${p} is hungry. Keep today's rule to fill the bowl.`;
}
function petCard() {
  const p = S.pet;
  if (!p) return `<h2>Adopt a pet</h2><p>It grows only on days you keep your habit. It will know when you don't.</p><div class="row pick"><button class="btn" data-adopt="dog">${petSVG({kind: "dog", coat: "Orange", name: "Puppy"}, .12, "waiting")}Puppy</button><button class="btn" data-adopt="cat">${petSVG({kind: "cat", coat: "Grey", name: "Kitten"}, .12, "waiting")}Kitten</button></div>`;
  const n = petDays(), mood = petMood();
  return `<section class="pet"><div class="yard"><button id="pet" aria-label="Stroke ${esc(p.name)}">${petSVG(p, Math.min(1, n / GROWN), mood)}</button>${bowlSVG(!!S.habit && mark(dayKey()) === "k")}</div>
  <p><b>${petSays(mood, n)}</b></p><p class="soft">${esc(p.name)} is ${ageName(n)}, raised on ${n} kept day${n === 1 ? "" : "s"}.${n < GROWN ? ` Fully grown at ${GROWN}.` : ""} <button class="link" id="petset">Change name or coat</button></p></section>`;
}
let petSeen = null;
function wirePet() {
  document.querySelectorAll("[data-adopt]").forEach(b => b.onclick = () => petSheet(b.dataset.adopt));
  const el = $("#pet"); if (!el) { petSeen = null; return; }
  $("#petset").onclick = () => petSheet(S.pet.kind);
  const n = petDays(), was = petSeen; petSeen = n;
  if (was !== null && n > was && was < GROWN && !calm()) { // grow in front of you
    const mood = petMood(); let t = 0;
    loop(dt => {
      if (!el.isConnected) return false;
      t = Math.min(1, t + dt / 1.1); const e = t === 1 ? 1 : 1 - Math.pow(2, -9 * t) * Math.cos(t * 14);
      el.innerHTML = petSVG(S.pet, Math.max(0, Math.min(1, (was + (n - was) * e) / GROWN)), mood);
      if (t === 1) return false;
    });
    hop(el);
  }
  let far = 0, lx = 0, ly = 0, timer;
  const stroke = e => {
    el.firstElementChild.classList.add("petted"); clearTimeout(timer);
    timer = setTimeout(() => el.firstElementChild && el.firstElementChild.classList.remove("petted"), 1100);
    const b = el.getBoundingClientRect(), x = e.clientX ? e.clientX - b.left : b.width / 2, y = e.clientY ? e.clientY - b.top : b.height / 3;
    if (calm()) return;
    const h = document.createElement("span"); h.className = "heart"; h.textContent = "♥"; h.style.left = x + "px"; h.style.top = y + "px"; el.append(h);
    h.animate([{transform: "translate(-50%,-50%) scale(.4)", opacity: 1}, {transform: `translate(${rnd(-90, 10)}%,-330%) scale(1.3) rotate(${rnd(-25, 25)}deg)`, opacity: 0}], {duration: 1000, easing: "ease-out"}).finished.then(() => h.remove(), () => {});
  };
  el.onpointermove = e => { far += Math.hypot(e.clientX - lx, e.clientY - ly); lx = e.clientX; ly = e.clientY; if (far > 46) { far = 0; stroke(e); } };
  el.onclick = e => { stroke(e); hop(el); if (navigator.vibrate) navigator.vibrate(S.pet.kind === "cat" ? [18, 30, 18, 30, 18, 30, 18] : 25); };
}
const hop = el => calm() || el.firstElementChild.classList.contains("asleep") || el.animate([{transform: "none"}, {transform: "scale(1.06,.92)", offset: .2}, {transform: "translateY(-22px) scale(.97,1.05)", offset: .5}, {transform: "scale(1.05,.94)", offset: .82}, {transform: "none"}], {duration: 520, easing: "ease-out"});
function gaze(x, y) {
  document.querySelectorAll("#pet .petsvg, .witness .petsvg").forEach(s => {
    const b = s.getBoundingClientRect(), dx = x - b.left - b.width / 2, dy = y - b.top - b.height * .45, d = Math.hypot(dx, dy) || 1, r = Math.min(1, d / 120);
    s.style.setProperty("--lx", dx / d * 2.6 * r + "px"); s.style.setProperty("--ly", dy / d * 2.4 * r + "px"); s.style.setProperty("--tilt", dx / d * 5 * r + "deg");
  });
}
let touched = 0;
addEventListener("pointermove", e => { touched = Date.now(); gaze(e.clientX, e.clientY); }, {passive: true});
addEventListener("pointerdown", e => { touched = Date.now(); gaze(e.clientX, e.clientY); }, {passive: true});
setInterval(() => { if (!document.hidden && !calm() && Date.now() - touched > 2500) gaze(rnd(0, innerWidth), rnd(0, innerHeight)); }, 2300);
function petSheet(kind) {
  const p = S.pet || {}, coat = p.coat || (kind === "dog" ? "Orange" : "Grey");
  const s = openSheet(`<h2>${S.pet ? `Change ${esc(p.name)}` : `Name your ${kind === "dog" ? "puppy" : "kitten"}`}</h2><div id="pv" style="width:150px;margin:0 auto"></div>
  <label class="f" for="pn">Name</label><input type="text" id="pn" maxlength="16" value="${esc(p.name || "")}" placeholder="${kind === "dog" ? "Bruno" : "Mitthu"}">
  <label class="f" for="pc">Coat</label><select id="pc">${Object.keys(COATS).map(c => `<option ${c === coat ? "selected" : ""}>${c}</option>`).join("")}</select>
  ${S.pet ? `<label class="f" for="pk">Animal</label><select id="pk"><option value="dog" ${kind === "dog" ? "selected" : ""}>Dog</option><option value="cat" ${kind === "cat" ? "selected" : ""}>Cat</option></select>` : ""}
  <div class="row" style="margin-top:16px"><button class="btn main" id="ok">${S.pet ? "Save" : "Adopt"}</button><button class="btn" data-close>Cancel</button></div>`);
  const k = () => $("#pk", s) ? $("#pk", s).value : kind;
  const pv = () => { $("#pv", s).innerHTML = petSVG({kind: k(), coat: $("#pc", s).value, name: "Preview"}, S.pet ? Math.min(1, petDays() / GROWN) : 0, "waiting"); };
  s.onchange = pv; pv();
  $("#ok", s).onclick = () => {
    S.pet = {base: 0, ...S.pet, kind: k(), coat: $("#pc", s).value, name: $("#pn", s).value.trim() || $("#pn", s).placeholder};
    save(); s.onchange = null; s.close(); render(); const e = $("#pet"); if (e) { e.scrollIntoView({block: "center"}); hop(e); }
  };
}
const witness = level => S.pet ? `<div class="witness">${petSVG(S.pet, Math.min(1, petDays() / GROWN), "sad")}<span>${esc(S.pet.name)} ${["", "saw that.", "expected better.", "won't look at you."][level]}</span></div>` : "";

/* ---------- views ---------- */
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 3200); }
let tick;
function render() {
  clearInterval(tick);
  document.querySelectorAll("#tabs button").forEach(b => b.dataset.tab === S.tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  ({today: viewToday, habit: viewHabit, shaming: viewShaming, setup: viewSetup}[S.tab] || viewToday)();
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
  ${petCard()}<div style="margin-top:18px"><button class="btn red wide" id="now">Shame me now</button></div>
  ${habitCard()}
  <h2>Confess screen time</h2>
  ${S.timer ? `<p>You've been on <b>${esc(S.timer.app)}</b> for <b id="el"></b>.</p><div class="row"><button class="btn main" id="stop">Stop and log it</button><button class="btn" id="drop">Discard</button></div>`
  : `<div class="row"><button class="btn main" id="add">Type it in</button><button class="btn" id="shot">Read a screenshot</button><button class="btn" id="go">Start a timer</button></div>`}
  <input type="file" id="shotf" accept="image/*" hidden>
  ${names.length ? `<h2>Today by app</h2><ul class="list">${names.map(a => {
    const m = d.apps[a] || 0, lim = limitOf(a), c = d.caught[a];
    return `<li><span class="n">${esc(a)}${c ? ` <span class="soft">caught ${c}×</span>` : ""}</span><span class="num ${lim && m >= lim ? "late" : ""}">${m ? fmt(m) : ""}${m && lim ? ` of ${fmt(lim)}` : ""}</span><button class="link" data-rm="${esc(a)}" aria-label="Remove ${esc(a)}">Remove</button></li>`; }).join("")}</ul>` : ""}
  ${d.total ? `<p style="margin-top:10px">Whole phone set to ${fmt(d.total)}. <button class="link" id="rmt">Remove</button></p>` : ""}
  <h2>This week</h2>
  <div class="week">${days.map(x => { const m = total(day(dayKey(x))); return `<span>${x.toLocaleDateString(undefined, {weekday: "short"})}</span><span class="bar ${m >= S.limit ? "late" : ""}"><i style="width:${m / max * 100}%"></i><b style="left:${S.limit / max * 100}%"></b></span><span>${m ? fmt(m) : "–"}</span>`; }).join("")}</div>
  <p class="soft" style="margin-top:8px">The black line is your ${fmt(S.limit)} limit.</p>`;
  $("#now").onclick = () => shame(v.level || 1, v, v.habit ? habitLine() : "");
  wireHabitCard(); wirePet();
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
  document.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { const x = editDay(); delete x.apps[b.dataset.rm]; delete x.caught[b.dataset.rm]; if (S.habit && S.habit.app === b.dataset.rm) x.broke = false; x.done = verdict().level; save(); render(); });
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

function habitCard() {
  const h = S.habit;
  if (!h) return `<h2>Train one habit</h2><p>Pick the exact habit you want gone, and get a weekly plan for it.</p><button class="btn main wide" id="hnew">Choose a habit</button>`;
  const m = mark(dayKey());
  return `<h2>Today's rule</h2><p><b>${esc(h.app)} for ${fmt(stageLimit(h))} at most${h.win ? `, and never from ${clock(h.win[0])} to ${clock(h.win[1])}` : ""}.</b></p>
  ${h.owed ? `<p class="late">You slipped, so you owe this: ${esc(h.instead)}.</p><button class="btn red wide" id="paid" style="margin-bottom:12px">Done, I made up for it</button>` : ""}
  ${m === "s" ? `<p>Today counts as a slip. One is an accident. Don't make it two.</p>` : m === "k" ? `<p>Marked as kept. Log any more ${esc(h.app)} time and this can still change.</p>`
  : `<div class="row"><button class="btn main" id="hk">I kept it today</button><button class="btn" id="hs">I slipped</button></div>`}`;
}
function wireHabitCard() {
  if ($("#hnew")) $("#hnew").onclick = () => { S.tab = "habit"; save(); render(); scrollTo(0, 0); };
  if ($("#hk")) $("#hk").onclick = e => { const b = e.currentTarget.getBoundingClientRect(); S.habit.marks[dayKey()] = "k"; save(); render(); const n = run("k"); cheer(b.left + b.width / 2, b.top, Math.min(110, 40 + n * 10)); const c = $(`[data-d="${dayKey()}"] b`); if (c) c.classList.add("ink"); toast(n > 1 ? `${n} days in a row` : "Day marked as kept"); };
  if ($("#hs")) $("#hs").onclick = () => { S.habit.marks[dayKey()] = "s"; owe(); render(); shame(Math.min(3, run("s")), habitVerdict(), habitLine()); };
  if ($("#paid")) $("#paid").onclick = () => { S.habit.owed = false; S.habit.repairs++; save(); render(); toast("Made up for"); };
}
function viewHabit() {
  const h = S.habit;
  if (!h) return habitForm();
  const today = dayKey(), over = gap(h.start, today) >= 7, k = kept(), n = run("k"), last = h.stage >= h.weeks - 1;
  $("#view").innerHTML = `<h1>${esc(h.app)} training</h1>
  <div class="remark" style="min-height:0">When ${esc(h.trigger)}, I will ${esc(h.instead)}.</div>
  ${petCard()}
  ${habitCard()}
  <h2>${h.stage >= h.weeks ? "Keeping it up" : `Week ${h.stage + 1} of ${h.weeks}`}</h2>
  <div class="reg">${weekDays().map(x => { const m = mark(x), fut = gap(today, x) > 0, [y, mo, d] = x.split("-").map(Number), dt = new Date(y, mo - 1, d);
    return `<button data-d="${x}" class="${m === "k" ? "p" : m === "s" ? "a" : ""}" ${fut ? "disabled" : ""} aria-label="${dt.toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"})}, ${m === "k" ? "kept" : m === "s" ? "slipped" : "not marked"}"><span>${dt.toLocaleDateString(undefined, {weekday: "short"})}</span><b>${m === "k" ? "✓" : m === "s" ? "✗" : x === today ? "?" : ""}</b></button>`; }).join("")}</div>
  <p class="soft" style="margin-top:8px">Tap a day to change it. Unmarked days don't count as kept.</p>
  <p>${k} of 7 days kept. ${k >= NEED ? (last ? "This week is safe." : "You've earned the next step.") : `You need ${NEED} to ${last ? "hold your target" : "move on"}, or you repeat this week.`}${n > 1 ? ` You're on ${n} days in a row.` : ""}${h.repairs ? ` You've made up for ${h.repairs} slip${h.repairs > 1 ? "s" : ""}.` : ""}</p>
  ${over ? `<button class="btn main wide" id="fin">Finish this week</button>` : ""}
  <h2>The plan</h2>
  <ul class="list">${[...Array(h.weeks)].map((_, i) => `<li><span class="n" ${i === h.stage ? 'style="font-weight:700"' : ""}>Week ${i + 1}</span><span class="num" ${i === h.stage ? 'style="font-weight:700"' : ""}>${fmt(stageLimit(h, i))} a day</span><span style="width:72px;text-align:right" class="soft">${i < h.stage ? "Passed" : i === h.stage ? "Now" : ""}</span></li>`).join("")}</ul>
  <label class="f" for="hl">What it says when you break this habit</label>
  <textarea id="hl" rows="7">${esc(h.lines)}</textarea>
  <p class="soft">One roast per line. You can use {name} {app} {instead} {trigger} {time} {limit}. Sound, video and emojis come from the Shaming tab.</p>
  <div class="row"><button class="btn" id="ed">Edit habit</button><button class="btn" id="end">Stop training</button></div>`;
  wireHabitCard(); wirePet();
  $("#hl").oninput = e => { h.lines = e.target.value; save(); };
  document.querySelectorAll("[data-d]").forEach(b => b.onclick = () => {
    const x = b.dataset.d, d = day(x);
    if (d.broke) return toast(`You were caught on ${h.app} that day. It stays a slip.`);
    if ((d.apps[h.app] || 0) > stageLimit(h)) return toast("Your logged time was over the limit. It stays a slip.");
    const m = mark(x); if (m === "k") h.marks[x] = "s"; else if (m === "s") delete h.marks[x]; else h.marks[x] = "k";
    save(); render();
  });
  if ($("#fin")) $("#fin").onclick = () => {
    const won = k >= NEED;
    weekDays().forEach(x => { const m = mark(x); if (m) h.marks[x] = m; }); // freeze before the limit changes
    if (won) h.stage = Math.min(h.weeks, h.stage + 1);
    h.start = today; save(); render(); scrollTo(0, 0);
    if (won) openSheet(`<h2>Week passed</h2><p>You kept ${k} of 7 days. ${h.stage >= h.weeks ? `You've reached your target of ${fmt(h.to)}. Keep marking days so it stays that way.` : `Your new limit is ${fmt(stageLimit(h))} a day.`}</p><button class="btn main" data-close>Start the week</button>`), cheer(innerWidth / 2, innerHeight * .55, 160);
    else shame(k <= 2 ? 3 : 2, habitVerdict(), `{name}, ${k} out of 7. You repeat the week.`);
  };
  $("#ed").onclick = () => habitForm(h);
  $("#end").onclick = () => {
    const s = openSheet(`<h2>Stop training this habit?</h2><p>Your plan and the days you marked will be deleted. Your screen time history${S.pet ? ` and ${esc(S.pet.name)}` : ""} will stay.</p><div class="row"><button class="btn red" id="ok">Stop training</button><button class="btn" data-close>Keep going</button></div>`);
    $("#ok", s).onclick = () => { bankPet(); S.habit = null; save(); s.close(); render(); };
  };
}
function habitForm(h) {
  const v = h || {app: Object.keys(S.apps)[0], from: 90, to: 30, weeks: 4, win: ["22:30", "07:00"], trigger: "", instead: ""};
  $("#view").innerHTML = `<h1>${h ? "Edit your habit" : "Which habit are you breaking?"}</h1>
  ${h ? "" : `<p>One habit at a time. Start from an example or write your own.</p><div class="row">${Object.keys(PRESETS).map(p => `<button class="btn" data-p="${p}">${p}</button>`).join("")}</div>`}
  <label class="f" for="app">App</label><select id="app">${appOpts(v.app)}</select>${newApp}
  <label class="f" for="tr">When does it happen? "When…"</label><input type="text" id="tr" maxlength="60" placeholder="I get into bed" value="${esc(v.trigger)}">
  <label class="f" for="ins">What will you do instead? "I will…"</label><input type="text" id="ins" maxlength="60" placeholder="put the phone on charge across the room" value="${esc(v.instead)}">
  <div class="hm"><div><label class="f" for="fr">Minutes a day now</label><input type="number" id="fr" inputmode="numeric" min="1" max="1440" value="${v.from}"></div><div><label class="f" for="to">Minutes you want</label><input type="number" id="to" inputmode="numeric" min="1" max="1440" value="${v.to}"></div></div>
  <label class="f" for="wk">Get there in</label><select id="wk">${[2, 3, 4, 6, 8].map(n => `<option value="${n}" ${n === v.weeks ? "selected" : ""}>${n} weeks</option>`).join("")}</select>
  <label class="sw"><input type="checkbox" id="wo" ${v.win ? "checked" : ""}>Off-limits hours</label>
  <div class="hm" id="wb" ${v.win ? "" : "hidden"}><div><label class="f" for="w1">From</label><input type="time" id="w1" value="${v.win ? v.win[0] : "22:30"}"></div><div><label class="f" for="w2">Until</label><input type="time" id="w2" value="${v.win ? v.win[1] : "07:00"}"></div></div>
  <div class="row" style="margin-top:20px"><button class="btn main" id="hsave">${h ? "Save habit" : "Start training"}</button>${h ? `<button class="btn" id="hc">Cancel</button>` : ""}</div>`;
  const pick = appPicker($("#view"));
  $("#wo").onchange = e => { $("#wb").hidden = !e.target.checked; };
  document.querySelectorAll("[data-p]").forEach(b => b.onclick = () => { const p = PRESETS[b.dataset.p]; $("#tr").value = p.trigger; $("#ins").value = p.instead; $("#wo").checked = true; $("#wb").hidden = false; [$("#w1").value, $("#w2").value] = p.win; $("#tr").scrollIntoView({block: "center"}); });
  if (h) $("#hc").onclick = render;
  $("#hsave").onclick = () => {
    const trim = s => s.trim().replace(/[.\s]+$/, ""), tr = trim($("#tr").value).replace(/^when\s+/i, ""), ins = trim($("#ins").value).replace(/^(i will|i'll)\s+/i, "");
    const from = Math.round(+$("#fr").value), to = Math.round(+$("#to").value), weeks = +$("#wk").value, w = [$("#w1").value, $("#w2").value];
    if (!tr) return toast("Say when it happens. That's what you're training against.");
    if (!ins) return toast("Say what you'll do instead");
    if (!(from >= 1 && from <= 1440 && to >= 1 && to <= from)) return toast("The minutes you want can't be more than the minutes now");
    if ($("#wo").checked && (!w[0] || !w[1] || w[0] === w[1])) return toast("Set two different off-limits times");
    const app = pick(); if (!app) return;
    const same = h && h.app === app && h.from === from && h.to === to && h.weeks === weeks;
    if (h && h.app !== app) bankPet();
    const base = h && h.app === app ? h : {marks: {}, repairs: 0, owed: false, lines: h ? h.lines : HABIT_LINES};
    S.habit = {...base, app, from, to, weeks, trigger: tr, instead: ins, win: $("#wo").checked ? w : null, stage: same ? h.stage : 0, start: same ? h.start : dayKey()};
    save(); render(); scrollTo(0, 0);
  };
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
  <div class="opts" ${c.emoji ? "" : "hidden"}><input type="text" id="emojis" aria-label="Emojis" value="${esc(c.emojis)}"><label class="f" for="move">How they move</label><select id="move">${Object.entries({rain: "Rain that bounces off the roast", cannon: "Fired from both sides", swarm: "Circle, then fly at your face"}).map(([k, t]) => `<option value="${k}" ${c.move === k ? "selected" : ""}>${t}</option>`).join("")}</select></div>`;
  document.querySelectorAll("[data-l]").forEach(b => b.onclick = () => { stopRec(); S.level = +b.dataset.l; save(); render(); });
  $("#try").onclick = () => { const f = {1: 1, 2: 1.6, 3: 2.2}[l]; shame(l, {app: Object.keys(S.apps)[0] || "Your phone", time: S.limit * f, limit: S.limit}); };
  $("#lines").oninput = e => { c.lines = e.target.value; save(); };
  $("#move").onchange = e => { c.move = e.target.value; save(); };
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
  <ul class="list">${names.map(a => `<li><span class="n">${esc(a)}</span>${S.habit && S.habit.app === a ? `<span class="soft">${fmt(limitOf(a))}, set by your habit</span></li>` : `<input type="number" data-lim="${esc(a)}" aria-label="${esc(a)} limit in minutes" inputmode="numeric" min="0" max="1440" value="${S.apps[a] || ""}" placeholder="none" style="width:84px"><span class="soft">min</span><button class="link" data-del="${esc(a)}" aria-label="Remove ${esc(a)}">Remove</button></li>`}`).join("")}</ul>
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
  <p class="soft">The first two catches in a day are reminders. Three earn a Warning, six a Detention and ten a call to your parents. (Nobody is really called.) During your habit's off-limits hours there are no reminders: it goes straight to Detention.</p>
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
    const s = openSheet(`<h2>Erase everything?</h2><p>Your history, habit, pet, roasts, recordings and videos will be deleted from this phone. This can't be undone.</p><div class="row"><button class="btn red" id="ok">Erase everything</button><button class="btn" data-close>Keep it</button></div>`);
    $("#ok", s).onclick = async () => { await media("readwrite", x => x.clear()).catch(() => {}); S = defaults(); save(); s.close(); render(); toast("Erased"); };
  };
}

/* ---------- start ---------- */
// Browsers only allow sound after a tap, so arrivals from a link get one button first.
function gate(level, v, title, text) {
  clearStage(); const st = $("#stage"); st.className = "l" + level;
  st.innerHTML = `<div class="stamp">${LEVELS[level]}</div><p class="say">${esc(title)}</p><button class="btn">Face it</button>`;
  st.hidden = false; slam($(".stamp", st)); $(".btn", st).onclick = () => shame(level, v, text);
}
function remind(app, n, mine) {
  clearStage(); const st = $("#stage"), h = S.habit; st.className = "l1"; stopShame = clearStage;
  st.innerHTML = `<div class="stamp">Reminder</div><p class="say"></p><button class="btn"></button>`;
  $(".say", st).textContent = `That's ${app} ${n === 1 ? "once" : "twice"} today. ${mine ? `When ${h.trigger.replace(/^I /, "you ")}, you said you'd ${h.instead}.` : "The third time, you get shamed."}`;
  $(".btn", st).textContent = mine ? `I'll ${h.instead}` : "Understood";
  st.hidden = false; slam($(".stamp", st)); $(".btn", st).onclick = tear;
}
function arrive() {
  const q = new URLSearchParams(location.search), app = (q.get("caught") || "").trim().slice(0, 30);
  if (location.search) history.replaceState(null, "", location.pathname);
  if (app) {
    const d = editDay(), n = d.caught[app] = (d.caught[app] || 0) + 1;
    const mine = !!S.habit && S.habit.app === app, banned = mine && offLimits();
    if (banned) { d.broke = true; S.habit.owed = true; }
    const v = verdict(), lv = Math.max(n >= 10 ? 3 : n >= 6 ? 2 : n >= 3 ? 1 : 0, v.level, banned ? 2 : 0);
    d.done = Math.max(d.done || 0, v.level);
    S.tab = "today"; save(); render();
    const hv = {...v, app, habit: mine, time: d.apps[app] || v.time, limit: limitOf(app) || v.limit};
    if (!lv) return remind(app, n, mine);
    gate(lv, hv, banned ? `${app} is off limits right now.` : `${app} again?`, mine ? habitLine() : v.level ? "" : `{name}, you've been on {app} ${n} times today. It hasn't changed since last time.`);
    return;
  }
  if (q.get("shared") && window.caches) {
    S.tab = "today"; render();
    caches.open("shared").then(async c => { const r = await c.match("shot"); if (r) { const b = await r.blob(); await c.delete("shot"); readShot(b); } });
    return;
  }
  const v = verdict();
  if (v.level > (day().done || 0)) { editDay().done = v.level; save(); gate(v.level, v, "We need to talk.", v.habit ? habitLine() : ""); }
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
