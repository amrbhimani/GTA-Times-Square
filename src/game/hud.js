import { paint } from '../world/island.js';
// Heads-up display, drawn in the DOM over the canvas. the game's own look, one system for everything:
//
//   scale    1em of the HUD is 1% of the window's height, so every size below is a fraction of the screen and the
//            layout is the same picture at 1280x720, 1920x1080 and a 3456x2234 Retina screen. The fractions come
//            from the proportion sheet in tools/m5.mjs (measured on reference gameplay stills): a map 27% of
//            the screen's height wide and 18% tall (3:2; wave 2 made it larger and twice as far-seeing), a thin bar under it, values 3.4, body 2.4, labels 1.5, display 9 and up
//   type     one bold condensed family from the system (Avenir Next Condensed, then DIN Condensed), two weights:
//            600 for what you read, 700 for values, labels and display
//   colour   paper white for what you read, one amber family for what is yours (labels, the mission marker, the
//            selected weapon, who is speaking), a red only for harm and police, a cold blue only for police and BOOKED
//   plates   instructions sit on a dark plate with one corner cut (the map is a plain rectangle; the weapon wheel is an octagon made of
//            the same cut corners); values in the corners carry their own shadow instead of a box
//   quiet    what has nothing to say is not drawn: no objective, no stars, empty hands, nobody talking
// the map shows this many metres ahead of him (and behind); across it shows 1.5 times as much each side
export const RADAR_HALF = 116;
// The whole map of a big level, drawn once (see radar): the same streets, alleys and blocks the plate draws for a
// small level, plus the river (a dark blue-grey) and the piers. MAP_PPM pixels a metre: twice what the plate shows.
const MAP_PPM = 2;
function drawMap(G, local) {
  const L = G.level, B = L.bounds, R = L.river, pad = 120;
  let x0 = Math.min(B.minX, R ? Math.min(...R.piers.map((p) => p.minX)) : B.minX) - pad, x1 = B.maxX + pad, z0 = B.minZ - pad, z1 = B.maxZ + pad;
  const island=L.island;
  if (island) {
    ({minX:x0,maxX:x1,minZ:z0,maxZ:z1}=L.playable);
    if (local) { x0=local.x-440; x1=local.x+440; z0=local.z-440; z1=local.z+440; }
    else { x0-=pad; z0-=pad; x1+=pad; z1+=pad; }
  }
  const ppm=island ? (local ? 1.5 : .25) : MAP_PPM;
  const c = document.createElement('canvas'); c.width = Math.ceil((x1 - x0) * ppm); c.height = Math.ceil((z1 - z0) * ppm);
  const g = c.getContext('2d');
  g.setTransform(ppm, 0, 0, ppm, -x0 * ppm, -z0 * ppm);
  if (island) {
    g.fillStyle='#293c48'; g.fillRect(x0,z0,x1-x0,z1-z0);
    const roads=local ? island.roads.filter(r=>r.minX<x1 && r.maxX>x0 && r.minZ<z1 && r.maxZ>z0) : island.roads;
    paint(g,island,roads,island.parks,true);
  }
  if (L.brand) { g.fillStyle='#34383a'; g.fillRect(B.minX,B.minZ,B.maxX-B.minX,B.maxZ-B.minZ); }
  if (R && !island) { g.fillStyle = L.brand ? '#293c48' : 'rgba(52,72,92,.9)'; g.fillRect(x0, z0, R.shore - x0, z1 - z0); }
  g.strokeStyle = L.brand ? '#909697' : 'rgba(244,241,234,.34)'; g.lineCap = 'butt';
  for (const s of L.streets) { g.lineWidth = s.half * 2 + (s.sidewalk || 0) * 0.8; g.beginPath(); if (s.axis === 'x') { g.moveTo(s.from, s.c); g.lineTo(s.to, s.c); } else { g.moveTo(s.c, s.from); g.lineTo(s.c, s.to); } g.stroke(); }
  // the streets go on beyond the level a little (the backdrop's city), but not into the river
  if (!island) for (const s of L.streets) { g.lineWidth = s.half * 2; g.beginPath(); if (s.axis === 'z') { g.moveTo(s.c, z0); g.lineTo(s.c, B.minZ); g.moveTo(s.c, B.maxZ); g.lineTo(s.c, z1); } else if (s.to >= B.maxX - 1) { g.moveTo(B.maxX, s.c); g.lineTo(x1, s.c); } g.stroke(); }
  const bw = L.broadway; if (bw) { g.lineWidth = 16; g.beginPath(); g.moveTo(bw.mid(-400), -400); g.lineTo(bw.mid(400), 400); g.stroke(); }
  if (R) { g.fillStyle = 'rgba(244,241,234,.30)'; for (const p of R.piers) g.fillRect(p.minX, p.minZ, p.maxX - p.minX, p.maxZ - p.minZ); g.fillStyle = 'rgba(244,241,234,.16)'; g.fillRect(R.park.minX, R.park.minZ, R.park.maxX - R.park.minX, R.park.maxZ - R.park.minZ); }
  g.fillStyle = '#45604e';
  for (const p of L.parks ?? []) g.fillRect(p.minX, p.minZ, p.maxX - p.minX, p.maxZ - p.minZ);
  g.strokeStyle = 'rgba(244,241,234,.18)';
  for (const a of L.alleys || []) { g.lineWidth = a.half * 2; g.beginPath(); g.moveTo(a.c, a.from); g.lineTo(a.c, a.to); g.stroke(); }
  g.fillStyle = L.brand ? '#44484a' : 'rgba(7,8,11,.9)'; g.strokeStyle = L.brand ? '#292d2f' : 'rgba(244,241,234,.1)'; g.lineWidth = 0.6;
  for (const l of L.lots) { const pts = l.poly; g.beginPath(); if (pts) { g.moveTo(pts[0][0], pts[0][1]); for (const q of pts) g.lineTo(q[0], q[1]); g.closePath(); } else g.rect(l.minX, l.minZ, l.maxX - l.minX, l.maxZ - l.minZ); g.fill(); g.stroke(); }
  if (R?.carrier) { const k = R.carrier; g.fillStyle = 'rgba(150,156,162,.95)'; g.fillRect(k.x - k.length / 2, k.z - k.beam / 2, k.length, k.beam); }
  return { canvas: c, x0, z0, w: x1 - x0, h: z1 - z0 };
}
// the controls on the title screen: a selection from the one table (bindings.js), so they say what the keys do
const TITLE_KEYS = ['move', 'look', 'sprint', 'jump', 'enter', 'handbrake', 'aim', 'fire', 'wheel', 'slot', 'reload', 'view', 'tod', 'pause'];
import './times-square.css';
import './vertical.css';   // (vertical mode: every rule there is under html.vertical)
import { brandImage } from '../core/brand.js';
import { BINDINGS, capsOf } from './bindings.js';
export const FONT = '"Avenir Next Condensed", "DIN Condensed", "Roboto Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
const CSS = `
#hud { --ink: #f4f1ea; --dim: rgba(244,241,234,.62); --line: rgba(244,241,234,.3); --plate: rgba(8,10,14,.74); --amber: #ffb056; --alert: #ff5a45; --cold: #7fb0ff;
  --mx: 4.6vw; --my: 5em; --sh: 0 .08em .16em rgba(0,0,0,.9), 0 0 .7em rgba(0,0,0,.6);
  font-family: ${FONT}; color: var(--ink); user-select: none;
  font-size: max(1vh, 6px); font-weight: 600; line-height: 1.15; font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased; }
#hud .h { position: absolute; transition: opacity .35s; }
#hud .lbl { font-size: 1.5em; letter-spacing: .2em; color: var(--amber); text-transform: uppercase; font-weight: 700; white-space: nowrap; }
#hud .plate { background: var(--plate); padding: 1.05em 1.6em 1.2em 1.7em; clip-path: polygon(0 0, calc(100% - 1.3em) 0, 100% 1.3em, 100% 100%, 0 100%); box-shadow: inset .3em 0 0 var(--amber); }

/* objective: top left */
#h-obj { left: var(--mx); top: var(--my); max-width: 38em; }
#h-obj .txt { font-size: 2.4em; line-height: 1.18; margin-top: .12em; letter-spacing: .01em; }

/* wanted: top right, no box, the stars alone */
#h-heat { right: var(--mx); top: var(--my); text-align: right; }
#h-heat .stars { display: flex; gap: .55em; justify-content: flex-end; }
#h-heat svg { width: 2.8em; height: 2.8em; fill: rgba(8,10,14,.5); stroke: var(--line); stroke-width: 1.2; filter: drop-shadow(0 .1em .25em rgba(0,0,0,.7)); }
#h-heat svg.on { fill: var(--amber); stroke: var(--amber); }
#h-heat.evading svg.on { animation: hblink .5s steps(2, start) infinite; }
@keyframes hblink { 50% { fill: rgba(8,10,14,.5); } }
#h-heat .sub { font-size: 1.5em; letter-spacing: .18em; margin-top: .65em; min-height: 1.15em; text-transform: uppercase; font-weight: 700; white-space: nowrap; text-shadow: var(--sh); }

/* bottom left: the map (a plain 3:2 rectangle with square corners), and his health as one thin bar under it */
#h-map { left: var(--mx); bottom: var(--my); width: 27em; }
#h-radar { width: 27em; height: 18em; filter: drop-shadow(0 .2em .7em rgba(0,0,0,.45)); }
#h-radar canvas { width: 100%; height: 100%; display: block; }
#h-hpw { margin-top: .6em; }
#h-hp { height: 1.2em; background: var(--plate); position: relative; clip-path: polygon(0 0, 100% 0, 100% calc(100% - .7em), calc(100% - .7em) 100%, 0 100%); }
#h-hp i { display: block; height: 100%; background: var(--ink); width: 100%; transition: width .2s, background .2s; }
#h-hp.low i { background: var(--alert); }
#h-hp::after { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(90deg, transparent 0, transparent calc(25% - .2em), rgba(8,10,14,.95) calc(25% - .2em), rgba(8,10,14,.95) 25%); }

/* bottom right: what is in his hands, or the speed */
#h-stat { right: var(--mx); bottom: var(--my); text-align: right; transition: opacity .5s; text-shadow: var(--sh); }
#h-stat .wpn { min-height: 1.15em; }
#h-stat .row { display: flex; align-items: flex-end; justify-content: flex-end; gap: 1.1em; margin-top: .45em; }
#h-stat .ico { height: 3.4em; width: 6.8em; object-fit: contain; object-position: right bottom; filter: drop-shadow(0 .1em .25em rgba(0,0,0,.8)); }
#h-stat .big { font-size: 3.4em; letter-spacing: .02em; line-height: .86; min-height: .86em; font-weight: 700; white-space: nowrap; }
#h-stat .big small { font-size: .56em; color: var(--dim); margin-left: .4em; letter-spacing: .06em; font-weight: 600; }

/* prompts: bottom centre, above where people talk */
#h-prompt { left: 50%; bottom: 19em; transform: translateX(-50%); font-size: 2.4em; letter-spacing: .03em; white-space: nowrap; display: flex; align-items: center; gap: .55em; background: var(--plate); padding: .28em .8em .3em .34em; clip-path: polygon(0 0, calc(100% - .5em) 0, 100% .5em, 100% 100%, 0 100%); }
#h-prompt b { display: inline-block; min-width: 1.3em; text-align: center; background: var(--amber); color: #17130c; padding: .04em .32em; font-weight: 700; letter-spacing: .04em; }

/* who is speaking, and what they say: bottom centre, never wider than the gap between the map and the weapon */
#h-say { left: 50%; bottom: 7em; transform: translateX(-50%); width: max-content; max-width: min(96em, calc(90.8vw - 60em)); text-align: center; opacity: 0; transition: opacity .18s; }
#h-say .who { display: inline-block; font-size: 1.6em; margin-bottom: .35em; padding: .14em .55em .16em; background: rgba(8,10,14,.66); text-shadow: 0 .06em .1em rgba(0,0,0,.9); }   /* (on its own small plate: a golden-hour sky behind it is brighter than the amber) */
#h-say .ln { font-size: 2.6em; line-height: 1.3; letter-spacing: .012em; }
#h-say .ln span { background: rgba(8,10,14,.58); padding: .06em .42em .1em; -webkit-box-decoration-break: clone; box-decoration-break: clone; text-shadow: 0 .06em .1em rgba(0,0,0,.9); }

#h-cross { left: 50%; top: 50%; width: 2.6em; height: 2.6em; min-width: 22px; min-height: 22px; transform: translate(-50%, -50%); }
#h-cross i { position: absolute; background: var(--ink); box-shadow: 0 0 2px rgba(0,0,0,.8); }
#h-cross i:nth-child(1), #h-cross i:nth-child(2) { left: 50%; width: max(2px, .2em); height: 28%; transform: translateX(-50%); } #h-cross i:nth-child(1) { top: 0; } #h-cross i:nth-child(2) { bottom: 0; }
#h-cross i:nth-child(3), #h-cross i:nth-child(4) { top: 50%; height: max(2px, .2em); width: 28%; transform: translateY(-50%); } #h-cross i:nth-child(3) { left: 0; } #h-cross i:nth-child(4) { right: 0; }
#h-cross.hit i { background: var(--amber); }
#hud #h-scope { inset: 0; opacity: 0; transition: none; background: radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 0, rgba(0,0,0,0) 43.2vh, rgba(0,0,0,.6) 44vh, #000 45.2vh); }
#h-scope svg { position: absolute; left: 50%; top: 50%; width: 90vh; height: 90vh; margin: -45vh 0 0 -45vh; }
#h-scope line, #h-scope circle, #h-scope path { stroke: #0b0b0c; fill: none; stroke-width: .45; }
#h-scope .fat { stroke-width: 1.6; }
#h-scope .amb { stroke: #ff9a36; stroke-width: .5; }

/* banners: a mission title on a rule inside a dark band across the picture; a toast is the small line alone */
#h-banner { left: 0; right: 0; top: 26%; text-align: center; pointer-events: none; padding: 3.4em 0 3.2em; background: linear-gradient(180deg, rgba(8,10,14,0), rgba(8,10,14,.64) 26%, rgba(8,10,14,.64) 74%, rgba(8,10,14,0)); }
#h-banner.toast { background: none; }
#h-banner .t { display: inline-block; font-size: 9em; letter-spacing: .14em; margin-right: -.14em; font-weight: 700; line-height: 1; text-shadow: 0 .03em .2em rgba(0,0,0,.6); }
#h-banner .t:not(:empty) { padding: 0 .08em .08em; border-bottom: .035em solid var(--amber); }
#h-banner .s { display: table; margin: 1.3em auto 0; font-size: 1.7em; letter-spacing: .2em; text-transform: uppercase; font-weight: 700; background: var(--plate); padding: .42em 1em .44em 1.2em; clip-path: polygon(0 0, calc(100% - .6em) 0, 100% .6em, 100% 100%, 0 100%); box-shadow: inset .18em 0 0 var(--amber); }
#h-banner .s:empty { display: none; }

#h-dmg { inset: 0; background: radial-gradient(ellipse at center, transparent 55%, rgba(160,10,0,.55) 100%); opacity: 0; }

/* the DOWN and BOOKED screens: a dark band, one rule across the picture; DOWN drops from the rule, BOOKED is stamped on it.
   Three beats, each started from outside (game/downed.js keeps the clock): .on the band and the rule, .w the word, .m the small lines */
#hud #h-end { inset: 0; opacity: 0; pointer-events: none; transition: opacity .3s; --acc: var(--alert); }
#hud #h-end.on { opacity: 1; }
#hud #h-end.booked { --acc: var(--cold); }
#h-end .band { position: absolute; left: 0; right: 0; top: 56%; height: 30em; transform: translateY(-50%); background: linear-gradient(180deg, rgba(8,10,14,0), rgba(8,10,14,.66) 30%, rgba(8,10,14,.66) 70%, rgba(8,10,14,0)); opacity: 0; transition: opacity .6s; }
#h-end.on .band { opacity: 1; }
#h-end .rule { position: absolute; left: 0; top: 56%; height: .22em; width: 100%; background: linear-gradient(90deg, var(--acc) 0, var(--acc) 38%, rgba(244,241,234,.55) 38%, rgba(244,241,234,0) 96%); transform-origin: left; transform: scaleX(0); transition: transform .5s cubic-bezier(.2,.7,.1,1); }
#h-end.on .rule { transform: scaleX(1); }
#h-end .well { position: absolute; left: 8.5vw; overflow: hidden; }
#h-end .word { display: block; font-size: 9.8em; font-weight: 700; letter-spacing: .045em; line-height: .86; opacity: 0; }
#h-end.down .well { top: 56%; padding-top: 1.5em; }
#h-end.down .word { transform: translateY(-106%); color: var(--ink); text-shadow: 0 .02em .2em rgba(0,0,0,.65); transition: transform .34s cubic-bezier(.18,.9,.22,1), opacity .08s; }
#h-end.down.w .word { transform: none; opacity: 1; }
#h-end.booked .well { bottom: 44%; padding: 2.6em 2.6em 1.3em .5em; margin-left: -.5em; }
#h-end.booked .word { transform: rotate(-3deg) scale(1.42); transform-origin: left bottom; color: var(--acc); border: .055em solid var(--acc); padding: .1em .2em .02em .24em; font-size: 8.6em; background: rgba(8,10,14,.55); transition: transform .2s cubic-bezier(.3,1.5,.5,1), opacity .1s; }
#h-end.booked.w .word { transform: rotate(-3deg); opacity: 1; }
#h-end .meta { position: absolute; left: 8.5vw; max-width: 70em; opacity: 0; transform: translateX(-1.2em); transition: opacity .5s, transform .5s cubic-bezier(.2,.7,.1,1); }
#h-end.m .meta { opacity: 1; transform: none; }
#h-end.down .meta { bottom: 44%; margin-bottom: 1.6em; }
#h-end.booked .meta { top: 56%; margin-top: 1.8em; }
#h-end .meta .lbl { color: var(--acc); }
#h-end .meta .ln { font-size: 2.4em; margin-top: .2em; letter-spacing: .012em; text-shadow: var(--sh); }
#h-end .hint { position: absolute; right: 8.5vw; top: 56%; margin-top: 1.1em; font-size: 1.7em; letter-spacing: .2em; text-transform: uppercase; font-weight: 700; opacity: 0; transition: opacity .5s; display: flex; align-items: center; gap: .7em; }
#h-end .hint b { background: var(--ink); color: #101216; padding: .1em .5em; letter-spacing: .08em; }
#h-end .hint.on { opacity: 1; }
#hud #h-fade { inset: 0; background: #000; opacity: 0; pointer-events: none; transition: none; }

/* title */
#h-title { inset: 0; display: flex; flex-direction: column; justify-content: center; padding: 0 0 0 8.5vw; background: linear-gradient(90deg, rgba(5,6,9,.88) 0, rgba(5,6,9,.64) 46%, rgba(5,6,9,.1) 100%); pointer-events: auto; cursor: pointer; }
#h-title h1 { font-size: 14em; letter-spacing: .2em; margin: 0; font-weight: 700; line-height: .92; }
#h-title .game-logo { display: block; width: min(42vh, 76vw, 480px); height: auto; }
#h-title .tag { margin-top: 1em; padding-top: 1em; border-top: .16em solid var(--amber); width: 34em; }
#h-title .keys { margin: 3.2em 0 0; display: grid; grid-template-columns: max-content 15em max-content 15em; gap: .42em 1em; font-size: 1.9em; letter-spacing: .02em; align-items: center; color: rgba(244,241,234,.86); line-height: 1.12; }
#h-title .keys b { justify-self: end; color: #17130c; background: var(--ink); padding: .04em .5em; font-weight: 700; letter-spacing: .06em; white-space: nowrap; font-size: .82em; }
#h-title .go { margin-top: 2em; font-size: 2.4em; letter-spacing: .26em; text-transform: uppercase; font-weight: 700; color: var(--amber); animation: pulse 1.8s ease-in-out infinite; }
#h-title .go small { display: block; margin-top: .6em; font-size: .64em; letter-spacing: .2em; color: var(--dim); animation: none; }
@keyframes pulse { 50% { opacity: .45; } }
`;
// The wanted mark: a four-point star (a glint off wet road), not the five-point one
const STAR = '<svg viewBox="0 0 24 24"><path d="M12 1.5 C12.9 7.6 16.4 11.1 22.5 12 C16.4 12.9 12.9 16.4 12 22.5 C11.1 16.4 7.6 12.9 1.5 12 C7.6 11.1 11.1 7.6 12 1.5 Z"/></svg>';

export function makeHud(G) {
  const root = G.hud;
  const timesSquare = !!G.level.brand;
  root.classList.toggle('ts-hud', timesSquare);
  const star = timesSquare ? '<svg viewBox="0 0 24 24"><path d="m12 1.8 3.1 6.3 7 .9-5.1 5 1.2 7-6.2-3.4L5.8 21 7 14 2 9l7-1z"/></svg>' : STAR;
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  root.innerHTML = `
    <div class="h" id="h-scope"><svg viewBox="-100 -100 200 200">
      <line class="fat" x1="-96" y1="0" x2="-34" y2="0"/><line class="fat" x1="34" y1="0" x2="96" y2="0"/><line class="fat" x1="0" y1="34" x2="0" y2="96"/>
      <line x1="-34" y1="0" x2="-5" y2="0"/><line x1="5" y1="0" x2="34" y2="0"/><line x1="0" y1="5" x2="0" y2="34"/>
      <path class="amb" d="M-3.2 3.2 L0 0 L3.2 3.2"/>
      <line x1="-3" y1="10" x2="3" y2="10"/><line x1="-4.5" y1="18" x2="4.5" y2="18"/><line x1="-6" y1="26" x2="6" y2="26"/>
      <line x1="-14" y1="-2" x2="-14" y2="2"/><line x1="-24" y1="-2" x2="-24" y2="2"/><line x1="14" y1="-2" x2="14" y2="2"/><line x1="24" y1="-2" x2="24" y2="2"/>
      <circle cx="0" cy="0" r="96"/></svg></div>
    <div class="h" id="h-dmg"></div>
    <div class="h plate" id="h-obj"><div class="lbl">Objective</div><div class="txt"></div></div>
    <div class="h" id="h-heat"><div class="stars">${star.repeat(5)}</div><div class="sub"></div></div>
    <div class="h" id="h-map"><div id="h-radar"><canvas></canvas></div><div id="h-hpw"><div id="h-hp"><i></i></div></div></div>
    <div class="h" id="h-stat"><div class="lbl wpn"></div><div class="row"><img class="ico" alt=""><div class="big"></div></div></div>
    ${timesSquare ? '<div id="h-location"><span></span><small></small></div>' : ''}
    <div class="h" id="h-prompt"></div>
    <div class="h" id="h-say"><div class="lbl who"></div><div class="ln"><span></span></div></div>
    <div class="h" id="h-cross"><i></i><i></i><i></i><i></i></div>
    <div class="h" id="h-banner"><div class="t"></div><div class="s"></div></div>
    <div class="h" id="h-end"><div class="band"></div><div class="rule"></div><div class="well"><span class="word"></span></div><div class="meta"><div class="lbl"></div><div class="ln"></div></div><div class="hint"></div></div>
    <div class="h" id="h-fade"></div>
    <div class="h" id="h-title">${G.level.brand
      ? `<h1>${brandImage(G.level.brand)}</h1>`
      : '<h1>GTA Times Square</h1><div class="tag lbl">Port Meridian · after the rain</div>'}
      ${G.level.brand ? `<div class="ts-start"><button type="button">Enter Times Square <span aria-hidden="true">›</span></button></div>` : `<div class="keys">${TITLE_KEYS.map((id) => { const b = BINDINGS.find((x) => x.id === id); return `<b>${capsOf(b).join(' / ')}</b><span>${b.label}</span>`; }).join('')}</div>
      <div class="go">Click to roam free</div>`}</div>`;
  const $ = (id) => root.querySelector(id);
  const el = { obj: $('#h-obj'), objTxt: $('#h-obj .txt'), heat: $('#h-heat'), stars: [...root.querySelectorAll('#h-heat svg')], heatSub: $('#h-heat .sub'), statBox: $('#h-stat'), stat: $('#h-stat .big'), wpn: $('#h-stat .wpn'), ico: $('#h-stat .ico'),
    scope: $('#h-scope'), hp: $('#h-hp i'), hpBar: $('#h-hp'), hpw: $('#h-hpw'), map: $('#h-map'), say: $('#h-say'), sayWho: $('#h-say .who'), sayLn: $('#h-say .ln span'),
    prompt: $('#h-prompt'), cross: $('#h-cross'), banner: $('#h-banner'), bT: $('#h-banner .t'), bS: $('#h-banner .s'), radar: $('#h-radar canvas'), radarBox: $('#h-radar'), dmg: $('#h-dmg'), title: $('#h-title'),
    end: $('#h-end'), endWord: $('#h-end .word'), endLbl: $('#h-end .meta .lbl'), endLn: $('#h-end .meta .ln'), endHint: $('#h-end .hint'), fade: $('#h-fade') };
  const ctx = el.radar.getContext('2d');
  let bannerUntil = 0, sayUntil = 0, hitUntil = 0, dmg = 0, shown = false, level = 0, armed = false, inCar = false;
  el.banner.style.opacity = 0; el.cross.style.opacity = 0; el.prompt.style.opacity = 0; el.scope.style.display = 'none'; el.ico.style.display = 'none';

  const location = $('#h-location');
  let locationUntil = 0, nextLocationCheck = 0;
  function updateLocation(x, z) {
    if (!location || !shown || G.time.t < nextLocationCheck) return;
    nextLocationCheck = G.time.t + .35;
    let street, distance = Infinity;
    for (const road of G.level.streets) {
      const [along, across] = road.axis === 'x' ? [x,z] : [z,x];
      const d = Math.hypot(across - road.c, Math.max(road.from - along, 0, along - road.to));
      if (d < distance) { distance = d; street = road; }
    }
    const island=G.level.island;
    if (island && !island.core(x,z)) street=island.roadAt(x,z).street;
    const district = G.level.districtAt?.(x,z)?.name || G.level.name;
    const label = street?.name || district;
    if (location.firstChild.textContent !== label || location.lastChild.textContent !== district) {
      location.firstChild.textContent = label;
      location.lastChild.textContent = district;
      locationUntil = G.time.t + 5;
    }
    location.classList.toggle('on', G.time.t < locationUntil);
  }
  const show = (e, v) => { e.style.opacity = v ? 1 : 0; };
  const api = {
    el,
    setVisible(v) { shown = !!v; show(el.map, v); show(el.statBox, v && (armed || inCar)); show(el.heat, v && level > 0); show(el.obj, v && !!el.objTxt.textContent); if (!v) { api.say(); location?.classList.remove('on'); } else if (location) locationUntil = G.time.t + 5; },
    showTitle(v) { el.title.style.display = v ? 'flex' : 'none'; },
    onStart(fn) { el.title.addEventListener('click', fn); },
    objective(text) { el.objTxt.textContent = text || ''; show(el.obj, !!text && shown); },
    wanted(lv, evading, sub) { level = lv; el.stars.forEach((s, i) => s.classList.toggle('on', i < lv)); el.heat.classList.toggle('evading', !!evading && lv > 0); el.heatSub.textContent = sub || ''; show(el.heat, shown && lv > 0); },
    stat(main, small) { const h = main + (small ? `<small>${small}</small>` : ''); if (h !== api._stat) { api._stat = h; el.stat.innerHTML = h; } inCar = small === 'mph'; root.classList.toggle('in-car', inCar); },   // (in-car: only vertical.css reads it)
    // what is in the hands (blank in a car), with its outline drawn from the model
    weapon(name, icon) { if (name !== api._wpn) { api._wpn = name; el.wpn.textContent = name || ''; } armed = !!name && !/^fists$/i.test(name); if (icon !== api._ico) { api._ico = icon; if (icon) el.ico.src = icon; el.ico.style.display = icon ? 'block' : 'none'; } },
    scope(v) { el.scope.style.opacity = v ? 1 : 0; el.scope.style.display = v ? 'block' : 'none'; },                                                   // the sniper's sight: a dark surround and a reticle
    health(f) { f = Math.max(0, Math.min(1, f)); el.hp.style.width = Math.round(f * 100) + '%'; el.hpBar.classList.toggle('low', f < 0.35); },
    prompt(key, text) { if (!text) { el.prompt.style.opacity = 0; return; } const h = `<b>${key}</b>${text}`; if (h !== api._prompt) { api._prompt = h; el.prompt.innerHTML = h; } el.prompt.style.opacity = 1; },
    // A line of dialogue: who is speaking (amber, small) over what they say. seconds omitted: long enough to read it
    // (about three words a second, between 2.2 and 8 s of game time). say() with no text clears it. Returns the seconds.
    say(speaker, text, seconds) {
      if (!text) { el.say.style.opacity = 0; sayUntil = 0; return 0; }
      const s = seconds > 0 ? seconds : Math.min(8, Math.max(2.2, 1.2 + String(text).trim().split(/\s+/).length * 0.34));
      el.sayWho.textContent = speaker || ''; el.sayWho.style.display = speaker ? 'inline-block' : 'none'; el.sayLn.textContent = text;
      el.say.style.opacity = 1; sayUntil = G.time.t + s; return s;
    },
    speaking: () => sayUntil > 0,
    crosshair(v) { el.cross.style.opacity = v ? 0.9 : 0; },
    // vertical mode: the crosshair goes where the aim ray meets the picture (x, y as shares of the window); null puts it back
    crosshairAt(x, y) { if (x == null) { el.cross.style.left = el.cross.style.top = ''; return; } el.cross.style.left = (x * 100).toFixed(3) + '%'; el.cross.style.top = (y * 100).toFixed(3) + '%'; },
    hitMarker() { hitUntil = G.time.t + 0.15; },
    damageFlash(intensity = 1) { dmg = intensity; },
    banner(title, sub, seconds = 4) { el.bT.textContent = title; el.bS.textContent = sub || ''; el.banner.classList.toggle('toast', !title); el.banner.style.opacity = 1; bannerUntil = seconds > 0 ? G.time.t + seconds : Infinity; },
    clearBanner() { el.banner.style.opacity = 0; bannerUntil = 0; },
    // a short one-line notice (the banner's small line only); never replaces a banner that is waiting for a key
    toast(text, seconds = 1.6) { if (bannerUntil === Infinity) return; api.banner('', text, seconds); },
    // The DOWN / BOOKED screen. kind: 'down' | 'booked'; word is what it says; label and line are the two small lines.
    // It arrives in three beats: the band and the rule (here), the word (endWord), the small lines (endMeta). With
    // staged left out all three start at once.
    end(kind, word, label, line, staged = false) { el.end.className = 'h ' + kind; el.endWord.textContent = word; el.endLbl.textContent = label || ''; el.endLn.textContent = line || ''; el.endHint.classList.remove('on'); void el.end.offsetWidth; el.end.classList.add('on'); if (!staged) { api.endWord(); api.endMeta(); } },
    endWord() { el.end.classList.add('w'); },
    endMeta() { el.end.classList.add('m'); },
    endHint(key, text) { el.endHint.innerHTML = `<b>${key}</b>${text}`; el.endHint.classList.add('on'); },
    endOff() { el.end.classList.remove('on', 'w', 'm'); el.endHint.classList.remove('on'); },
    fade(v) { el.fade.style.opacity = v; },
    // The map: a 3:2 plate that turns with the view (ahead is always up), an N on the rim for true north. It shows 116 m ahead
    // and behind and about 174 m to each side (wave 2: twice as far as before): buildings are dark blocks, streets the
    // light bands between them. blips: [{ x, z, kind: 'police' | 'target' | 'store' | 'car', heading }]
    overview() { return api.mapPic ||= drawMap(G); },
    radar(cx, cz, yaw, blips) {
      updateLocation(cx,cz);
      const dpr = Math.min(3, window.devicePixelRatio || 1), W = Math.round((el.radarBox.clientWidth || 180) * dpr), H = Math.round((el.radarBox.clientHeight || 120) * dpr);
      if (el.radar.width !== W || el.radar.height !== H) { el.radar.width = W; el.radar.height = H; }
      const hw = W / 2, hh = H / 2, u = Math.max(H / 228, 0.8 * dpr), scale = hh / RADAR_HALF;   // (marks never smaller than they are at 1080p, so a small window can still read them)
      // the plate, a plain rectangle drawn `inset` inside the canvas edge; reach(): how far its rim is in a direction
      const plate = (inset) => { ctx.beginPath(); ctx.rect(inset - hw, inset - hh, W - 2 * inset, H - 2 * inset); };
      const reach = (sx, sy, inset) => Math.min((hw - inset) / (Math.abs(sx) + 1e-6), (hh - inset) / (Math.abs(sy) + 1e-6));
      ctx.setTransform(1, 0, 0, 1, hw, hh); ctx.clearRect(-hw, -hh, W, H);
      ctx.save(); plate(1.5 * u); ctx.fillStyle = 'rgba(30,33,40,.86)'; ctx.fill(); ctx.clip();
      ctx.rotate(yaw); ctx.scale(scale, scale); ctx.translate(-cx, -cz);
      // A big level (the city: a thousand lots) is drawn once into a picture of the whole map at MAP_PPM pixels a
      // metre, water and piers included, and that picture is laid under the plate each frame.
      if (G.level.lots.length > 300) {
        if (G.level.island && (!api.local || Math.abs(cx-api.local.x0-440)>150 || Math.abs(cz-api.local.z0-440)>150))
          api.local=drawMap(G,{x:cx,z:cz});
        const m = api.local || api.overview(); ctx.imageSmoothingEnabled = true; ctx.drawImage(m.canvas, m.x0, m.z0, m.w, m.h);
        ctx.restore();
      } else {
      ctx.strokeStyle = 'rgba(244,241,234,.34)'; ctx.lineCap = 'butt';
      for (const s of G.level.streets) { ctx.lineWidth = s.half * 2 + (s.sidewalk || 0) * 0.8; ctx.beginPath(); if (s.axis === 'x') { ctx.moveTo(s.from, s.c); ctx.lineTo(s.to, s.c); } else { ctx.moveTo(s.c, s.from); ctx.lineTo(s.c, s.to); } ctx.stroke(); }
      const bw = G.level.broadway; if (bw) { ctx.lineWidth = 16; ctx.beginPath(); ctx.moveTo(bw.mid(-400), -400); ctx.lineTo(bw.mid(400), 400); ctx.stroke(); }
      ctx.strokeStyle = 'rgba(244,241,234,.18)';
      for (const a of G.level.alleys || []) { ctx.lineWidth = a.half * 2; ctx.beginPath(); ctx.moveTo(a.c, a.from); ctx.lineTo(a.c, a.to); ctx.stroke(); }
      // buildings: the blocks, dark, with a hairline edge so neighbouring ones read apart
      ctx.fillStyle = 'rgba(7,8,11,.9)'; ctx.strokeStyle = 'rgba(244,241,234,.1)'; ctx.lineWidth = 0.6;
      for (const l of G.level.lots) { const pts = l.poly; ctx.beginPath(); if (pts) { ctx.moveTo(pts[0][0], pts[0][1]); for (const q of pts) ctx.lineTo(q[0], q[1]); ctx.closePath(); } else ctx.rect(l.minX, l.minZ, l.maxX - l.minX, l.maxZ - l.minZ); ctx.fill(); ctx.stroke(); }
      ctx.restore();
      }
      // blips, in the map's own frame; one that is off the map waits on the rim in its direction
      const cs = Math.cos(yaw), sn = Math.sin(yaw);
      const order = { store: 0, car: 1, target: 2, police: 3 };
      for (const b of [...blips].sort((p, q) => (order[p.kind] ?? 9) - (order[q.kind] ?? 9))) {
        const dx = (b.x - cx) * scale, dz = (b.z - cz) * scale; let x = dx * cs - dz * sn, y = dx * sn + dz * cs; const d = Math.hypot(x, y) || 1, lim = reach(x / d, y / d, 13 * u), edge = d > lim;
        if (edge) { x *= lim / d; y *= lim / d; }
        ctx.lineJoin = 'round';
        if (b.kind === 'target') { const r = 9 * u; ctx.fillStyle = '#ffb056'; ctx.strokeStyle = 'rgba(8,10,14,.9)'; ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.86, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.86, y); ctx.closePath(); ctx.stroke(); ctx.fill(); }
        else if (b.kind === 'store') { // a shop: a small bag, amber outline on dark
          const r = 8.5 * u; ctx.fillStyle = 'rgba(8,10,14,.92)'; ctx.strokeStyle = '#ffb056'; ctx.lineWidth = 1.8 * u;
          ctx.beginPath(); ctx.rect(x - r, y - r * 0.55, r * 2, r * 1.6); ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.arc(x, y - r * 0.55, r * 0.5, Math.PI, 0); ctx.stroke();
        } else if (b.kind === 'car') { // his car: a rounded body pointing the way it is parked, white on dark
          // right beside him: smaller and moved out from under his arrow (which is drawn last, on top)
          const dc = Math.hypot(x, y), clash = dc < 22 * u, sc = clash ? 0.62 : 1;
          if (clash) { const ux = dc > 0.5 ? x / dc : 0.7, uy = dc > 0.5 ? y / dc : 0.7; x = ux * 22 * u; y = uy * 22 * u; }
          ctx.save(); ctx.translate(x, y); if (!edge) ctx.rotate(Math.PI - (b.heading || 0) + yaw);
          // (hollow, so it never reads as him: he is the solid arrow)
          const w = 6 * u * sc, l = 10.5 * u * sc; ctx.fillStyle = 'rgba(8,10,14,.92)'; ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 2.2 * u;
          ctx.beginPath(); ctx.roundRect ? ctx.roundRect(-w, -l, w * 2, l * 2, 2.5 * u) : ctx.rect(-w, -l, w * 2, l * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#f4f1ea'; ctx.fillRect(-w * 0.55, -l * 0.5, w * 1.1, l * 0.32); ctx.restore();
        }
        else { ctx.fillStyle = b.kind === 'police' ? (Math.floor(G.time.t * 4) % 2 ? '#ff5a45' : '#7fb0ff') : '#f4f1ea'; ctx.strokeStyle = 'rgba(8,10,14,.9)'; ctx.lineWidth = 1.6 * u; ctx.beginPath(); ctx.arc(x, y, 6 * u, 0, 6.283); ctx.stroke(); ctx.fill(); }
      }
      // rim, an amber edge down the left like the other plates, and north: with the view turned by yaw, north (-Z) is this way
      ctx.lineWidth = 1.6 * u; ctx.strokeStyle = 'rgba(244,241,234,.45)'; plate(1.5 * u); ctx.stroke();
      if (!timesSquare) { ctx.fillStyle = '#ffb056'; ctx.fillRect(-hw + 1.5 * u, -hh + 1.5 * u, 3.2 * u, H - 3 * u); }
      // (true north: a level may give it as a direction on the ground, G.level.trueNorth = [x, z]; Manhattan's grid runs
      // 29 degrees east of north, so in the city north lies 29 degrees to the left of uptown. Without one, north is -Z.)
      const tn = G.level.trueNorth || [0, -1], nsx = tn[0] * cs - tn[1] * sn, nsy = tn[0] * sn + tn[1] * cs;
      const nd = reach(nsx, nsy, 15 * u), nx = nsx * nd, ny = nsy * nd;
      ctx.fillStyle = 'rgba(8,10,14,.88)'; ctx.beginPath(); ctx.arc(nx, ny, 10.5 * u, 0, 6.283); ctx.fill();
      ctx.fillStyle = timesSquare ? '#fff' : '#ffb056'; ctx.font = `700 ${Math.round(17 * u)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('N', nx, ny + u);
      // he is the arrow in the middle, always pointing ahead
      ctx.fillStyle = '#f4f1ea'; ctx.strokeStyle = 'rgba(8,10,14,.9)'; ctx.lineWidth = 2 * u; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(0, -12 * u); ctx.lineTo(8 * u, 9 * u); ctx.lineTo(0, 4 * u); ctx.lineTo(-8 * u, 9 * u); ctx.closePath(); ctx.stroke(); ctx.fill();
      api.radarView = { cx, cz, yaw, half: RADAR_HALF, north: [nsx, nsy] };   // (what it shows, for the checks)
    },
    update(dt) {
      if (bannerUntil && G.time.t > bannerUntil) api.clearBanner();
      if (sayUntil && G.time.t > sayUntil) api.say();
      el.cross.classList.toggle('hit', G.time.t < hitUntil);
      dmg = Math.max(0, dmg - dt * 1.5); el.dmg.style.opacity = dmg;
      // quiet when there is nothing to say: empty hands on foot show nothing in the corner
      if (shown) el.statBox.style.opacity = armed || inCar ? 1 : 0;
    },
  };
  root.say = api.say;   // (G.hud.say(speaker, text, seconds): the same call, for a mission script that only has G)
  return api;
}
