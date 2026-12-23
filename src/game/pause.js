// The pause screen. Escape, or losing the mouse (pointer lock), stops the world: simulation, traffic,
// people, sound and every timer. The picture stays, dimmed and soft; over it, a menu on the left and every control on
// the right, printed from the one table in bindings.js. Keyboard (arrows or W / S, Enter or Space, Escape) and mouse
// both work. In fixed-step test mode it is driven like everything else, through G.input.virtual (tap 'Escape' and so on).
//
// How the world stops: the game module skips its whole update while paused (mission, player, people, traffic, police,
// timers, the DOWN and BOOKED sequence), the shared time scale goes to a millionth so every other module's step is
// effectively zero (an exact zero would divide by zero in modules that turn a step into a speed), and the game clock is
// held at the instant of pausing. Sound is suspended at the audio context.
import { BINDINGS, GROUPS, capsOf, padCapsOf, keyOf, hit } from './bindings.js';
import { makePauseMap } from './pause-map.js';
import { FONT } from './hud.js';
import { brandImage } from '../core/brand.js';

const CSS = `
#pause { position: fixed; inset: 0; z-index: 30; display: none; font-family: ${FONT}; color: #f4f1ea; font-size: max(1vh, 6px); font-weight: 600; line-height: 1.15;
  user-select: none; -webkit-font-smoothing: antialiased; background: linear-gradient(90deg, rgba(5,6,9,.82) 0, rgba(5,6,9,.55) 42%, rgba(5,6,9,.35) 100%); }
#pause.on { display: block; }
#pause .lbl { font-size: 1.5em; letter-spacing: .2em; color: #ffb056; text-transform: uppercase; font-weight: 700; white-space: nowrap; }
#pause .menu { position: absolute; left: 8.5vw; top: 50%; transform: translateY(-50%); width: 34em; }
#pause .game-logo { display: block; width: min(18vh, 100%); height: auto; margin-bottom: 1em; }
#pause h1 { margin: 0 0 .1em; font-size: 9em; letter-spacing: .14em; font-weight: 700; line-height: .95; }
#pause .rule { height: .22em; width: 30em; margin: 1.2em 0 2.6em; background: linear-gradient(90deg, #ffb056 0, #ffb056 38%, rgba(244,241,234,.55) 38%, rgba(244,241,234,0) 96%); }
#pause ul { list-style: none; margin: 0; padding: 0; }
#pause li { position: relative; display: flex; justify-content: space-between; align-items: baseline; gap: 1.5em; font-size: 2.8em; letter-spacing: .04em; padding: .32em .6em .36em .7em; margin-bottom: .18em;
  cursor: pointer; color: rgba(244,241,234,.78); clip-path: polygon(0 0, calc(100% - .45em) 0, 100% .45em, 100% 100%, 0 100%); }
#pause li .sub { flex-basis: 100%; margin-top: .25em; font-size: .52em; letter-spacing: .14em; text-transform: uppercase; font-weight: 700; color: rgba(244,241,234,.5); }
#pause li.sel .sub { color: rgba(244,241,234,.78); }
#pause li { flex-wrap: wrap; }
#hud #h-fps { left: 50%; top: 2.2em; transform: translateX(-50%); font-size: 1.45em; letter-spacing: .16em; font-weight: 700; text-transform: uppercase; color: var(--dim); text-shadow: var(--sh); white-space: nowrap; display: none; }
#hud #h-fps b { color: var(--ink); font-weight: 700; margin-right: .25em; }
#hud #h-fps.on { display: block; }
#pause li small { font-size: .62em; letter-spacing: .16em; text-transform: uppercase; font-weight: 700; color: rgba(244,241,234,.55); }
#pause li.sel { background: rgba(8,10,14,.78); color: #f4f1ea; box-shadow: inset .14em 0 0 #ffb056; }
#pause li.sel small { color: #ffb056; }
#pause .help { margin-top: 2.2em; white-space: nowrap; font-size: 1.6em; letter-spacing: .18em; text-transform: uppercase; font-weight: 700; color: rgba(244,241,234,.5); }
#pause .help b, #pause .keys b { display: inline-block; color: #17130c; background: #f4f1ea; padding: .06em .45em; font-weight: 700; letter-spacing: .06em; white-space: nowrap; margin-right: .3em; }
#pause .keys { position: absolute; right: 5vw; top: 50%; transform: translateY(-50%); width: min(84em, 52vw); display: grid; grid-template-columns: 1fr 1fr; gap: 2.4em 3.6em;
  background: rgba(8,10,14,.6); padding: 2.6em 3em 2.8em 3.2em; clip-path: polygon(0 0, calc(100% - 1.6em) 0, 100% 1.6em, 100% 100%, 0 100%); box-shadow: inset .3em 0 0 #ffb056; }
#pause .grp .lbl { margin-bottom: .8em; }
#pause .row { display: grid; grid-template-columns: 9.5em 1fr; gap: 1.2em; align-items: baseline; font-size: 1.75em; margin-bottom: .5em; line-height: 1.2; }
#pause .row .k { justify-self: start; } #pause .row .k b { font-size: .82em; margin-bottom: .2em; }
#pause .row .k em.pad { display: inline-block; font-style: normal; font-size: .72em; font-weight: 700; letter-spacing: .04em; white-space: nowrap; color: #f4f1ea; border: 1px solid #f4f1ea99; border-radius: 1em; padding: .02em .55em; margin: 0 .3em .2em 0; }
#pause .row span { color: rgba(244,241,234,.86); }
`;
const DIM = 'brightness(.42) saturate(.6) blur(5px)';

export function makePause(G, world) {
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const root = document.createElement('div'); root.id = 'pause'; document.body.appendChild(root);
  const canvas = G.renderer?.domElement || document.getElementById('game');
  const groups = GROUPS.map((g) => `<div class="grp"><div class="lbl">${g}</div>${BINDINGS.filter((b) => b.group === g).map((b) => `<div class="row" data-id="${b.id}"><div class="k">${capsOf(b).map((c) => `<b>${c}</b>`).join('')}${padCapsOf(b).map((c) => `<em class="pad">${c}</em>`).join('')}</div><span>${G.level.brand ? b.label.replace('DOWN or BOOKED','Wasted or Busted').replace('Start the mission','Start Short Position in Times Square') : b.label}</span></div>`).join('')}</div>`).join('');
  root.innerHTML = `<div class="menu">${G.level.brand
    ? brandImage(G.level.brand)
    : '<div class="lbl">Port Meridian</div>'}<h1>PAUSED</h1><div class="rule"></div><ul></ul>
    <div class="help"><b>↑ ↓</b> choose &nbsp; <b>Enter</b> select &nbsp; <b>Esc</b> play</div></div><div class="keys">${groups}</div>`;
  const branded = !!G.level.brand;
  let panel = 'map', map;
  if (branded) {
    root.classList.add('ts-pause');
    const menu = root.querySelector('.menu'), keys = root.querySelector('.keys');
    root.innerHTML = `<div class="pause-shell"><header>${brandImage(G.level.brand)}<div class="pause-location"></div></header>
      <nav aria-label="Pause menu">${['map','settings','controls'].map(id=>`<button data-panel="${id}">${id}</button>`).join('')}</nav>
      <section class="overview" aria-label="City map"><canvas aria-label="Street map and current location"></canvas>
        <div class="map-place"></div><div class="map-legend"><i></i> Player</div><div class="map-zoom"><button data-zoom="-1" aria-label="Zoom out">−</button><button data-zoom="1" aria-label="Zoom in">+</button></div></section>
      <footer><span><kbd>A</kbd> <kbd>D</kbd> Tabs</span><span><kbd>↑</kbd> <kbd>↓</kbd> Settings</span><span><kbd>←</kbd> <kbd>→</kbd> Change</span><button data-quit><kbd>Q</kbd> Quit to title</button><button data-resume><kbd>Esc</kbd> Back to game</button></footer></div>`;
    menu.querySelector('img').remove(); menu.querySelector('h1').remove(); menu.querySelector('.rule').remove();
    const footer=root.querySelector('footer');footer.before(menu,keys);
    map=makePauseMap(G,world,root.querySelector('.overview'));
    for(const btn of root.querySelectorAll('[data-panel]')) btn.addEventListener('click',()=>changePanel(btn.dataset.panel));
    root.querySelector('[data-resume]').onclick=()=>api.resume();
    const quit = root.querySelector('[data-quit]');
    quit.onclick=()=>quitToTitle();
    quit.addEventListener('keydown', e=>{
      if (e.key==='Enter' || e.key===' ') e.stopPropagation();
    });
  }
  function quitToTitle() {
    if (!api.active || api.restarting) return;
    api.restarting = true;
    const title = new URL(location.href);
    // A fresh world releases vehicle, chase and audio state and replays the opening camera.
    for (const key of ['autostart','mission','step','show','shot']) title.searchParams.delete(key);
    if (title.searchParams.get('q')==='test') title.searchParams.delete('q');
    if (title.href === location.href) location.reload();
    else location.assign(title.href);
  }
  function changePanel(next, silent=false) {
    if (!silent && next!==panel) G.audio?.ui?.('menuHorizontal');
    panel=next;root.dataset.panel=panel;
    for (const btn of root.querySelectorAll('[data-panel]')) btn.setAttribute('aria-pressed', String(btn.dataset.panel===panel));
    if (panel==='map') map.draw();
  }
  const ul = root.querySelector('ul');
  // the menu; an item whose system is missing is left out
  const ITEMS = [
    { id: 'resume', label: 'Resume', act: () => api.resume() },
    // adjust(dir): what the left and right arrows do on this item (dir -1 or +1); items without it leave the arrows to the tabs
    { id: 'tod', label: 'Time of day', value: () => (G.tod?.clock ? G.tod.clock.text + ' · ' : '') + (G.tod?.cur?.label || G.tod?.name || ''), act: () => { Promise.resolve(G.tod?.next()).then(() => api.active && paint()); }, adjust: (d) => { Promise.resolve(d < 0 ? G.tod?.prev?.() : G.tod?.next()).then(() => api.active && paint()); } },   // (a new hour loads its sky first)
    { id: 'clock', label: 'Time passes', when: () => !!G.tod?.clock, value: () => (G.tod.clock.running ? 'On' : 'Off'), act: () => { G.tod.clock.running = !G.tod.clock.running; }, adjust: () => { G.tod.clock.running = !G.tod.clock.running; } },
    { id: 'weather', label: 'Weather', when: () => !!G.weather, value: () => { const n = G.weather?.name || ''; return n.charAt(0).toUpperCase() + n.slice(1); }, act: () => G.weather.toggle(), adjust: () => G.weather.toggle() },
    { id: 'upscale', label: 'Upscaling', when: () => typeof G.render?.setUpscale === 'function', value: () => (G.render?.upscale ? 'On' : 'Off'), act: () => G.render.setUpscale(!G.render.upscale), adjust: () => G.render.setUpscale(!G.render.upscale),
      // what the last seconds of play ran at, and with which setting (so the gain can be seen: toggle, play a little, pause again)
      sub: () => (pausedStats ? `${pausedStats.avg} fps, 1% low ${pausedStats.low} · last ${pausedStats.secs} s of play, upscaling ${pausedStats.up ? 'on' : 'off'}` : 'Play a few seconds for a frame rate') },
    { id: 'fps', label: 'Frame rate counter', value: () => (meterOn ? 'On' : 'Off'), act: () => setMeter(!meterOn), adjust: () => setMeter(!meterOn) },
    // the QR code that connects a phone as the controller (src/phone/link.js; only where the dev server's relay is running)
    { id: 'phone', label: 'Phone controller', when: () => !!G.phone?.available, value: () => (G.phone.connected ? 'Connected' : G.phone.panel ? 'Scan the code' : 'Show the code'), act: () => G.phone.toggle() },
    { id: 'restart', label: 'Restart', value: () => (world.mission?.phase === 'playing' || world.mission?.failedIn === 'mission' ? 'the mission' : 'free roam'), act: () => { api.restarting = true; world.mission?.restart?.(world.mission.phase === 'playing' || undefined); } },
  ];
  let items = [], sel = 0, openedAt = 0, saved = { timeScale: 1, t: 0, filter: '' };
  function build() {
    items = ITEMS.filter((it) => !it.when || it.when());
    ul.innerHTML = items.map((it, i) => `<li data-id="${it.id}" data-i="${i}">${it.label}<small></small>${it.sub ? '<span class="sub"></span>' : ''}</li>`).join('');
    ul.querySelectorAll('li').forEach((li) => {
      li.addEventListener('mouseenter', () => { if (sel !== +li.dataset.i && branded) G.audio?.ui?.('menuVertical'); sel = +li.dataset.i; paint(); });
      li.addEventListener('click', (e) => { e.stopPropagation(); sel = +li.dataset.i; activate(); });
    });
    paint();
  }
  function paint() { ul.querySelectorAll('li').forEach((li, i) => { li.classList.toggle('sel', i === sel); const v = items[i].value?.(); li.querySelector('small').textContent = v || ''; const sb = li.querySelector('.sub'); if (sb) sb.textContent = items[i].sub(); }); }
  function activate() {
    const item = items[sel];
    if (!item) return;
    if (branded && item.id !== 'resume' && item.id !== 'tod' && item.id !== 'weather') G.audio?.ui?.('menuSelect');
    item.act();
    if (api.active) paint();
  }
  // the left and right arrows on an item with a value: change it (the hour forward or back; the switches flip)
  function adjust(dir) {
    const item = items[sel];
    if (!item?.adjust) return;
    if (branded && item.id !== 'tod' && item.id !== 'weather') G.audio?.ui?.('menuHorizontal');
    item.adjust(dir);
    if (api.active) paint();
  }
  // pausing is for when he is out in the world (or on the DOWN / BOOKED screens); not over the title screen
  const allowed = () => !!world.mission && world.mission.phase !== 'title' && !api.restarting;

  // ---- frame rate, from the time between game frames (the game loop runs once per requestAnimationFrame), never while
  // paused or hidden. (Measured in the game's own update rather than a second animation-frame loop: an extra loop makes
  // the fixed-step test pages composite every frame, which slows their CSS transitions.)
  // The last 600 frame intervals are kept. avg: frames over the time they took; 1% low: the rate of the slowest 1% of them.
  const RING = 600, iv = new Float32Array(RING); let ivN = 0, ivI = 0, lastTs = 0, meterAt = 0, pausedStats = null;
  function fpsStats(secs) {
    const take = []; let sum = 0;
    for (let k = 1; k <= ivN && sum < secs * 1000; k++) { const d = iv[(ivI - k + RING) % RING]; take.push(d); sum += d; }
    if (take.length < 10) return null;
    take.sort((a, b) => b - a); const n1 = Math.max(1, Math.round(take.length * 0.01)); let worst = 0; for (let k = 0; k < n1; k++) worst += take[k];
    return { avg: Math.round(take.length * 1000 / sum), low: Math.round(1000 / (worst / n1)), secs: Math.round(sum / 1000), up: !!G.render?.upscale, frames: take.length };
  }
  const meter = document.createElement('div'); meter.className = 'h'; meter.id = 'h-fps'; G.hud.appendChild(meter);
  let meterOn = false; try { meterOn = localStorage.getItem('runoff.fps') === '1'; } catch {}
  function setMeter(on) { meterOn = !!on; meter.classList.toggle('on', meterOn); try { localStorage.setItem('runoff.fps', meterOn ? '1' : '0'); } catch {} }
  setMeter(meterOn);
  const frame = (ts) => {
    if (lastTs && !api.active && !document.hidden) { const d = ts - lastTs; if (d > 0 && d < 500) { iv[ivI] = d; ivI = (ivI + 1) % RING; ivN = Math.min(RING, ivN + 1); } }
    lastTs = ts;
    if (meterOn && !api.active && ts - meterAt > 500) { meterAt = ts; const s1 = fpsStats(1), s5 = fpsStats(5); if (s1 && s5) meter.innerHTML = `<b>${s1.avg}</b>fps · 1% low <b>${s5.low}</b>`; }
  };

  const api = {
    fpsStats, meter: () => meterOn, setMeter,
    active: false, el: root, restarting: false,
    items: () => items.map((it) => ({ id: it.id, label: it.label, value: it.value?.() || '' })),
    // (choosing a menu item shows the tab it is on, so Enter acts on it)
    select(id) { const i = items.findIndex((it) => it.id === id); if (i >= 0) { sel = i; if (branded && panel !== 'settings') changePanel('settings', true); paint(); } return i >= 0; },
    activate,
    pause() {
      if (api.active || !allowed()) return false;
      pausedStats = fpsStats(5);
      api.active = true; openedAt = G.time.frame;
      if (branded && G.input.mouse.locked) G.input.unlock();
      saved = { timeScale: G.timeScale, t: G.time.t, filter: canvas.style.filter };
      G.timeScale = 1e-6;
      canvas.style.filter = DIM; G.hud.style.opacity = '0';   // (the HUD steps aside; the H key's own setting is left alone)
      if (G.audio?.menuPause) G.audio.menuPause(true); else G.audio?.suspend?.();
      world.hud.prompt?.('', null); world.hud.crosshair?.(false);
      sel = 0; build(); root.classList.add('on');
      if (branded) {
        root.querySelector('.pause-location').textContent = G.level.districtAt?.(world.player.pos.x,world.player.pos.z)?.name || G.level.name;
        changePanel('map',true); map.reset(); G.audio?.ui?.('menuSelect');
      }
      G.events.emit('pause', { on: true });
      return true;
    },
    resume() {
      if (!api.active) return false;
      api.active = false; root.classList.remove('on');
      G.timeScale = saved.timeScale; G.time.t = saved.t; canvas.style.filter = saved.filter; G.hud.style.opacity = '';
      if (G.audio?.menuPause) { G.audio.menuPause(false); G.audio.ui('menuBack'); } else G.audio?.resume?.();
      G.input.lock?.();
      G.events.emit('pause', { on: false });
      return true;
    },
    // called first thing in the game module's update; returns true while paused (the game then does nothing else)
    update() {
      const I = G.input;
      if (!G.testMode) frame(performance.now());   // (fixed-step tests have no real frame rate)
      if (!api.active) { if (hit(I, 'fps')) setMeter(!meterOn); if (hit(I, 'pause')) api.pause(); return api.active; }
      G.time.t = saved.t; G.timeScale = 1e-6;   // the clock stands still
      // (a controller: the D-pad moves like the arrows, A selects like Enter, B or Menu goes back like Escape, LB / RB
      // switch tabs like A / D)
      const P = (b) => !!I.padHit?.(b);
      if ((I.pressed('Escape') || P('B') || P('Start')) && G.time.frame > openedAt + 1) { api.resume(); return true; }   // (the Escape that paused is not also a resume)
      if (branded) {
        if (I.pressed('KeyQ')) { quitToTitle(); return true; }
        const tabs=['map','settings','controls'];
        // A / D always switch tabs; the arrows change the chosen setting on the settings tab (when it has a value to change), else switch tabs
        const arrow = I.pressed('ArrowRight') || P('Right') ? 1 : I.pressed('ArrowLeft') || P('Left') ? -1 : 0, letter = I.pressed('KeyD') || P('RB') ? 1 : I.pressed('KeyA') || P('LB') ? -1 : 0;
        if (arrow && panel === 'settings' && items[sel]?.adjust) { adjust(arrow); return true; }
        const step = arrow || letter;
        if (step) { changePanel(tabs[(tabs.indexOf(panel)+3+step)%3]); return true; }
        // up or down on the map or controls tab: into the settings list, one step from where it was
        if (panel !== 'settings' && (I.pressed('ArrowDown') || I.pressed('ArrowUp') || P('Down') || P('Up'))) { changePanel('settings'); G.audio?.ui?.('menuVertical'); sel = (sel + (I.pressed('ArrowDown') || P('Down') ? 1 : items.length - 1)) % items.length; paint(); return true; }
        if (panel!=='settings') {
          if (panel==='map' && (I.pressed('Equal') || P('RT'))) map.change(1);
          if (panel==='map' && (I.pressed('Minus') || P('LT'))) map.change(-1);
          if (I.pressed('Enter') || P('A')) api.resume();
          return true;
        }
        if (I.pressed('ArrowDown') || I.pressed('ArrowUp') || I.pressed('KeyW') || I.pressed('KeyS') || P('Down') || P('Up')) G.audio?.ui?.('menuVertical');
      }
      if (!branded && items[sel]?.adjust && (I.pressed('ArrowRight') || I.pressed('ArrowLeft') || P('Right') || P('Left'))) adjust(I.pressed('ArrowRight') || P('Right') ? 1 : -1);
      if (I.pressed('ArrowDown') || I.pressed('KeyS') || P('Down')) { sel = (sel + 1) % items.length; paint(); }
      if (I.pressed('ArrowUp') || I.pressed('KeyW') || P('Up')) { sel = (sel + items.length - 1) % items.length; paint(); }
      if (I.pressed('Enter') || I.pressed('Space') || P('A')) activate();
      return api.active;
    },
  };
  // the mouse let go (Escape while it was locked, switching windows): pause
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && !api.active && world.mission?.live !== undefined && allowed() && world.player?.enabled !== undefined) api.pause(); });
  root.addEventListener('click', (e) => { if (e.target === root) { /* (a click on the dimmed picture does nothing) */ } });
  return api;
}
