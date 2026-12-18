// The phone controller, game side. The phone's page (phone/) sends its sticks and buttons through the dev server's relay
// (tools/phone-server.js); this module feeds them to the input layer as a controller (src/core/input.js, input.remote),
// tells the phone what the game is doing so it can show the right layout, and draws the QR code that connects a phone.
//
//   K (or the pause menu's "Phone controller")  the QR code. Scan it with the phone's camera, on the same Wi-Fi.
//   ?phone=0   off for this page.   ?phone=1   on in the fixed-step test pages too (tools/phone.mjs).
//
// Only on the dev server: a build has no relay, so there this module does nothing (the plugin defines __RUNOFF_PHONE__).
// Test pages leave it off unless asked, so the other suites never open a connection.
/* global __RUNOFF_PHONE__, io */
import { hit } from '../game/bindings.js';

const IO_PATH = '/__phone/io';
const FONT = '"Avenir Next Condensed", "DIN Condensed", "Roboto Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
// what a phone may send: the controller's button names, and three keys from its settings sheet
const BUTTONS = new Set(['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right']);
const KEYS = new Set(['KeyT', 'KeyY', 'KeyV']);
const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0);

const CSS = `
#phone-ui { position: fixed; inset: 0; z-index: 35; pointer-events: none; font-family: ${FONT}; color: #f4f1ea; font-size: max(1vh, 6px); font-weight: 600; -webkit-font-smoothing: antialiased; user-select: none; }
#phone-ui .lbl { font-size: 1.5em; letter-spacing: .2em; color: #ffb056; text-transform: uppercase; font-weight: 700; white-space: nowrap; }
#phone-ui kbd { display: inline-block; font: inherit; color: #17130c; background: #f4f1ea; padding: .04em .45em; font-weight: 700; letter-spacing: .06em; margin-right: .4em; }
#phone-panel { position: absolute; right: 4vw; top: 50%; transform: translate(2em, -50%); width: 44em; padding: 2.6em 3em 2.4em 3.2em; background: rgba(8,10,14,.9); box-shadow: inset .3em 0 0 #ffb056;
  clip-path: polygon(0 0, calc(100% - 1.6em) 0, 100% 1.6em, 100% 100%, 0 100%); opacity: 0; visibility: hidden; transition: opacity .18s ease-out, transform .22s cubic-bezier(.2,.9,.25,1), visibility 0s .22s; pointer-events: auto; }
#phone-panel.on { opacity: 1; visibility: visible; transform: translate(0, -50%); transition: opacity .18s ease-out, transform .22s cubic-bezier(.2,.9,.25,1), visibility 0s; }
#phone-panel h2 { margin: .35em 0 .7em; font-size: 4.2em; letter-spacing: .05em; line-height: 1; font-weight: 700; text-transform: uppercase; }
#phone-panel .qr { display: block; width: 26em; height: 26em; background: #fff; padding: 1em; box-sizing: border-box; image-rendering: pixelated; }
#phone-panel .qr[src=""] { visibility: hidden; }
#phone-panel ol { margin: 1.6em 0 0; padding: 0; list-style: none; counter-reset: s; font-size: 1.9em; line-height: 1.25; color: rgba(244,241,234,.86); }
#phone-panel li { counter-increment: s; position: relative; padding-left: 1.9em; margin-bottom: .5em; }
#phone-panel li::before { content: counter(s); position: absolute; left: 0; top: .05em; width: 1.3em; height: 1.3em; line-height: 1.3em; text-align: center; background: #ffb056; color: #17130c; font-weight: 700; font-size: .86em; }
#phone-panel .url { margin-top: 1.2em; font: 600 1.5em/1.3 ui-monospace, Menlo, monospace; color: rgba(244,241,234,.62); word-break: break-all; user-select: text; }
#phone-panel .other { margin-top: .6em; background: none; border: 1px solid rgba(244,241,234,.3); color: rgba(244,241,234,.8); font: inherit; font-size: 1.4em; letter-spacing: .12em; text-transform: uppercase; font-weight: 700; padding: .3em .8em; cursor: pointer; }
#phone-panel .st { display: flex; align-items: center; gap: .7em; margin-top: 1.5em; font-size: 2em; letter-spacing: .14em; text-transform: uppercase; font-weight: 700; }
#phone-panel .st i { width: .7em; height: .7em; border-radius: 50%; background: #ffb056; animation: phone-blink 1.2s ease-in-out infinite; }
#phone-panel.linked .st i { background: #6fdc8c; box-shadow: 0 0 .8em rgba(111,220,140,.7); animation: none; }
#phone-panel .close { position: absolute; right: 2.4em; top: 2.2em; font-size: 1.5em; letter-spacing: .16em; text-transform: uppercase; font-weight: 700; color: rgba(244,241,234,.55); cursor: pointer; background: none; border: 0; font-family: inherit; }
#phone-hint { position: absolute; right: 4vw; top: 5vh; font-size: 1.7em; letter-spacing: .16em; text-transform: uppercase; font-weight: 700; color: rgba(244,241,234,.62); background: rgba(8,10,14,.6); padding: .5em 1em .5em .7em;
  clip-path: polygon(0 0, calc(100% - .6em) 0, 100% .6em, 100% 100%, 0 100%); opacity: 0; transition: opacity .3s; pointer-events: auto; cursor: pointer; }
#phone-hint.on { opacity: 1; }
#phone-hint.linked { color: #6fdc8c; }
#phone-sound { position: absolute; left: 50%; top: 9vh; transform: translateX(-50%); font-size: 1.8em; letter-spacing: .16em; text-transform: uppercase; font-weight: 700; background: rgba(8,10,14,.78); padding: .5em 1.1em; box-shadow: inset .18em 0 0 #ffb056; opacity: 0; transition: opacity .3s; white-space: nowrap; }
#phone-sound.on { opacity: 1; }
@keyframes phone-blink { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
html.vertical #phone-panel { right: 50%; transform: translate(50%, -50%); font-size: max(.62vw, 5px); }
`;

export function makePhone(G) {
  const api = { available: false, connected: false, rtt: null, panel: false, open() {}, close() {}, toggle() {}, update() {} };
  // (a showcase that is played, like the prototype street at ?show=proto, sets G.phoneHost and fills G.game.world
  // with the few fields state() below reads; it is a test page by its URL but wants the phone all the same)
  const wanted = typeof __RUNOFF_PHONE__ !== 'undefined' && __RUNOFF_PHONE__ && G.params.phone !== '0' && (!G.testMode || G.params.phone === '1' || !!G.phoneHost) && (!!G.mods.game || !!G.phoneHost);
  if (!wanted) return api;
  api.available = true;
  const I = G.input, world = () => G.game?.world;
  let socket = null, pairing = null, urlIndex = 0, used = false;
  try { used = localStorage.getItem('runoff.phone.used') === '1'; } catch { /* no storage: ask every time */ }

  // ---- the QR panel, and two small lines: "K: phone" on the title screen, "click for sound" when a phone started the game
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const root = document.createElement('div'); root.id = 'phone-ui';
  root.innerHTML = `<div id="phone-panel"><button class="close" type="button"><kbd>K</kbd>Close</button><div class="lbl">Phone controller</div><h2>Scan to play<br>with your phone</h2>
    <img class="qr" alt="QR code for the phone controller" src=""><ol><li>Put the phone on the same Wi-Fi as this computer.</li><li>Point its camera at the code and open the link.</li>
    <li class="cert">The first time, the phone warns that the connection is not private. Choose <b>Show details</b>, then <b>visit this website</b> (iPhone), or <b>Advanced</b>, then <b>Proceed</b> (Android).</li></ol>
    <div class="url"></div><button class="other" type="button" hidden>Try another address</button><div class="st"><i></i><span>Waiting for a phone</span></div></div>
    <div id="phone-hint"><kbd>K</kbd><span>Play with your phone</span></div><div id="phone-sound">Click this window once for sound</div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s), panel = $('#phone-panel'), hint = $('#phone-hint'), sound = $('#phone-sound');
  function paintPanel() {
    panel.classList.toggle('linked', api.connected);
    $('.st span').textContent = api.connected ? 'Phone connected' + (api.rtt != null ? ' · ' + Math.round(api.rtt) + ' ms' : '') : pairing && !pairing.ok ? 'Could not start: ' + pairing.error : 'Waiting for a phone';
    const u = pairing?.urls?.[urlIndex % (pairing.urls.length || 1)];
    $('.qr').src = u ? u.qr : ''; $('.url').textContent = u ? u.url : '';
    $('.other').hidden = !(pairing?.urls?.length > 1);
    $('.cert').style.display = pairing && pairing.secure === false ? 'none' : '';
    hint.classList.toggle('linked', api.connected); hint.querySelector('span').textContent = api.connected ? 'Phone connected' : 'Play with your phone';
  }
  async function loadPairing() {
    try { pairing = await (await fetch('/__phone/pairing', { cache: 'no-store', headers: { 'X-Runoff-Phone': '1' } })).json(); } catch (e) { pairing = { ok: false, error: String(e && e.message || e) }; }
    paintPanel(); return pairing;
  }
  let closeAt = 0;
  api.open = () => { api.panel = true; panel.classList.add('on'); closeAt = 0; paintPanel(); if (!pairing || !pairing.ok) loadPairing(); };
  api.close = () => { api.panel = false; panel.classList.remove('on'); };
  api.toggle = () => (api.panel ? api.close() : api.open());
  api.pairing = () => pairing || loadPairing();
  $('.close').addEventListener('click', api.close); hint.addEventListener('click', (e) => { e.stopPropagation(); api.toggle(); });
  $('.other').addEventListener('click', () => { urlIndex++; paintPanel(); });
  panel.addEventListener('click', (e) => e.stopPropagation());

  // ---- the relay ------------------------------------------------------------------------------------------------------
  const pings = new Map(); let pingId = 0;
  function connect() {
    socket = io({ path: IO_PATH, transports: ['websocket', 'polling'] });
    socket.on('connect', () => { socket.emit('register', 'game'); lastSent = ''; });
    socket.on('presence', (p) => {
      const was = api.connected; api.connected = p.controller > 0;
      if (api.connected && !was) {
        try { localStorage.setItem('runoff.phone.used', '1'); } catch { /* fine */ } used = true;
        const w = world(); if (w && w.mission.phase !== 'title') w.hud.toast('Phone connected');
        if (api.panel) closeAt = performance.now() + 1300;   // (the panel shows "connected" for a moment, then gets out of the way)
        lastSent = '';
      } else if (!api.connected && was) { I.remote.drop(); api.rtt = null; const w = world(); if (w && w.mission.phase !== 'title') w.hud.toast('Phone disconnected'); }
      paintPanel();
    });
    socket.on('disconnect', () => { api.connected = false; I.remote.drop(); paintPanel(); });
    // the phone's state: a controller's sticks, triggers and buttons (the names are checked; anything else is dropped)
    socket.on('pad', (p) => {
      if (!p || typeof p !== 'object') return;
      const l = p.l || [], r = p.r || [], t = p.t || [], d = p.d || [];
      I.remote.set({ lx: num(l[0], -1, 1), ly: num(l[1], -1, 1), rx: num(r[0], -1, 1), ry: num(r[1], -1, 1), lt: num(t[0], 0, 1), rt: num(t[1], 0, 1),
        held: Array.isArray(p.b) ? p.b.filter((b) => BUTTONS.has(b)) : [], wheel: typeof p.w === 'number' ? num(p.w, -1, 1) : null });
      if (Array.isArray(p.p)) for (const b of p.p) if (BUTTONS.has(b)) I.remote.press(b);
      const dx = num(d[0], -4000, 4000), dy = num(d[1], -4000, 4000); if (dx || dy) I.remote.look(dx, dy);
      api.packets++;
    });
    socket.on('command', (c) => { if (c && c.type === 'key' && KEYS.has(c.code)) I.remote.key(c.code); });
    socket.on('pong-probe', (d) => { const t0 = pings.get(d && d.id); if (t0 === undefined) return; pings.delete(d.id); api.rtt = api.rtt == null ? performance.now() - t0 : api.rtt * 0.7 + (performance.now() - t0) * 0.3; if (api.panel) paintPanel(); });
  }
  api.packets = 0;
  const script = document.createElement('script'); script.src = IO_PATH + '/socket.io.js';
  script.onload = () => { try { connect(); } catch (e) { console.warn('[phone] relay unavailable: ' + (e && e.message || e)); } };
  script.onerror = () => { api.available = false; root.remove(); };
  document.head.appendChild(script);
  if (used) loadPairing();   // (a phone that still has the page open reconnects by itself once its server is up)

  // ---- what the phone is told ------------------------------------------------------------------------------------------
  // mode picks its layout: 'title', 'foot', 'car', 'menu' (the pause screen) or 'down' (WASTED / BUSTED).
  function state() {
    const w = world(); if (!w) return { type: 'state', mode: 'title' };
    const pl = w.player, title = G.level.brand?.name || document.title;
    if (w.mission.phase === 'title') return { type: 'state', mode: 'title', title };
    if (w.pause.active) return { type: 'state', mode: 'menu', title };
    const kmh = pl.mode === 'car' && pl.vehicle ? Math.round(Math.abs(pl.vehicle.speed) * 3.6) : 0;
    const base = { type: 'state', hp: +(pl.health / 100).toFixed(2), stars: w.wanted.level, title };
    if (w.downed.active || !pl.alive) return { ...base, mode: 'down', word: w.downed.S.kind === 'booked' ? 'Busted' : 'Wasted' };
    if (pl.mode === 'car') return { ...base, mode: 'car', busy: !!pl.xfer, mph: Math.round(kmh / 1.609344), canExit: kmh < 15 };
    const cur = pl.weapons.cur, a = pl.weapons.ammoText();
    return { ...base, mode: 'foot', busy: !!pl.xfer, canEnter: !!pl.nearCar, wpn: cur.name, gun: cur.kind === 'gun', ammo: cur.kind === 'gun' ? `${a[0]} ${a[1]}` : '' };
  }
  const rumble = (pattern) => { if (api.connected) socket.emit('feedback', { type: 'rumble', pattern }); };
  // the hits he feels: a crash (longer the harder it is), each shot, being hurt, going down
  G.events.on('vehicle_hit', (e) => { const pl = world()?.player; if (!pl || pl.mode !== 'car' || (e.vehicle !== pl.vehicle && e.other !== pl.vehicle)) return; const kmh = Math.abs(e.speed || 0) * 3.6; if (kmh > 8) rumble([Math.round(Math.min(140, 20 + kmh))]); });
  G.events.on('player_down', () => rumble([180, 70, 180]));
  let lastSent = '', lastAt = 0, lastPing = 0, shots = 0, hp = 100, soundAsked = false;
  api.update = () => {
    const now = performance.now(), w = world();
    if (hit(I, 'phone')) api.toggle();
    if (closeAt && now > closeAt) { closeAt = 0; api.close(); }
    hint.classList.toggle('on', !!w && w.mission.phase === 'title' && !api.panel);
    if (!socket || !socket.connected) return;
    if (w) {
      const pl = w.player;
      if (pl.shotsFired !== shots) { if (pl.shotsFired > shots && I.usingPhone) rumble([12]); shots = pl.shotsFired; }
      if (pl.health < hp - 3) rumble([35]); hp = pl.health;
      // a phone can start the game, but a browser only lets sound begin after a click or a key on this page
      const mute = !!G.audio && G.audio.unlocked === false && api.connected && w.mission.phase !== 'title';
      if (mute !== soundAsked) { soundAsked = mute; sound.classList.toggle('on', mute); }
    }
    if (!api.connected) return;
    if (now - lastPing > 2000) { lastPing = now; const id = ++pingId; pings.set(id, now); socket.emit('ping-probe', { id }); if (pings.size > 8) pings.clear(); }
    // the state goes out when it changes (at most every 60 ms, a change of layout at once) and once a second regardless
    const s = state(); if (api.rtt != null) s.rtt = Math.round(api.rtt);
    const json = JSON.stringify(s), modeChanged = !lastSent.includes(`"mode":"${s.mode}"`);
    if ((json !== lastSent && (modeChanged || now - lastAt > 60)) || now - lastAt > 1000) { lastSent = json; lastAt = now; socket.emit('feedback', s); }
  };
  api.state = state;
  return api;
}
