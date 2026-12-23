// Every control in one table. The code that reads input asks this table for its keys, and the pause screen prints the
// same table, so the list on screen cannot drift from what the keys do.
//   keys: KeyboardEvent.code values; 'Mouse0' / 'Mouse2' are the left and right buttons, 'MouseMove' the mouse itself,
//   'Wheel' its wheel. hold: the action lasts while the key is held. where: the file that reads it.
//   pad: the controller buttons for the same action (input.js names them: A B X Y LB RB LT RT Back Start L3 R3, the
//   D-pad as Up Down Left Right, the sticks as LStick and RStick). The pause screen shows them beside the keys.
export const GROUPS = ['On foot', 'In a car', 'Weapons', 'Camera', 'Time of day and display', 'Game'];
export const BINDINGS = [
  { id: 'move', group: 'On foot', keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'], pad: ['LStick'], label: 'Walk (the left stick: tilt further to go faster)', where: 'player.js' },
  { id: 'sprint', group: 'On foot', keys: ['ShiftLeft', 'ShiftRight'], pad: ['A'], hold: true, label: 'Sprint (hold), jog (tap)', where: 'player.js' },
  { id: 'jump', group: 'On foot', keys: ['Space'], pad: ['X'], label: 'Jump (a hop standing, a leap on the move)', where: 'player.js' },
  { id: 'enter', group: 'On foot', keys: ['KeyF'], pad: ['Y'], label: 'Get in a car, by the door', where: 'player.js' },
  { id: 'throttle', group: 'In a car', keys: ['KeyW'], pad: ['RT'], label: 'Accelerate', where: 'player.js' },
  { id: 'brake', group: 'In a car', keys: ['KeyS'], pad: ['LT'], label: 'Brake, then reverse', where: 'player.js' },
  { id: 'steer', group: 'In a car', keys: ['KeyA', 'KeyD'], pad: ['LStick'], label: 'Steer (on a phone: tilt it like a wheel)', where: 'player.js' },
  { id: 'handbrake', group: 'In a car', keys: ['Space'], pad: ['B'], hold: true, label: 'Handbrake', where: 'player.js' },
  { id: 'exit', group: 'In a car', keys: ['KeyF'], pad: ['Y'], label: 'Get out (when nearly stopped)', where: 'player.js' },
  { id: 'right', group: 'In a car', keys: ['KeyR'], pad: ['X'], label: 'Right an overturned car', where: 'player.js' },
  { id: 'siren', group: 'In a car', keys: ['KeyE'], pad: ['L3'], label: 'Siren and lights on or off (in a police car)', where: 'player.js' },
  { id: 'aim', group: 'Weapons', keys: ['Mouse2'], pad: ['LT'], hold: true, label: 'Aim (the sniper rifle: scope)', where: 'player.js' },
  { id: 'fire', group: 'Weapons', keys: ['Mouse0'], pad: ['RT'], label: 'Fire, punch, slash, throw', where: 'player.js' },
  { id: 'reload', group: 'Weapons', keys: ['KeyR'], pad: ['B'], label: 'Reload', where: 'player.js' },
  { id: 'wheel', group: 'Weapons', keys: ['KeyQ'], pad: ['LB'], hold: true, label: 'Weapon wheel: point with the mouse or the right stick, let go to equip', where: 'wheel.js' },
  { id: 'slot', group: 'Weapons', keys: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8'], label: 'Fists, knife, pistol, rocket launcher, shotgun, rifle, sniper, grenades', where: 'wheel.js' },
  { id: 'cycle', group: 'Weapons', keys: ['Wheel'], pad: ['Left', 'Right'], label: 'Next or previous weapon', where: 'wheel.js' },
  { id: 'look', group: 'Camera', keys: ['MouseMove'], pad: ['RStick'], label: 'Look; in a car, look round', where: 'player.js' },
  { id: 'view', group: 'Camera', keys: ['KeyV'], pad: ['R3'], label: 'First or third person', where: 'player.js' },
  { id: 'tod', group: 'Time of day and display', keys: ['KeyT'], label: 'Skip to the next part of the day', where: 'main.js' },
  { id: 'resolution', group: 'Time of day and display', keys: ['KeyP'], label: 'Picture resolution: auto, 1x, 1.5x, 2x', where: 'main.js' },
  { id: 'fps', group: 'Time of day and display', keys: ['KeyG'], label: 'Frame rate counter on or off', where: 'pause.js' },
  { id: 'hud', group: 'Time of day and display', keys: ['KeyH'], pad: ['Back'], label: 'Hide or show the display', where: 'index.js' },
  { id: 'retry', group: 'Game', keys: ['Enter'], pad: ['A'], label: 'Continue, after DOWN or BOOKED', where: 'mission.js' },
  { id: 'pause', group: 'Game', keys: ['Escape'], pad: ['Start'], label: 'Pause (this screen); Escape again to play', where: 'pause.js' },
  { id: 'menu', group: 'Game', keys: ['ArrowUp', 'ArrowDown'], pad: ['Up', 'Down', 'A', 'B'], label: 'In this menu: choose (W / S too), Enter or Space to select (A on a controller, B or Start to go back)', where: 'pause.js' },
  { id: 'adjust', group: 'Game', keys: ['ArrowLeft', 'ArrowRight'], pad: ['Left', 'Right', 'LB', 'RB'], label: 'In this menu: change the chosen setting (hour, weather, on or off); otherwise switch tabs (A / D always do, LB / RB on a controller)', where: 'pause.js' },
  { id: 'zoom', group: 'Game', keys: ['Equal', 'Minus'], pad: ['RT', 'LT'], label: 'Pause map: zoom in or out', where: 'pause.js' },
  { id: 'rain', group: 'Game', keys: ['KeyY'], label: 'Rain on or off', where: 'rain.js' },
  { id: 'phone', group: 'Game', keys: ['KeyK'], label: 'Phone controller: show the QR code that connects a phone', where: 'phone/link.js' },
];
const BY = Object.fromEntries(BINDINGS.map((b) => [b.id, b]));
export const keysOf = (id) => BY[id].keys;
export const keyOf = (id) => BY[id].keys[0];
// input helpers: true if any of the action's keys is held / went down this frame
export const held = (I, id) => BY[id].keys.some((k) => I.down(k)) || !!BY[id].pad?.some((b) => I.padDown?.(b));
export const hit = (I, id) => BY[id].keys.some((k) => I.pressed(k)) || !!BY[id].pad?.some((b) => I.padHit?.(b));

// what a key is called on screen
const NAMES = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Equal: '+', Minus: '−', Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'Shift', Enter: 'Enter', Escape: 'Esc', Mouse0: 'Left click', Mouse2: 'Right click', MouseMove: 'Mouse', Wheel: 'Mouse wheel' };
export function capsOf(b) {
  const ks = b.keys;
  if (ks.length > 2 && ks.every((k) => k.startsWith('Digit'))) return [ks[0].slice(5) + ' – ' + ks[ks.length - 1].slice(5)];
  const out = []; for (const k of ks) { const n = NAMES[k] || k.replace(/^Key|^Digit/, ''); if (!out.includes(n)) out.push(n); }
  return b.hold ? out.map((n, i) => (i === 0 ? 'Hold ' + n : n)) : out;
}

// what a controller button is called on screen
const PAD_NAMES = { Up: 'D-pad ↑', Down: 'D-pad ↓', Left: 'D-pad ←', Right: 'D-pad →', LStick: 'Left stick', RStick: 'Right stick', L3: 'Left stick click', R3: 'Right stick click', Back: 'View', Start: 'Menu' };
export function padCapsOf(b) {
  const ps = b.pad || [];
  if (ps.length >= 2 && ps.slice(0, 2).join() === 'Up,Down') return ['D-pad ↑ ↓', ...ps.slice(2)];
  if (ps.length >= 2 && ps.slice(0, 2).join() === 'Left,Right') return ['D-pad ← →', ...ps.slice(2)];
  return ps.map((p) => PAD_NAMES[p] || p);
}
// the button to show in a prompt ("F Enter car"): the controller's while it is the thing in use; a small phone while the
// phone is (its own screen shows which button, lit)
const PHONE_CAP = '<svg viewBox="0 0 10 16" style="height:.86em;vertical-align:-.1em" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="1" y="1" width="8" height="14" rx="1.7"/><path d="M4 12.5h2"/></svg>';
export const promptCap = (I, id) => (I.usingPhone ? PHONE_CAP : I.usingPad && BY[id].pad ? BY[id].pad[0] : BY[id].keys[0].replace(/^Key/, ''));
