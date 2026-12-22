// The pause map uses the same streets, piers and coordinate transform as the live radar.
export function makePauseMap(G, world, panel) {
  const canvas = panel.querySelector('canvas'), ctx = canvas.getContext('2d');
  const label = panel.querySelector('.map-place');
  const island=G.level.island, initial=island?16:2, limit=island?64:4;
  let zoom = initial, center, drag, scale;
  if (island) {
    canvas.style.touchAction='none';
    canvas.style.cursor='grab';
    canvas.addEventListener('pointerdown',e=>{
      canvas.setPointerCapture(e.pointerId);
      drag={x:e.clientX,z:e.clientY};
    });
    canvas.addEventListener('pointermove',e=>{
      if (!drag || zoom===1) return;
      const b=G.level.playable;
      center??={x:world.player.pos.x,z:world.player.pos.z};
      center.x=Math.min(b.maxX,Math.max(b.minX,center.x+(drag.x-e.clientX)/scale));
      center.z=Math.min(b.maxZ,Math.max(b.minZ,center.z+(drag.z-e.clientY)/scale));
      drag={x:e.clientX,z:e.clientY};
      draw();
    });
    canvas.addEventListener('lostpointercapture',()=>{drag=null;});
  }

  function draw() {
    if (!canvas.clientWidth) return;
    const dpi = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpi); canvas.height = Math.round(canvas.clientHeight * dpi);
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
    const w = canvas.width / dpi, h = canvas.height / dpi, map = world.hud.overview();
    const player = world.player.pos;
    scale = Math.min(w / map.w, h / map.h) * zoom;
    const cx = zoom === 1 ? map.x0 + map.w / 2 : center?.x ?? player.x;
    const cz = zoom === 1 ? map.z0 + map.h / 2 : center?.z ?? player.z;
    const x = n => w / 2 + (n - cx) * scale, y = n => h / 2 + (n - cz) * scale;
    ctx.fillStyle = '#24282a'; ctx.fillRect(0,0,w,h);
    ctx.drawImage(map.canvas, x(map.x0), y(map.z0), map.w * scale, map.h * scale);
    // The diagram shows real street names and the player's position even when the time is frozen.
    ctx.font = '600 12px "Helvetica Neue", Arial'; ctx.textAlign = 'center'; ctx.lineWidth = 3;
    ctx.strokeStyle = '#191c1e'; ctx.fillStyle = '#e0e4e4';
    let lastX = -Infinity, lastY = -Infinity;
    if (!island || zoom>16) for (const road of [...G.level.streets].sort((a,b)=>a.c-b.c)) {
      const vertical = road.axis === 'z', pos = vertical ? x(road.c) : y(road.c);
      if (vertical ? pos < 38 || pos > w-40 || pos-lastX < 86 : pos < 42 || pos > h-20 || pos-lastY < 38) continue;
      if (vertical) lastX=pos; else lastY=pos;
      const from=vertical ? y(road.from) : x(road.from), to=vertical ? y(road.to) : x(road.to);
      const extent=vertical ? h : w;
      if (to<22 || from>extent-22) continue;
      const anchor=Math.max(Math.max(22,from),Math.min(Math.min(extent-22,to),vertical ? h*.25 : w*.77));
      const ax=vertical ? pos : anchor, ay=vertical ? anchor : pos;
      ctx.save();ctx.translate(ax,ay);if(vertical) ctx.rotate(-Math.PI/2);
      ctx.strokeText(road.name,0,0); ctx.fillText(road.name,0,0);ctx.restore();
    }
    if (island) {
      const used=[];
      const mark=(a,b,name)=>{
        if (a<25 || a>w-25 || b<20 || b>h-20 || used.some(([u,v])=>Math.abs(a-u)<135 && Math.abs(b-v)<23)) return;
        used.push([a,b]); ctx.strokeText(name,a,b); ctx.fillText(name,a,b);
      };
      if (zoom===1) {
        // Label the narrow island from the margins to keep the streets visible.
        const points=Object.entries(island.starts).map(([id,[a,b]])=>[id,x(a),y(b)]);
        points.push(['Times Square',x(0),y(0)]);
        points.sort((a,b)=>a[2]-b[2]);
        ctx.font='600 11px Helvetica Neue, Arial';
        points.forEach(([id,a,b],i)=>{
          const side=i%2?1:-1, end=w/2+side*(map.w*scale/2+16);
          const row=18+(h-54)*i/(points.length-1);
          ctx.strokeStyle='#87969b'; ctx.lineWidth=1;
          ctx.beginPath(); ctx.moveTo(a,b); ctx.lineTo(end,row); ctx.stroke();
          ctx.textAlign=side>0?'left':'right';
          const name=({'upper-west':'Upper West Side',park:'Central Park',east:'East Midtown',
            battery:'Financial District',soho:'SoHo',heights:'Washington Heights',village:'Greenwich Village'})[id] || id[0].toUpperCase()+id.slice(1);
          ctx.fillText(name,end+5*side,row+4);
        });
      } else if (zoom<=16) for (const area of island.areas)
        mark(x((area.minX+area.maxX)/2),y((area.minZ+area.maxZ)/2),area.name.split('-')[0]);
      else for (const road of island.roads) {
        if (road.width<10 || !road.name) continue;
        const a=(road.minX+road.maxX)/2,b=(road.minZ+road.maxZ)/2;
        if (!island.core(a,b)) mark(x(a),y(b),road.name);
      }
    }
    const px=x(player.x), py=y(player.z);
    ctx.save(); ctx.translate(px,py); ctx.rotate(Math.PI - world.player.yaw);
    ctx.fillStyle='#a4d883';ctx.strokeStyle='#fff';ctx.lineWidth=1.8;
    ctx.beginPath();ctx.moveTo(0,-10);ctx.lineTo(7,7);ctx.lineTo(0,4);ctx.lineTo(-7,7);ctx.closePath();ctx.fill();ctx.stroke();ctx.restore();
    label.textContent = G.level.districtAt?.(player.x,player.z)?.name || G.level.name;
    for (const button of panel.querySelectorAll('[data-zoom]')) button.disabled = Number(button.dataset.zoom) > 0 ? zoom >= limit : zoom <= 1;
  }
  function change(direction) { zoom = Math.max(1,Math.min(limit,zoom * (direction > 0 ? 2 : .5))); draw(); }
  for (const button of panel.querySelectorAll('[data-zoom]')) button.addEventListener('click',()=>{
    G.audio?.ui?.('menuSelect'); change(Number(button.dataset.zoom));
  });
  new ResizeObserver(()=>{if(panel.offsetWidth) draw();}).observe(canvas);
  return {draw, change, reset() { zoom=initial; center=null; draw(); }};
}
