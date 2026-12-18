// The phone controller's page script. No build step, no dependencies beyond Socket.IO's client, which the relay serves.
//
// What it sends ('pad': at once for a press or a release, at most every 8 ms for movement, and every 100 ms while nothing
// changes so the game can tell a dropped connection from a still thumb):
//   { q, l: [lx, ly], r: [rx, ry], t: [lt, rt], b: [held buttons], p: [buttons pressed since the last packet],
//     d: [look dx, dy since the last packet, in the game's mouse pixels], w: tilt steering -1..1 or null }
// The game treats it as a controller (src/core/input.js): the names are the Xbox ones its bindings table already uses.
//
// What it gets back ('feedback'): { type: 'state', mode, ... } picks the layout (on foot, driving, the pause menu, the
// title, WASTED) and fills the small readouts; { type: 'rumble', pattern } buzzes the phone where the browser can.
import { makeTilt, gravityFromEuler, gravityFromQuat } from './tilt.js';

const $ = (s) => document.querySelector(s);
const ui = $('#ui');
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const store = {
  get(k, d) { try { const v = localStorage.getItem('runoff.phone.' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('runoff.phone.' + k, String(v)); } catch { /* private mode: settings last for this visit */ } },
};

// ---- settings (kept on the phone) -------------------------------------------------------------------------------------
const S = {
  look: clamp(+store.get('look', 1) || 1, 0.4, 2.2),
  steer: clamp(Math.round(+store.get('steer', 1)) || 0, 0, 2),
  by: store.get('by', 'tilt') === 'touch' ? 'touch' : 'tilt',
  flip: store.get('flip', '0') === '1',
  buzz: store.get('buzz', '1') === '1',
  turned: store.get('turned', '0') === '1',   // the "page is upside down" switch, for a portrait-locked phone
};
const tilt = makeTilt(); tilt.flip = S.flip; tilt.level = S.steer;
// the two first-minute hints ("Move", "Swipe to look") go for good once each thumb has been used
const learn = (what) => { if (!ui.classList.contains('knows-' + what)) { ui.classList.add('knows-' + what); store.set('knows-' + what, 1); } };
for (const what of ['move', 'look']) if (store.get('knows-' + what, '0') === '1') ui.classList.add('knows-' + what);
// Safari reads a swipe in from the left edge as "back". With one more entry in the history that swipe lands on this page.
try { history.pushState(null, '', location.href); window.addEventListener('popstate', () => history.pushState(null, '', location.href)); } catch { /* not allowed: the swipe leaves the page, a reload brings it back */ }

// ---- the surface: landscape, whatever the browser thinks ------------------------------------------------------------
// A phone with rotation locked keeps the page in portrait while it is held sideways. The surface is then turned a
// quarter by the page itself, toward whichever way gravity says is up, and every touch is mapped back onto it.
const L = { W: 0, H: 0, u: 3.6, angle: 0, vw: 0, vh: 0, auto: 90 };
function layout() {
  const vv = window.visualViewport, vw = Math.round(vv?.width || innerWidth), vh = Math.round(vv?.height || innerHeight);
  const portrait = vh > vw * 1.02;
  const angle = portrait ? (S.turned ? -L.auto : L.auto) : 0;
  const W = portrait ? vh : vw, H = portrait ? vw : vh, u = Math.min(H, 560) / 100;
  if (W === L.W && H === L.H && angle === L.angle) return;
  Object.assign(L, { W, H, u, angle, vw, vh });
  const st = getComputedStyle($('#probe')), top = parseFloat(st.paddingTop) || 0, right = parseFloat(st.paddingRight) || 0, bottom = parseFloat(st.paddingBottom) || 0, left = parseFloat(st.paddingLeft) || 0;
  // the notch and home-bar insets, as the surface's own left, right, top and bottom
  const [sl, sr, stp, sb] = angle === 90 ? [top, bottom, right, left] : angle === -90 ? [bottom, top, left, right] : [left, right, top, bottom];
  const r = ui.style;
  r.setProperty('--W', W + 'px'); r.setProperty('--H', H + 'px'); r.setProperty('--u', u + 'px');
  r.setProperty('--sl', sl + 'px'); r.setProperty('--sr', sr + 'px'); r.setProperty('--st', stp + 'px'); r.setProperty('--sb', sb + 'px');
  r.transform = angle === 90 ? `translate(${vw}px, 0) rotate(90deg)` : angle === -90 ? `translate(0, ${vh}px) rotate(-90deg)` : '';
  ui.classList.toggle('turned', angle !== 0);
  releaseAll();
}
// a point on the page -> a point on the surface; and the same for a movement
const toUI = (x, y) => (L.angle === 90 ? [y, L.vw - x] : L.angle === -90 ? [L.vh - y, x] : [x, y]);
const toUIDelta = (dx, dy) => (L.angle === 90 ? [dy, -dx] : L.angle === -90 ? [-dy, dx] : [dx, dy]);
window.addEventListener('resize', layout);
window.visualViewport?.addEventListener('resize', layout);
window.addEventListener('orientationchange', () => setTimeout(layout, 60));

// ---- the connection --------------------------------------------------------------------------------------------------
const code = new URLSearchParams(location.search).get('k') || '';
const net = { socket: null, slot: false, game: false, denied: null, rtt: null, sent: 0 };
const game = { mode: 'title', busy: false };   // the last state the game sent
let started = false;
function connect() {
  if (typeof io !== 'function') { gateNote('The controller could not load. Reload this page.'); return; }
  const socket = net.socket = io({ path: '/__phone/io', transports: ['websocket', 'polling'] });
  socket.on('connect', () => { net.denied = null; socket.emit('register', 'controller', { k: code }); refresh(); });
  socket.on('disconnect', () => { net.slot = false; net.game = false; releaseAll(); refresh(); });
  socket.on('connect_error', () => refresh());
  socket.on('slot', () => { net.slot = true; refresh(); });
  socket.on('slot-denied', ({ reason }) => { net.slot = false; net.denied = reason; refresh(); });
  socket.on('presence', (p) => { const was = net.game; net.game = p.game > 0; if (net.game && !was) buzz(15); refresh(); });
  // the game times the round trip; a one-way timestamp would need the two clocks to agree
  socket.on('ping-probe', (d) => socket.emit('pong-probe', d));
  socket.on('feedback', onFeedback);
}

// ---- what is held -----------------------------------------------------------------------------------------------------
const P = { lx: 0, ly: 0, rx: 0, ry: 0, dx: 0, dy: 0, taps: new Set() };
const K = { fire: false, aim: false, gas: false, brake: false, hand: false, sprint: false, wheel: false };
let seq = 0, lastSend = 0, timer = 0;
const MIN_MS = 8, BEAT_MS = 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
function packet() {
  const car = game.mode === 'car', foot = game.mode === 'foot';
  const b = [];
  if (foot && K.sprint) b.push('A');
  if (foot && K.wheel) b.push('LB');
  if (car && K.hand) b.push('B');
  const useTilt = car && steerMode() === 'tilt';
  const pkt = {
    q: ++seq, l: [r3(P.lx), r3(P.ly)], r: [r3(P.rx), r3(P.ry)],
    t: [foot ? +K.aim : car ? +K.brake : 0, foot ? +K.fire : car ? +K.gas : 0],
    b, p: [...P.taps], d: [r3(P.dx), r3(P.dy)], w: useTilt ? r3(tilt.read(performance.now())) : null,
  };
  P.taps.clear(); P.dx = P.dy = 0;
  return pkt;
}
function flush() {
  if (timer) { clearTimeout(timer); timer = 0; }
  if (!net.socket?.connected || !net.slot) { P.taps.clear(); P.dx = P.dy = 0; return; }
  net.socket.emit('pad', packet()); lastSend = performance.now(); net.sent++;
}
// Something changed. A press or a release (now = true) goes out inside the touch event itself, never from a timer:
// Chrome holds every timer back for about 100 ms after a finger lands (measured: a 5 ms timer set in pointerdown ran
// 101 ms later), which would be a tenth of a second on every button. Movement goes out at once too unless a packet
// left less than MIN_MS ago; then it rides with the next movement, or a short timer if none follows.
function mark(now = false) {
  const since = performance.now() - lastSend;
  if (now || since >= MIN_MS) flush(); else if (!timer) timer = setTimeout(flush, MIN_MS - since);
}
setInterval(() => { if (performance.now() - lastSend > BEAT_MS - 10) flush(); }, 50);

// (only after Start has been tapped: a browser refuses to vibrate before the user has touched the page)
const buzz = (p) => { if (S.buzz && started && navigator.vibrate) { try { navigator.vibrate(p); } catch { /* not allowed */ } } };

// ---- touch ------------------------------------------------------------------------------------------------------------
const ptrs = new Map();   // pointerId -> { kind, el, x0, y0, x, y, t0, ... } in surface coordinates
const stick = $('#stick'), knob = stick.querySelector('.knob'), weaponEl = $('.weapon'), steerKnob = $('.zone.steer .track i');
const HOLD_MS = 230;
function lookBy(dux, duy, dtMs) {
  // surface pixels -> the game's mouse pixels: the same swipe turns the view as far on any size of phone; a fast swipe
  // turns a little further than its length (so a flick gets him round), a slow one aims finely; aiming is slower
  const u = L.u, v = Math.hypot(dux, duy) / u / Math.max(dtMs, 4) * 1000;   // speed in u a second
  const gain = (9 / u) * S.look * (1 + 0.5 * clamp((v - 120) / 400, 0, 1)) * (game.mode === 'foot' && K.aim ? 0.55 : 1);
  P.dx += dux * gain; P.dy += duy * gain * 0.8;
}
function setStick(o) {
  const R = 14 * L.u, base = o ? [o.x0, o.y0] : null;
  if (!o) { P.lx = P.ly = 0; K.sprint = false; stick.classList.remove('live', 'sprint'); stick.style.left = stick.style.top = ''; knob.style.transform = ''; return; }
  const dx = o.x - o.x0, dy = o.y - o.y0, len = Math.hypot(dx, dy), dead = 0.12 * R;
  const mag = len <= dead ? 0 : Math.min(1, (len - dead) / (R - dead)), nx = len ? dx / len : 0, ny = len ? dy / len : 0;
  P.lx = nx * mag; P.ly = ny * mag;
  // pushed well past the ring, mostly forward: sprint, until the thumb comes back inside it
  const up = len ? Math.acos(clamp(-ny, -1, 1)) : Math.PI;
  K.sprint = K.sprint ? len > 1.2 * R && up < 1.25 : len > 1.5 * R && up < 0.95;
  const shown = K.sprint ? Math.min(len, 1.75 * R) : Math.min(len, R);
  stick.style.left = base[0] + 'px'; stick.style.top = base[1] + 'px';
  knob.style.transform = `translate(${nx * shown}px, ${ny * shown}px)`;
  stick.classList.add('live'); stick.classList.toggle('sprint', K.sprint);
}
function setSteer(o) {
  if (!o) { if (game.mode === 'car') P.lx = 0; steerKnob.style.transform = ''; return; }
  const half = o.half, v = clamp((o.x - o.cx) / half, -1, 1);
  P.lx = v; steerKnob.style.transform = `translateX(${v * half}px)`;
}
function setWheelPick(o) {
  const pick = $('#pick'), dot = pick.firstElementChild;
  if (!o || !o.wheel) { P.rx = P.ry = 0; K.wheel = false; weaponEl.classList.remove('wheel'); pick.classList.remove('on'); dot.style.transform = ''; return; }
  const R = 10 * L.u, dx = o.x - o.x0, dy = o.y - o.y0, len = Math.hypot(dx, dy), k = len > R ? R / len : 1;
  P.rx = dx * k / R; P.ry = dy * k / R; K.wheel = true;
  weaponEl.classList.add('wheel'); pick.classList.add('on'); pick.style.left = o.x0 + 'px'; pick.style.top = o.y0 + 'px'; dot.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
}
function onDown(e) {
  if (e.target.closest('input')) return;   // (the settings slider is the browser's own)
  e.preventDefault();
  const el = e.target.closest('[data-c]'); if (!el || !ui.contains(el)) return;
  const kind = el.dataset.c; if (kind === 'act') return;   // (settings and Start act on the click, see below)
  if ($('#sheet').classList.contains('open')) return;
  const [x, y] = toUI(e.clientX, e.clientY), o = { kind, el, x0: x, y0: y, x, y, t0: performance.now(), tm: performance.now() };
  // one thumb per stick, per slider and per weapon pick
  for (const p of ptrs.values()) if ((kind === 'move' || kind === 'steer' || kind === 'weapon') && p.kind === kind) return;
  ptrs.set(e.pointerId, o);
  try { el.setPointerCapture(e.pointerId); } catch { /* a synthetic event has nothing to capture */ }
  // (a press also counts as a tap of its button, so a press and release that reach the game between two of its frames
  // still fires once)
  if (kind === 'hold') { K[el.dataset.k] = true; if (el.dataset.k === 'fire') P.taps.add('RT'); el.classList.add('down'); buzz(8); }
  else if (kind === 'toggle') { K[el.dataset.k] = !K[el.dataset.k]; el.classList.toggle('on', K[el.dataset.k]); buzz(8); }
  else if (kind === 'tap') { P.taps.add(el.dataset.pad); el.classList.add('down'); buzz(10); }
  else if (kind === 'move') {
    // the ring is kept on the surface, so a thumb that lands at the very edge still has room to pull back
    const R = 14 * L.u; o.x0 = clamp(x, R * 0.9, L.W); o.y0 = clamp(y, R * 0.9, L.H - R * 0.6); setStick(o); learn('move');
  } else if (kind === 'steer') { const r = el.querySelector('.track').getBoundingClientRect(), a = toUI(r.left, r.top), b = toUI(r.right, r.bottom); o.cx = (a[0] + b[0]) / 2; o.half = Math.abs(b[0] - a[0]) / 2 - 6.5 * L.u; setSteer(o); }
  else if (kind === 'weapon') { el.classList.add('down'); o.hold = setTimeout(() => { if (ptrs.get(e.pointerId) === o) { o.wheel = true; setWheelPick(o); buzz(14); mark(true); } }, HOLD_MS); }
  mark(true);
}
function onMove(e) {
  const o = ptrs.get(e.pointerId); if (!o) return;
  e.preventDefault();
  const [x, y] = toUI(e.clientX, e.clientY), now = performance.now(), dux = x - o.x, duy = y - o.y;
  o.x = x; o.y = y;
  if (o.kind === 'look' || (o.kind === 'hold' && o.el.dataset.look !== undefined)) { lookBy(dux, duy, now - o.tm); if (Math.hypot(x - o.x0, y - o.y0) > 8 * L.u) learn('look'); }
  else if (o.kind === 'move') setStick(o);
  else if (o.kind === 'steer') setSteer(o);
  else if (o.kind === 'weapon') { if (!o.wheel && Math.hypot(x - o.x0, y - o.y0) > 3 * L.u) { clearTimeout(o.hold); o.wheel = true; buzz(14); } if (o.wheel) setWheelPick(o); }
  o.tm = now; mark();
}
function onUp(e) {
  const o = ptrs.get(e.pointerId); if (!o) return;
  ptrs.delete(e.pointerId);
  if (o.kind === 'hold') { K[o.el.dataset.k] = false; o.el.classList.remove('down'); }
  else if (o.kind === 'tap') o.el.classList.remove('down');
  else if (o.kind === 'move') setStick(null);
  else if (o.kind === 'steer') setSteer(null);
  else if (o.kind === 'weapon') { clearTimeout(o.hold); o.el.classList.remove('down'); if (o.wheel) setWheelPick(null); else P.taps.add('Right'); }
  mark(true);
}
// everything let go (the layout changed, the page was hidden, the connection dropped): nothing may stay held
function releaseAll() {
  for (const o of ptrs.values()) { clearTimeout(o.hold); o.el.classList.remove('down'); }
  ptrs.clear(); setStick(null); setSteer(null); setWheelPick(null);
  K.fire = K.gas = K.brake = K.hand = K.sprint = K.wheel = false; P.lx = P.ly = P.rx = P.ry = 0;
  mark(true);
}
ui.addEventListener('pointerdown', onDown, { passive: false });
window.addEventListener('pointermove', onMove, { passive: false });
window.addEventListener('pointerup', onUp); window.addEventListener('pointercancel', onUp);
// the page never scrolls, zooms or selects
document.addEventListener('touchmove', (e) => { if (!e.target.closest?.('input')) e.preventDefault(); }, { passive: false });
for (const ev of ['gesturestart', 'gesturechange', 'contextmenu', 'dblclick', 'selectstart']) document.addEventListener(ev, (e) => e.preventDefault());
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); else keepAwake(); });
window.addEventListener('blur', releaseAll);

// ---- motion: the tilt steering ----------------------------------------------------------------------------------------
const motion = { asked: false, ok: false, source: null, hz: 0, n: 0, n0: 0, mark: performance.now(), why: '' };
function onOrientation(e) {
  if (e.beta === null && e.gamma === null) return;   // (some phones send empty events until the sensor wakes)
  if (motion.source === null) motion.source = e.type; if (e.type !== motion.source) return;   // one stream, not two interleaved
  feedTilt(gravityFromEuler(e.beta || 0, e.gamma || 0));
}
function feedTilt(g) {
  const now = performance.now();
  tilt.sample(g, now); motion.ok = true; motion.n++;
  // a portrait-locked phone: turn the surface to stand upright, once the reading has held for half a second
  const want = tilt.uprightTurn();
  if (want && want !== L.auto) { if (!motion.turnAt) motion.turnAt = now; else if (now - motion.turnAt > 500 && !ptrs.size) { L.auto = want; motion.turnAt = 0; layout(); } } else motion.turnAt = 0;
  if (game.mode === 'car' && steerMode() === 'tilt') mark();
}
async function askMotion() {
  motion.asked = true;
  if (!window.isSecureContext) { motion.why = 'Tilt steering needs the https address from the QR code.'; return; }
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const s = await DeviceOrientationEvent.requestPermission();   // (iPhone: asks once, and only from a tap)
      if (s !== 'granted') { motion.why = 'Motion access was not allowed, so steering is by sliding.'; return; }
    }
  } catch { motion.why = 'Motion access was not allowed, so steering is by sliding.'; return; }
  window.addEventListener('deviceorientation', onOrientation, true);
  // nothing after a second and a half: some Android browsers only have the newer sensor interface
  setTimeout(() => {
    if (motion.n) return;
    const Ctor = window.RelativeOrientationSensor || window.AbsoluteOrientationSensor;
    if (!Ctor) { motion.why = 'This phone reports no motion, so steering is by sliding.'; refresh(); return; }
    try {
      const sensor = new Ctor({ frequency: 60, referenceFrame: 'device' });
      sensor.addEventListener('reading', () => { if (sensor.quaternion) feedTilt(gravityFromQuat(sensor.quaternion)); });
      sensor.addEventListener('error', () => { motion.why = 'This phone reports no motion, so steering is by sliding.'; refresh(); });
      sensor.start();
    } catch { motion.why = 'This phone reports no motion, so steering is by sliding.'; refresh(); }
  }, 1500);
}
// tilting when it is chosen and working, sliding otherwise: the car can always be steered
const steerMode = () => (S.by === 'tilt' && motion.ok && performance.now() - tilt.at < 2000 ? 'tilt' : 'touch');

let wakeLock = null;
async function keepAwake() { try { if ('wakeLock' in navigator && !document.hidden) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* the screen may dim; nothing else changes */ } }
async function goFullscreen() {
  try { if (!document.fullscreenElement && document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* iPhone has no fullscreen for pages */ }
  try { await screen.orientation?.lock?.('landscape'); } catch { /* not allowed: the surface turns itself instead */ }
}

// ---- what the game says ----------------------------------------------------------------------------------------------
const stars = $('#stars'); stars.innerHTML = '<svg viewBox="0 0 24 24"><path d="m12 2.4 2.9 6 6.6.9-4.8 4.6 1.1 6.6-5.8-3.2-5.8 3.2 1.1-6.6L2.5 9.3l6.6-.9z"/></svg>'.repeat(5);
function onFeedback(m) {
  if (!m) return;
  if (m.type === 'rumble') { buzz(m.pattern); return; }
  if (m.type !== 'state') return;
  const before = game.mode;
  Object.assign(game, m);
  if (typeof m.rtt === 'number') net.rtt = m.rtt;
  // a new layout: nothing stays held across it, and the aim switch goes back to off when he is no longer on foot
  if (game.mode !== before) { releaseAll(); if (game.mode !== 'foot') { K.aim = false; $('.btn.aim').classList.remove('on'); } }
  refresh();
}
let toastTimer = 0;
function toast(text) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 1800); }
function gateNote(text) { $('#gate-note').textContent = text || ''; }

function refresh() {
  const linked = !!net.socket?.connected && net.slot, playing = started && linked && net.game;
  const mode = playing ? (['foot', 'car', 'menu', 'title', 'down'].includes(game.mode) ? game.mode : 'title') : 'gate';
  if (ui.dataset.mode !== mode) { ui.dataset.mode = mode; releaseAll(); }
  ui.classList.toggle('busy', !!game.busy);
  // the first screen: one of four things to say
  const go = $('#go'), h = $('#gate-h'), p = $('#gate-p');
  if (net.denied === 'code') { h.textContent = 'Scan the code again'; p.textContent = 'This address is out of date. Scan the QR code on the game once more.'; go.style.display = 'none'; }
  else if (net.denied === 'replaced') { h.textContent = 'Another phone took over'; p.textContent = 'Only one phone plays at a time.'; go.style.display = ''; go.textContent = 'Take it back'; go.disabled = false; }
  else if (!started) { h.textContent = 'Hold your phone sideways'; p.textContent = 'Left thumb moves. Right thumb looks and shoots. In a car, tilt the phone to steer.'; go.style.display = ''; go.textContent = 'Start'; go.disabled = false; }
  else if (!linked) { h.textContent = 'Connecting'; p.textContent = 'Looking for the game on your computer. Both need to be on the same Wi-Fi.'; go.style.display = 'none'; }
  else { h.textContent = 'Waiting for the game'; p.textContent = 'Open the game on your computer. This screen changes as soon as it is there.'; go.style.display = 'none'; }
  gateNote(started ? motion.why : '');
  // the connection, top left
  const n = $('#net'); n.className = !net.socket?.connected ? '' : playing ? 'linked' : 'waiting';   // (not "ok": that is the menu's Select button's class)
  n.querySelector('span').textContent = !net.socket?.connected ? 'Offline' : !playing ? 'Waiting' : net.rtt != null ? Math.round(net.rtt) + ' ms' : 'Connected';
  // readouts
  $('#hp i').style.width = Math.round(clamp(game.hp ?? 1, 0, 1) * 100) + '%'; $('#hp').classList.toggle('low', (game.hp ?? 1) < 0.35);
  [...stars.children].forEach((s, i) => s.classList.toggle('on', i < (game.stars || 0)));
  $('#speed b').textContent = String(game.mph ?? 0);
  $('#w-name').textContent = game.wpn || 'Fists'; $('#w-ammo').textContent = game.ammo || '';
  $('.btn.car').classList.toggle('ready', !!game.canEnter); $('.btn.car').classList.toggle('dim', !game.canEnter);
  $('.btn.out').classList.toggle('ready', !!game.canExit);
  $('.btn.reload').classList.toggle('dim', !game.gun); $('.btn.aim').classList.toggle('dim', false);
  $('#down-word').textContent = game.word || 'Wasted';
  $('#title-sub').textContent = game.title ? game.title + ' · you are the controller' : 'You are the controller';
  ui.dataset.steer = steerMode();
  // settings
  $('#s-look').value = S.look; $('#o-look').textContent = S.look.toFixed(1) + '×';
  for (const b of document.querySelectorAll('#s-steer button')) b.classList.toggle('on', +b.dataset.v === S.steer);
  for (const b of document.querySelectorAll('#s-mode button')) b.classList.toggle('on', b.dataset.v === S.by);
  $('#s-flip').classList.toggle('on', S.flip); $('#s-flip').textContent = S.flip ? 'Flipped' : 'Flip it';
  $('#s-buzz').classList.toggle('on', S.buzz); $('#s-buzz').textContent = S.buzz ? 'On' : 'Off';
}

// ---- settings and Start: these act on the click, which is what a browser counts as the user's say-so -----------------
ui.addEventListener('click', async (e) => {
  const seg = e.target.closest('.seg button');
  if (seg) {
    if (seg.parentElement.id === 's-steer') { S.steer = +seg.dataset.v; tilt.level = S.steer; store.set('steer', S.steer); }
    else { S.by = seg.dataset.v; store.set('by', S.by); if (S.by === 'tilt' && !motion.asked) await askMotion(); }
    buzz(8); refresh(); return;
  }
  const el = e.target.closest('[data-c="act"]');
  if (!el) { if (e.target.id === 'sheet') $('#sheet').classList.remove('open'); return; }
  const act = el.dataset.act; if (act !== 'go') buzz(8);
  if (act === 'go') {
    el.disabled = true;
    if (net.denied === 'replaced') { net.denied = null; net.socket.emit('register', 'controller', { k: code }); }
    started = true;
    if (!motion.asked) await askMotion();
    keepAwake(); goFullscreen();
    refresh();
  } else if (act === 'sheet') { $('#sheet').classList.toggle('open'); releaseAll(); }
  else if (act === 'flip') { S.flip = !S.flip; tilt.flip = S.flip; store.set('flip', S.flip ? 1 : 0); refresh(); }
  else if (act === 'buzz') { S.buzz = !S.buzz; store.set('buzz', S.buzz ? 1 : 0); if (S.buzz) buzz(20); refresh(); }
  else if (act === 'turn') { S.turned = !S.turned; store.set('turned', S.turned ? 1 : 0); layout(); }
  else if (act === 'key') { net.socket?.emit('command', { type: 'key', code: el.dataset.code }); toast(el.textContent); }
});
$('#s-look').addEventListener('input', (e) => { S.look = clamp(+e.target.value || 1, 0.4, 2.2); store.set('look', S.look); $('#o-look').textContent = S.look.toFixed(1) + '×'; });

// ---- drawing that follows the hands: the wheel, and the small print in settings ------------------------------------------
const horizon = $('#wheel .horizon'), arc = $('#wheel .arc'), tip = $('#wheel .tip');
function draw() {
  requestAnimationFrame(draw);
  const now = performance.now();
  if (now - motion.mark >= 1000) { motion.hz = Math.round((motion.n - motion.n0) * 1000 / (now - motion.mark)); motion.n0 = motion.n; motion.mark = now; if (steerMode() !== ui.dataset.steer) refresh(); }
  if (ui.dataset.mode === 'car' && ui.dataset.steer === 'tilt') {
    const v = tilt.read(now), a = v * 62 * Math.PI / 180, r = 46;
    // the amber line stays level with the ground while the phone turns under it
    horizon.setAttribute('transform', `rotate(${(-tilt.bank * (S.flip ? -1 : 1)).toFixed(1)})`);
    arc.setAttribute('d', Math.abs(v) < 0.01 ? '' : `M0 ${-r} A${r} ${r} 0 0 ${v > 0 ? 1 : 0} ${(Math.sin(a) * r).toFixed(1)} ${(-Math.cos(a) * r).toFixed(1)}`);
    tip.textContent = tilt.side ? 'Tilt to steer' : 'Tip the screen toward you';
  }
  if ($('#sheet').classList.contains('open')) {
    let tr = 'offline'; try { tr = net.socket.io.engine.transport.name; } catch { /* not connected */ }
    $('#diag').textContent = `${tr} · ${net.rtt != null ? Math.round(net.rtt) + ' ms' : '-- ms'} · motion ${motion.ok ? motion.hz + ' Hz' : 'off'} · tilt ${tilt.side ? tilt.bank.toFixed(0) + '°' : '--'}`;
  }
}

layout(); refresh(); connect(); requestAnimationFrame(draw);
// for the checks in tools/phone.mjs (reads only)
window.__phone = { P, K, L, S, net, game, tilt, motion, steerMode };
