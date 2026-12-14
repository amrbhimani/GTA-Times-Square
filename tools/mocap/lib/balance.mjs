// Poses built on the playable rig. All distances in metres. +Z faces forward.
// Encode the same tracks for both engines, including the sole clearance used by collision.
import {Quaternion, Vector3, Euler} from 'three';
import {IDX, LOCAL, NB, poseFK} from './rig.mjs';

const rot = (x=0,y=0,z=0) => new Quaternion().setFromEuler(new Euler(x,y,z,'YXZ'));
const local = (parent, world) => parent.clone().invert().multiply(world);
const minus = (a,b) => a.clone().sub(b);
const vec = (x,y,z) => new Vector3(x,y,z);

// Solve in the plane of the foot. Both segments keep their rest lengths.
// The knee tracks the turned-out toe even when the pelvis shifts sideways.
function placeLeg(q, hips, side, s, pitch, clearance, trail, stride=false) {
  const thigh = IDX['thigh'+side], shin = thigh+1, foot = thigh+2, toe = thigh+3;
  const yaw = .106*s;
  const shoe = rot(pitch,yaw);
  const ball = LOCAL[toe].clone().applyQuaternion(shoe);
  const toes = rot(pitch*.38,yaw);
  const tip = vec(0,-.03,.075).applyQuaternion(toes).add(ball);
  const heel = vec(0,-.085,-.07).applyQuaternion(shoe);
  const target = vec(s*(stride ? .09 : .116), clearance - Math.min(tip.y,heel.y), stride ? -trail : -.031+s*.014-trail);
  const hip = LOCAL[thigh].clone().applyQuaternion(q[0]).add(hips);
  const axis = minus(target,hip), length = axis.length();
  axis.normalize();
  const a = LOCAL[shin].length(), b = LOCAL[foot].length();
  if (length >= a+b) throw new Error('Unreachable ankle at '+hips.toArray());
  const along = (a*a-b*b+length*length)/(2*length);
  const bend = vec(Math.sin(yaw),0,Math.cos(yaw));
  bend.addScaledVector(axis,-axis.dot(bend)).normalize();
  const knee = hip.clone().addScaledVector(axis,along).addScaledVector(bend,Math.sqrt(a*a-along*along));
  function aim(bone,direction) {
    const twist = rot(0,yaw);
    const rest = LOCAL[bone].clone().normalize().applyQuaternion(twist);
    return new Quaternion().setFromUnitVectors(rest,direction.normalize()).multiply(twist);
  }
  const upper = aim(shin,minus(knee,hip)), lower = aim(foot,minus(target,knee));
  q[thigh] = local(q[0],upper);
  q[shin] = local(upper,lower);
  q[foot] = local(lower,shoe);
  q[toe] = local(shoe,toes);
}

function pose({shift=0,breath=0,drop=0,lean=.04,arm=.094,elbow=.19,open=.05,pitch=0,tuck=0,trail=0}) {
  const q = Array.from({length:NB},()=>new Quaternion());
  const hips = vec(.021*shift,.974-drop,.002-.49*drop);
  q[0] = rot(.23*lean,.022*shift,-.012*shift);
  q[1] = rot(.39*lean,0,.02*shift);
  q[2] = rot(.27*lean+.008*breath,-.03*shift,.014*shift);
  q[3] = rot(.11*lean,0,-.009*shift);
  q[4] = rot(-.47*lean);
  q[5] = rot(-.24*lean);
  const chest = poseFK(q,hips).G[IDX.spine3];
  for(const [side,s] of [['L',1],['R',-1]]) {
    const clav = IDX['clav'+side];
    const shoulder = rot(0,-.033*s,s*(-.065+.014*breath)-.023*shift);
    q[clav] = shoulder;
    // Specify upper-arm pitch in world space so the arm hangs as the chest moves.
    // Stagger the two arm swings in flight. Bring the forearms inward as
    // the elbows fold, then let the hands fall behind the hips on landing.
    const swing = Math.min(1, tuck * 6 + pitch * .9);
    const upper = rot(arm + s*(.023 + .22*swing) + .016*breath, -s*(.08 + .29*swing), s*open);
    q[clav+1] = local(chest.clone().multiply(shoulder),upper);
    q[clav+2] = rot(-elbow - s*(.024 + .09*swing),0,-s*.038);
    q[clav+3] = rot(.038,-s*.1,-s*.024);
    placeLeg(q,hips,side,s,pitch,tuck*(1+.09*s),trail*(1+.3*s));
  }
  return {q,hips};
}

// Drive the shoulder from heel contact. The wrist trails the elbow on the
// backswing and curls in towards the ribs on the return. Leave the captured
// hips, leg rotations, vertical bob and foot contacts intact.
export function stride(c) {
  const loop = c.kind === 'loop';
  const ease = x => { const t = Math.min(1,Math.max(0,x)); return t*t*(3-2*t); };
  c.frames.forEach(({q}, i) => {
    const phase = loop ? i/c.n : c.phase[i];
    if (phase < 0) return;
    const speed = loop ? c.speed : c.speed[i];
    const run = ease((speed-1.55)/2.35);
    // Fade in over measured steps only. Starts and stops retain the
    // captured anticipation and braking outside the phase track.
    let w = .87;
    if (!loop) {
      let span = 1;
      while (span < 8 && c.phase[i-span] >= 0 && c.phase[i+span] >= 0) span++;
      w *= ease((span-1)/7)*ease((speed-.45)/1.3);
    }
    const cycle = phase*2*Math.PI;
    const turn = (.012+.048*run)*Math.cos(cycle-.12)*w;
    q[IDX.spine2].multiply(rot(0,turn*.5));
    q[IDX.spine3].multiply(rot(0,turn*.5));
    q[IDX.neck].multiply(rot(0,-turn*.65));
    q[IDX.head].multiply(rot(0,-turn*.35));
    for(const [side,s] of [['L',1],['R',-1]]) {
      const clav = IDX['clav'+side];
      const swing = s*Math.cos(cycle+.05+.21*run);
      const lag = s*Math.cos(cycle-.38);
      const back = (1+swing)*.5;
      const reach = .05+.10*run + (.29+.45*run)*swing;
      const fold = .28+run*.92 - (.115+.19*run)*lag;
      const flare = .115+.084*back+run*.18*back;
      q[clav].slerp(rot(0,s*(.064*swing-.028),s*(.012-.045*swing)),w);
      q[clav+1].slerp(rot(reach,-s*(.09+.16*run)*(1-back),s*flare),w);
      q[clav+2].slerp(rot(-fold,-s*.05,-s*(.047+.14*run)),w);
      q[clav+3].slerp(rot(.048*lag,-s*.15,-s*.046),w);
    }
  });
}

export function idle(fps) {
  const dur=8, n=dur*fps/2;
  const frames=Array.from({length:n},(_,i)=>{
    const t=i*2*Math.PI/n, shift=Math.sin(t+.32*Math.sin(2*t));
    return pose({shift,open:.082,elbow:.22,breath:Math.sin(2*t+.3),drop:.002*Math.cos(t)**2,lean:.042+.012*Math.cos(t)});
  });
  return {kind:'idle',frames,n,dur,contacts:Array(n).fill(3)};
}

// Countermovement, heel lift, knee flexion in flight, then forefoot contact
// and a short eccentric landing. The controller integrates the ballistic arc.
const keys = [
  // frame, hip drop, torso pitch, arm swing, elbow bend, spread, shoe pitch, clearance, trail
  [0,   0,    .04, .094,.19,.05,0,0,0],
  [6,   .072, .21, .49,.22,.08,0,0,0],
  [10,  .135, .39, .72,.26,.12,0,0,0],
  [13,  .103, .31, .31,.47,.11,.035,0,0],
  [16,  .018, .16,-.33,.66,.13,.135,0,0],
  [17, -.014, .10,-.52,.83,.14,.22,0,0],
  [21, -.008, .105,-.70,1.13,.21,.40,.038,.085],
  [28,  .009, .19,-.44,1.24,.27,.45,.115,.132],
  [33,  .012, .23,-.21,1.18,.30,.38,.14,.11],
  [40,  .005, .19, .14,.90,.29,.24,.079,.048],
  [45, -.003, .16, .21,.69,.25,.17,.016,.012],
  [47,  .002, .18, .18,.62,.23,.13,0,0],
  [51,  .115, .32, .03,.47,.21,0,0,0],
  [55,  .155, .39, .01,.38,.19,0,0,0],
  [62,  .084, .22, .20,.29,.10,0,0,0],
  [70,  .012, .068,.14,.22,.06,0,0,0],
  [76,  0,    .04, .094,.19,.05,0,0,0],
];
// Slope-limited cubic Hermite interpolation, flat tangent at every extremum.
function curve(i,k,keysForTrack=keys) {
  const keys=keysForTrack;
  let a=0;
  while(i>keys[a+1][0])a++;
  const slope=j=>(keys[j+1][k]-keys[j][k])/(keys[j+1][0]-keys[j][0]);
  const tangent=j=>{
    if(j===0||j===keys.length-1)return 0;
    const x=slope(j-1),y=slope(j);
    return x*y<=0 ? 0 : 2*x*y/(x+y);
  };
  const dt=keys[a+1][0]-keys[a][0], t=(i-keys[a][0])/dt;
  return keys[a][k]+(keys[a+1][k]-keys[a][k])*t*t*(3-2*t)
    +dt*t*(1-t)*((1-t)*tangent(a)-t*tangent(a+1));
}
export function verticalJump() {
  const take=17,land=47,n=77,frames=[],contacts=[],tuck=[];
  for(let i=0;i<n;i++){
    const [drop,lean,arm,elbow,open,pitch,lift,trail]=keys[0].slice(1).map((_,k)=>curve(i,k+1));
    frames.push(pose({drop,lean,arm,elbow,open,pitch,tuck:lift,trail}));
    contacts.push(i<=take||i>=land?3:0);
    tuck.push(lift*.91);
  }
  return {kind:'jump',take,land,n,dur:(n-1)/60,frames,contacts,tuck,rootZ:Array(n).fill(0),speed:Array(n).fill(0)};
}

// Single support into a running split, then land on the opposite foot.
// f, hip height, torso, push ankle z / clearance / pitch, reaching ankle
// z / clearance / pitch, swing of the arm opposite the reaching knee.
const leap = [
  [0,  .90,.17, .275,0,.03,  -.44,.23,.81,  .65],
  [5,  .85,.29, .056,0,0,    -.37,.34,.86,  .22],
  [10, .91,.33,-.163,0,.30,  -.08,.35,.80, -.46],
  [13, .98,.27,-.295,0,.56,   .12,.32,.66, -.91],
  [17, .99,.22,-.43,.12,.82, .25,.29,.54,-1.09],
  [22, .98,.20,-.51,.24,.97, .31,.275,.38,-1.02],
  [29, .96,.23,-.48,.29,.92, .38,.238,.22,-.76],
  [35, .95,.23,-.42,.25,.85, .43,.158,.10,-.48],
  [41, .93,.18,-.39,.21,.78, .41,.072,.04,-.22],
  [46, .91,.15,-.40,.195,.69,.28,0,.055, -.07],
  [51, .84,.24,-.37,.24,.81, .102,0,.02,  .12],
  [56, .87,.28,-.15,.29,.88,-.076,0,.20, .34],
  [62, .955,.22,.15,.26,.54,-.29,0,.52, .59],
];
export function runningJump(mirror) {
  const take=13,land=46,n=63,frames=[],contacts=[],tuck=[],rootZ=[],speed=[];
  for(let i=0;i<n;i++){
    const [y,lean,z0,h0,p0,z1,h1,p1,pump]=leap[0].slice(1).map((_,k)=>curve(i,k+1,leap));
    const hips=vec(0,y,0), q=Array.from({length:NB},()=>new Quaternion());
    const lead=mirror ? 1 : -1;
    q[0]=rot(.25*lean,.11*lead*pump);
    q[1]=rot(.35*lean,-.11*lead*pump);
    q[2]=rot(.26*lean,-.12*lead*pump);
    q[3]=rot(.14*lean,-.07*lead*pump);
    q[4]=rot(-.39*lean,.1*lead*pump);
    q[5]=rot(-.41*lean,.09*lead*pump);
    const chest=poseFK(q,hips).G[IDX.spine3];
    for(const [side,s] of [['L',1],['R',-1]]){
      const front=s===lead;
      const clav=IDX['clav'+side], swing=front?-pump:pump;
      q[clav]=rot(0,-.05*s,-.04*s);
      const upper=rot(.27+swing*.83,-s*.14,s*(.16+.07*Math.abs(pump)));
      q[clav+1]=local(chest.clone().multiply(q[clav]),upper);
      q[clav+2]=rot(-1.19+.22*swing,0,-s*.07);
      q[clav+3]=rot(.03,-s*.09);
      placeLeg(q,hips,side,s,front?p1:p0,front?h1:h0,front?-z1:-z0,true);
    }
    frames.push({q,hips});
    contacts.push(i<=take?(mirror?2:1):i>=land?(mirror?1:2):0);
    tuck.push(Math.min(h0,h1));
    rootZ.push(i <= land ? .57*i/take : .57*(land/take+(i-land)/(n-1-land)));
    speed.push(i <= land ? .57*60/take : .57*60/(n-1-land));
  }
  return {kind:'jump',take,land,n,dur:(n-1)/60,frames,contacts,tuck,rootZ,speed};
}
