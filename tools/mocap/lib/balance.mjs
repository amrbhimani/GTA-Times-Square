// Poses built on the playable rig. All distances in metres. +Z faces forward.
// Encode the same tracks for both engines, including the sole clearance used by collision.
import {Quaternion, Vector3, Euler} from 'three';
import {IDX, LOCAL, NB, poseFK} from './rig.mjs';
import {soleHeight} from './loop.mjs';

const rot = (x=0,y=0,z=0) => new Quaternion().setFromEuler(new Euler(x,y,z,'YXZ'));
const local = (parent, world) => parent.clone().invert().multiply(world);
const minus = (a,b) => a.clone().sub(b);
const vec = (x,y,z) => new Vector3(x,y,z);

// Solve in the plane of the foot. Both segments keep their rest lengths.
// The knee tracks the turned-out toe even when the pelvis shifts sideways.
function placeLeg(q, hips, side, s, pitch, clearance, trail) {
  const thigh = IDX['thigh'+side], shin = thigh+1, foot = thigh+2, toe = thigh+3;
  const yaw = .106*s;
  const shoe = rot(pitch,yaw);
  const ball = LOCAL[toe].clone().applyQuaternion(shoe);
  const toes = rot(pitch*.38,yaw);
  const tip = vec(0,-.03,.075).applyQuaternion(toes).add(ball);
  const heel = vec(0,-.085,-.07).applyQuaternion(shoe);
  const target = vec(s*.116, clearance - Math.min(tip.y,heel.y), -.031+s*.014-trail);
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
  // The upper back bends gently over the pelvis (lib/posture.mjs POSTURE at rest); the head comes back to level.
  q[2] = rot(.27*lean+.015+.008*breath,-.03*shift,.014*shift);
  q[3] = rot(.11*lean+.025,0,-.009*shift);
  q[4] = rot(-.47*lean+.1);
  q[5] = rot(-.24*lean-.1);
  const chest = poseFK(q,hips).G[IDX.spine3];
  for(const [side,s] of [['L',1],['R',-1]]) {
    const clav = IDX['clav'+side];
    const shoulder = rot(0,-.033*s,s*(-.065+.014*breath)-.023*shift);
    q[clav] = shoulder;
    // Specify upper-arm pitch in world space so the arm hangs as the chest moves.
    // Stagger the two arm swings in flight. Bring the forearms inward as
    // the elbows fold, then let the hands fall behind the hips on landing.
    const swing = Math.min(1, tuck * 6 + pitch * .9);
    const upper = rot(arm + s*(.023 + .30*swing) + .016*breath, -s*(.08 + .16*swing), s*open);
    q[clav+1] = local(chest.clone().multiply(shoulder),upper);
    q[clav+2] = rot(-elbow - s*(.024 + .09*swing),0,-s*.038);
    q[clav+3] = rot(.038,-s*.1,-s*.024);
    placeLeg(q,hips,side,s,pitch,tuck*(1+.09*s),trail*(1+.3*s));
  }
  return {q,hips};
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
  [0,   0,    .042, .094,.22,.082,0,0,0],
  [6,   .085, .20,  .46,.26,.10,0,0,0],
  [11,  .165, .37,  .62,.32,.13,0,0,0],
  [14,  .095, .27,  .20,.42,.15,.06,0,0],
  [17, -.016, .09, -.16,.62,.22,.40,0,0],
  [22, -.014, .07, -.30,.78,.33,.46,.060,.040],
  [30,  .012, .19, -.22,.84,.42,.26,.185,-.010],
  [37,  .010, .22, -.08,.76,.40,.15,.150,-.030],
  [44, -.002, .16,  .04,.60,.33,.10,.028,-.012],
  [47,  .004, .16,  .06,.54,.29,.08,0,0],
  [52,  .125, .29,  .04,.48,.23,.02,0,0],
  [56,  .165, .36,  .05,.40,.19,0,0,0],
  [63,  .085, .21,  .12,.30,.12,0,0,0],
  [71,  .012, .065, .105,.23,.085,0,0,0],
  [76,  0,    .042, .094,.22,.082,0,0,0],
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
    const {G,Pos}=poseFK(frames[i].q,frames[i].hips);
    tuck.push(i>take&&i<land ? Math.max(0,Math.min(soleHeight(G,Pos,0),soleHeight(G,Pos,1))) : 0);
  }
  return {kind:'jump',take,land,n,dur:(n-1)/60,frames,contacts,tuck,rootZ:Array(n).fill(0),speed:Array(n).fill(0)};
}
