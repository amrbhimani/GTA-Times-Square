// Wanted level. Stars hold while any police unit can see the player. Out of
// sight, a timer runs: the stars blink, then drop one at a time. Crimes push the level back up.
export function makeWanted(G, world) {
  const w = {
    level: 0, seen: false, everSeen: false, unseenFor: 0, sinceRaised: 0, evading: false, lastKnown: { x: 0, z: 0 }, peak: 0,
    HIDE_FIRST: 9, HIDE_NEXT: 6, SIGHT: 65,
    set(n, reason) {
      n = Math.max(0, Math.min(5, n)); if (n === w.level) return;
      const prev = w.level; w.level = n; w.peak = Math.max(w.peak, n);
      if (n > prev) { w.unseenFor = 0; w.sinceRaised = 0; const p = world.player.pos; w.lastKnown.x = p.x; w.lastKnown.z = p.z; }
      if (n === 0) { w.seen = false; w.everSeen = false; w.evading = false; }
      G.events.emit('wanted', { level: n, prev, reason });
    },
    atLeast(n, reason) { if (w.level < n) w.set(n, reason); else if (n > 0) { w.unseenFor = Math.min(w.unseenFor, 2); } },
    add(n, reason) { w.set(w.level + n, reason); },
    desiredUnits() { return [0, 1, 2, 3, 4, 5][w.level]; },
    // eyes: [{ x, y, z }] positions of police who could see the player this frame
    update(dt, eyes) {
      if (w.level === 0) { w.seen = false; w.evading = false; return; }
      const p = world.player.pos, py = p.y + 1.55; // above car roofs, so parked cars do not hide a standing player
      let seen = false;
      for (const e of eyes) {
        const d = Math.hypot(e.x - p.x, e.z - p.z);
        if ((!world.peds?.walking && d < 11) || (d < w.SIGHT && G.collision.lineOfSight({ x: e.x, y: e.y, z: e.z }, { x: p.x, y: py, z: p.z }))) { seen = true; break; }
      }
      w.seen = seen; w.sinceRaised += dt;
      if (seen) { w.everSeen = true; w.unseenFor = 0; w.lastKnown.x = p.x; w.lastKnown.z = p.z; w.evading = false; return; }
      // Police have not found the player yet: the clock only starts once someone has responded,
      // or after a grace period, so standing still at the crime scene does not clear the stars.
      if (!w.everSeen && w.sinceRaised < 30) return;
      w.unseenFor += dt; w.evading = w.unseenFor > 1.5;
      const need = w.HIDE_FIRST + 0; // time for the next star to drop
      if (w.unseenFor > need) { w.set(w.level - 1, 'evaded'); w.unseenFor = w.HIDE_FIRST - w.HIDE_NEXT; }
    },
  };
  // Crimes
  G.events.on('vehicle_hit', (e) => {
    const pv = world.player.vehicle; if (!pv || w.level === 0) return;
    const other = e.other || null;
    if ((e.vehicle === pv && other && other.isPolice) || (e.vehicle.isPolice && other === pv)) { if (e.speed > 7) w.atLeast(3, 'rammed police'); }
  });
  return w;
}
