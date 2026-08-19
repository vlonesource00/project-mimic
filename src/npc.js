// npc.js — the people.
//
// Everyone aboard is drawn from the same nine InstancedMeshes: head, hair,
// torso, pelvis, upper arm, lower arm, thigh, shin, foot.  Nine draw calls for
// the whole station, whatever the population.  Per-instance colour gives each
// body its own skin, hair, jacket and trousers; per-instance matrices are
// composed by hand each frame from a fourteen-joint skeleton.  No skinning, no
// glTF, no loader — same rule as the rest of the build.
//
// Behaviour is a three-state machine (travel → perform → repick) hung off the
// waypoint graph civic.js authored.  What an NPC picks is decided by its role
// (crew keep watches, shopkeepers keep hours, residents keep to themselves),
// its likes (a tag bias over the ~220 registered spots), and the shipboard
// clock — so the deck genuinely empties out at 23:00 and fills again at 07:30.
//
import * as THREE from 'three';
import { A } from './assets.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildAllPairs } from './civic.js';
import { makeContactResult } from './collider.js';

/* ------------------------------------------------------------------ */
/* deterministic RNG, local to this module                             */
/* ------------------------------------------------------------------ */
let _s = 20260817;
const rand = () => (_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296;
const rnd = (a, b) => a + rand() * (b - a);
const rndInt = (a, b) => Math.floor(rnd(a, b + 1));
const pick = arr => arr[Math.floor(rand() * arr.length)];

/* ------------------------------------------------------------------ */
/* 1 — nav repair                                                      */
/* ------------------------------------------------------------------ */
//
// The waypoint graph was drawn on a floor plan.  The floor plan does not know
// about the crate someone left in the middle of the south corridor.  Once the
// collider is baked we can actually ask, so we do: walk every edge with a
// body-sized sphere, and where one scrapes, splice in a waypoint far enough to
// one side that both halves are clear.  Straight edges are left alone, which is
// nearly all of the civic quarter; it is the older parts of the ship, packed
// with props, that need the help.
//

const _pv = new THREE.Vector3();

const BODY_R = 0.30;        // shoulder radius of a walking person
const KNEE = 0.55, CHEST = 1.10;
const BLOCK = 0.18;         // push, in metres, that counts as "in the way"

function pushAt(col, res, x, y, z) {
  _pv.set(x, y, z);
  col.resolveSphere(_pv, BODY_R, res);
  return Math.hypot(_pv.x - x, _pv.z - z);
}

/**
 * How badly a body is obstructed at one point on the deck.
 *
 * Sampled at knee and at chest, and the *smaller* of the two is the answer:
 * a doorway threshold or the kerb round the hub planter pushes the ankles and
 * nothing else, and a person simply steps over it.  Only something that is
 * there at both heights is a thing you walk into.  Getting this wrong is what
 * made the first pass reject seventeen perfectly good corridors.
 */
function obstruction(col, res, x, y, z) {
  const knee = pushAt(col, res, x, y + KNEE, z);
  if (knee <= BLOCK) return knee;
  return Math.min(knee, pushAt(col, res, x, y + CHEST, z));
}

function edgeWorst(col, res, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dz = bz - az;
  const steps = Math.max(2, Math.ceil(Math.hypot(dx, dz) / 0.5));
  let worst = 0, worstT = 0.5;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const p = obstruction(col, res, ax + dx * t, ay + (by - ay) * t, az + dz * t);
    if (p > worst) { worst = p; worstT = t; }
  }
  return { push: worst, t: worstT };
}

/** Is this somewhere a body could actually stand?  Returns the deck height. */
function standable(col, res, x, y, z) {
  _pv.set(x, y + 0.28, z);
  col.resolveSphere(_pv, BODY_R, res);
  if (!res.grounded) return null;
  const gy = res.groundY;
  if (Math.abs(gy - y) > 1.4) return null;
  if (obstruction(col, res, x, gy, z) > BLOCK) return null;
  return gy;
}

export function polishNav(world) {
  const NAV = world.civic && world.civic.nav;
  if (!NAV) return null;
  const col = world.collider;
  const res = makeContactResult();

  // doors are dynamic AABBs that sit closed until something walks up to them.
  // Every doorway on the station would read as a wall.  Ignore them.
  const dyn = col.dynamic;
  col.dynamic = [];

  // collect the undirected edge set once, before we start mutating links
  const edges = [];
  for (const n of NAV.nodes) {
    for (const lid of n.links) {
      if (n.id < lid) edges.push([n.id, lid]);
    }
  }

  const OFFSETS = [0.9, -0.9, 1.5, -1.5, 2.2, -2.2, 3.0, -3.0, 4.0, -4.0];
  const stuck = [];
  let added = 0;

  for (const [ia, ib] of edges) {
    const a = NAV.by[ia], b = NAV.by[ib];
    if (!a || !b) continue;
    const w = edgeWorst(col, res, a.pos.x, a.pos.y, a.pos.z, b.pos.x, b.pos.y, b.pos.z);
    if (w.push <= BLOCK) continue;

    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
    const len = Math.hypot(dx, dz) || 1;
    const px = -dz / len, pz = dx / len;              // unit perpendicular, XZ

    // Step around it: take the point where the edge is worst (and, failing
    // that, a few points either side of it) and look sideways for somewhere a
    // person could stand with a clear run to both ends.
    let placed = false;
    const ts = [w.t, 0.5, w.t * 0.6, Math.min(0.92, w.t + 0.25)];
    for (const t of ts) {
      const mx = a.pos.x + dx * t, mz = a.pos.z + dz * t;
      const my = a.pos.y + (b.pos.y - a.pos.y) * t;
      for (const off of OFFSETS) {
        const cx = mx + px * off, cz = mz + pz * off;
        const gy = standable(col, res, cx, my, cz);
        if (gy === null) continue;
        if (edgeWorst(col, res, a.pos.x, a.pos.y, a.pos.z, cx, gy, cz).push > BLOCK) continue;
        if (edgeWorst(col, res, cx, gy, cz, b.pos.x, b.pos.y, b.pos.z).push > BLOCK) continue;

        const id = 'auto_' + added++;
        const nn = { id, pos: new THREE.Vector3(cx, gy, cz), links: [] };
        NAV.nodes.push(nn); NAV.by[id] = nn;
        a.links.splice(a.links.indexOf(ib), 1);
        b.links.splice(b.links.indexOf(ia), 1);
        a.links.push(id); b.links.push(id);
        nn.links.push(ia, ib);
        placed = true;
        break;
      }
      if (placed) break;
    }
    // Left linked deliberately: a route that clips the corner of a console
    // still beats no route at all, and the walker only brushes it in passing.
    if (!placed) stuck.push(`${ia}|${ib} ${w.push.toFixed(2)}m`);
  }

  col.dynamic = dyn;
  buildAllPairs(NAV);
  NAV.repaired = added;
  NAV.stuck = stuck;
  if (stuck.length) console.info('nav: %d edges rerouted, still tight:', added, stuck.join(', '));
  return NAV;
}

/* ------------------------------------------------------------------ */
/* 2 — the body                                                        */
/* ------------------------------------------------------------------ */

const HIP_Y = 0.86;         // hip pivot above the deck
const TORSO_Y = 1.04;       // waist pivot
const NECK_Y = 1.54;
const SHOULDER = 0.40;      // above the waist pivot
const SHOULDER_X = 0.235;
const HIP_X = 0.115;
const THIGH = 0.44, SHIN = 0.42, UARM = 0.28, LARM = 0.26;

function box(w, h, d, ox, oy, oz) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(ox, oy, oz);
  return g;
}

const SKIN = ['#f2cfae', '#e2ae86', '#cb9068', '#a56e49', '#7e5236', '#5f3c28', '#f7dfc6', '#8e6040'];
const HAIR = ['#191310', '#2e2119', '#48331f', '#6b5136', '#8a7a63', '#b0a396', '#37302b', '#121212'];
const COAT = ['#7d5a44', '#8a6f4e', '#5d6b6e', '#6b4a4a', '#3f4f5a', '#8c7a5c', '#4e5a45',
  '#a2634a', '#5a5560', '#6e7b84', '#3d5a52', '#93706a', '#4b6070', '#7c6a8a'];
const CREW_COAT = ['#3d4d5c', '#41525c', '#37424c', '#4a5560'];   // station duty jackets
const PANT = ['#3a3f45', '#4a4038', '#2f3a42', '#55483c', '#3d443a', '#41414a'];
const BOOT = ['#22201e', '#2c2622', '#1c1f22'];

// Station Security kit.  Armour rides on top of the same skeleton — the plates
// are separate instanced meshes parented to the joints the flesh already uses,
// so a guard costs six extra draw calls for the whole force, not six per guard.
// Sixteen bodies of Station Security: sparse enough that a deck can feel empty,
// close enough that shouting brings someone.
const GUARD_N = 16;

const ARMOUR = ['#38424e', '#333c47', '#3d4753', '#2e3742'];
const ARM_TRIM = ['#c9d6e2', '#b6c4d2', '#d3ac6a'];
const VISOR = ['#7fe3ff', '#8ef0d8', '#ffb45e'];

/** A blocky service carbine, muzzle down +Z, origin at the grip. */
function rifleGeo() {
  return mergeGeometries([
    box(0.085, 0.115, 0.42, 0, 0, 0.05),     // receiver
    box(0.055, 0.055, 0.34, 0, 0.012, 0.40), // barrel shroud
    box(0.072, 0.10, 0.22, 0, -0.012, -0.22),// stock
    box(0.058, 0.13, 0.072, 0, -0.10, -0.04),// pistol grip
    box(0.05, 0.10, 0.062, 0, -0.085, 0.22), // fore grip
    box(0.05, 0.062, 0.15, 0, 0.092, 0.09),  // optic
    box(0.092, 0.13, 0.10, 0, -0.098, 0.10), // charge cell
  ], false);
}

function buildBody(count, guards) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.03 });
  // armour reads as armour because it is the only thing on a person that shines
  const kit = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.38, metalness: 0.55 });
  // visor + muzzle emitter: unlit, untonemapped, so the bloom pass catches them
  const glow = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  // Chitin.  Wetter and harder than a person: the parts of the mimic that
  // were never pretending to be clothing.
  const chitin = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.29, metalness: 0.16 });

  const mk = (geo, n, m0) => {
    const m = new THREE.InstancedMesh(geo, m0 || mat, Math.max(1, n));
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3);
    m.frustumCulled = false;      // instances are spread over 200 m; the
    m.castShadow = false;         // geometry bound would cull the lot
    m.userData.npcPart = true;
    return m;
  };
  return {
    mat, kit, glow, chitin,
    head: mk(box(0.225, 0.24, 0.235, 0, 0.12, 0.005), count),
    hair: mk(box(0.245, 0.10, 0.25, 0, 0.235, 0.004), count),
    torso: mk(box(0.44, 0.48, 0.265, 0, 0.24, 0), count),
    pelvis: mk(box(0.365, 0.22, 0.26, 0, 0.10, 0), count),
    upperArm: mk(box(0.125, UARM, 0.135, 0, -UARM / 2, 0), count * 2),
    lowerArm: mk(box(0.11, LARM, 0.12, 0, -LARM / 2, 0), count * 2),
    thigh: mk(box(0.155, THIGH, 0.175, 0, -THIGH / 2, 0), count * 2),
    shin: mk(box(0.135, SHIN, 0.15, 0, -SHIN / 2, 0), count * 2),
    foot: mk(box(0.145, 0.085, 0.265, 0, -0.042, 0.055), count * 2),
    // whatever is in the hand: a unit cube, scaled per person by the matrix
    carry: mk(box(1, 1, 1, 0, 0, 0), count),

    // ---- security kit, indexed by guard number, not by NPC number
    helm: mk(box(0.272, 0.262, 0.288, 0, 0.128, 0.004), guards, kit),
    visor: mk(box(0.212, 0.072, 0.05, 0, 0.115, 0.138), guards, glow),
    plate: mk(box(0.478, 0.40, 0.305, 0, 0.255, 0), guards, kit),
    pauldron: mk(box(0.185, 0.155, 0.205, 0, -0.052, 0), guards * 2, kit),
    greave: mk(box(0.175, 0.24, 0.19, 0, -0.30, 0), guards * 2, kit),
    gun: mk(rifleGeo(), guards, kit),
    gunGlow: mk(box(0.05, 0.05, 0.06, 0, 0.012, 0.585), guards, glow),

    // ---- what is actually in there.  One body worth, never more: these
    // are drawn for the mimic alone and scaled to nothing the rest of the
    // time, so the whole true shape costs five draw calls that are usually
    // empty.  Each box is anchored at its root and grows away from it, which
    // is what lets a single scale on one axis push it out of the body.
    mandible: mk(box(0.036, 0.19, 0.048, 0, -0.095, 0), 4, chitin),
    spine:    mk(box(0.026, 0.15, 0.055, 0, 0.075, 0), 8, chitin),
    claw:     mk(box(0.021, 0.17, 0.026, 0, -0.085, 0), 6, chitin),
    tail:     mk(box(0.078, 0.078, 0.21, 0, 0, -0.105), 4, chitin),
    eye:      mk(box(0.052, 0.019, 0.018, 0, 0, 0.012), 2, glow),
  };
}

// every instanced part, and the subset that is only drawn for security
const PARTS = ['head', 'hair', 'torso', 'pelvis', 'upperArm', 'lowerArm',
  'thigh', 'shin', 'foot', 'carry',
  'helm', 'visor', 'plate', 'pauldron', 'greave', 'gun', 'gunGlow'];
const KIT_PARTS = ['helm', 'visor', 'plate', 'pauldron', 'greave', 'gun', 'gunGlow'];
// and the subset that only exists while the shape is coming off
const ALIEN_PARTS = ['mandible', 'spine', 'claw', 'tail', 'eye'];

/* ---- matrix scratch ------------------------------------------------ */
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _m = new THREE.Matrix4();
const _root = new THREE.Matrix4();
const _pelvis = new THREE.Matrix4();
const _torso = new THREE.Matrix4();
const _head = new THREE.Matrix4();
const _limbA = new THREE.Matrix4();
const _limbB = new THREE.Matrix4();
const _limbC = new THREE.Matrix4();
const _sc = new THREE.Matrix4();
const _sc2 = new THREE.Matrix4();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);

function joint(out, parent, ox, oy, oz, rx, ry, rz) {
  _e.set(rx, ry, rz);
  _m.makeRotationFromEuler(_e);
  _m.elements[12] = ox; _m.elements[13] = oy; _m.elements[14] = oz;
  out.multiplyMatrices(parent, _m);
}

/**
 * Scale a joint matrix in its own basis, without touching where it sits.
 * The three basis columns are the local X, Y and Z axes; multiplying one
 * stretches the box along it and leaves the translation in column 3 alone.
 * This is the same move the mimic blade already makes on a forearm, pulled
 * out so the rest of the true shape can use it.
 */
function mscale(o, sx, sy, sz) {
  const e = o.elements;
  e[0] *= sx; e[1] *= sx; e[2] *= sx;
  e[4] *= sy; e[5] *= sy; e[6] *= sy;
  e[8] *= sz; e[9] *= sz; e[10] *= sz;
}

/**
 * Laid over whatever pose the body was already holding, by however much of
 * the borrowed shape has let go.  Nothing here is a new animation - it is
 * the human pose bent until it stops reading as human: the spine folds
 * forward, the face comes up out of the fold, the knees fold the wrong
 * amount and the arms hang too wide and too low.  A slow writhe underneath
 * keeps it from ever settling, because it is not resting, it is holding.
 */
function poseAlien(n, t) {
  const m = n.morph;
  const w = Math.sin(t * 1.55 + n.seed * 9);
  const br = Math.sin(t * 3.3 + n.seed * 4);     // a fast shallow breath, twice a person
  // It is taller at the hip than a person and lower at the head.  The lift is
  // not a stylistic choice: the legs fold up hard below and the ankle rides
  // high, so without it the toes end up under the deck plate.
  P.lift += (0.35 + br * 0.008) * m;
  P.torsoPitch += 0.62 * m + w * 0.040 * m;      // folded most of the way over
  P.torsoRoll += w * 0.085 * m;
  P.torsoYaw += Math.sin(t * 0.87 + n.seed * 3) * 0.115 * m;
  // the skull hangs off the end of the neck rather than sitting on it, and
  // only comes far enough up to point the snout down the corridor
  P.headPitch += (0.30 - br * 0.05) * m;
  P.headYaw += Math.sin(t * 0.5 + n.seed) * 0.44 * m;
  for (let s = 0; s < 2; s++) {
    const sgn = s === 0 ? -1 : 1;
    // the two sides do not agree.  One arm hangs lower, one elbow is further
    // out, and nothing about the arrangement is meant for a room.
    const off = s === (n.handed || 0) ? 1.18 : 0.84;
    P.arm[s].p -= (0.30 * off + br * 0.035) * m;
    P.arm[s].r += sgn * (0.54 * off + 0.10 * Math.sin(t * 1.3 + s * 2)) * m;
    P.arm[s].e -= 0.52 * off * m;
    // digitigrade: hip drawn back, knee folded hard the other way, the whole
    // weight carried on a long toe with the ankle up behind it like a bird
    P.leg[s].p -= 0.72 * m;
    P.leg[s].k += 1.30 * m;
    P.leg[s].a += 0.42 * m;
  }
}

/* ------------------------------------------------------------------ */
/* 3 — poses                                                           */
/* ------------------------------------------------------------------ */
//
// One scratch pose, refilled per NPC per frame.  Angles are radians; the body
// faces local +Z, so a limb swings forward with a negative X rotation.
//
const P = {
  lift: 0, pitch: 0, bob: 0,
  torsoPitch: 0, torsoYaw: 0, torsoRoll: 0,
  headYaw: 0, headPitch: 0,
  arm: [{ p: 0, r: 0, e: 0 }, { p: 0, r: 0, e: 0 }],   // 0 = left (-X), 1 = right
  leg: [{ p: 0, k: 0, a: 0 }, { p: 0, k: 0, a: 0 }],
  // the carbine is hung off the waist rather than the hand: a rifle held by a
  // procedurally-swinging forearm jitters, and a rifle that jitters looks wrong
  // in a way a rifle a centimetre out of the grip never does.
  gun: { x: 0.10, y: 0.30, z: 0.20, p: 0, w: 0, r: 0 },
};

function clearPose() {
  P.lift = 0; P.pitch = 0; P.bob = 0;
  P.torsoPitch = 0; P.torsoYaw = 0; P.torsoRoll = 0;
  P.headYaw = 0; P.headPitch = 0;
  for (let s = 0; s < 2; s++) {
    P.arm[s].p = 0; P.arm[s].r = 0; P.arm[s].e = 0;
    P.leg[s].p = 0; P.leg[s].k = 0; P.leg[s].a = 0;
  }
  P.gun.x = 0.10; P.gun.y = 0.30; P.gun.z = 0.20;
  P.gun.p = 0; P.gun.w = 0; P.gun.r = 0;
}

function poseWalk(n, t) {
  const ph = n.stride;
  const sw = 0.58 * n.gait;
  P.leg[0].p = -Math.sin(ph) * sw;
  P.leg[1].p = Math.sin(ph) * sw;
  P.leg[0].k = 0.08 + Math.max(0, Math.sin(ph + 0.9)) * 1.05;
  P.leg[1].k = 0.08 + Math.max(0, Math.sin(ph + 0.9 + Math.PI)) * 1.05;
  P.leg[0].a = -P.leg[0].k * 0.35;
  P.leg[1].a = -P.leg[1].k * 0.35;
  P.arm[0].p = Math.sin(ph) * sw * 0.8;
  P.arm[1].p = -Math.sin(ph) * sw * 0.8;
  P.arm[0].e = 0.24 + Math.max(0, Math.sin(ph)) * 0.3;
  P.arm[1].e = 0.24 + Math.max(0, -Math.sin(ph)) * 0.3;
  P.arm[0].r = 0.09; P.arm[1].r = -0.09;
  P.bob = Math.abs(Math.sin(ph)) * 0.032 - 0.016;
  P.torsoYaw = -Math.sin(ph) * 0.09;
  P.torsoPitch = 0.05;
  P.headYaw = Math.sin(t * 0.5 + n.seed) * 0.18;
}

function poseStand(n, t) {
  const s = t * 0.8 + n.seed;
  P.torsoRoll = Math.sin(s) * 0.022;
  P.bob = Math.sin(s * 1.4) * 0.008;
  P.arm[0].r = 0.10; P.arm[1].r = -0.10;
  P.arm[0].e = 0.14; P.arm[1].e = 0.14;
  P.arm[0].p = Math.sin(s * 0.9) * 0.03;
  P.arm[1].p = Math.sin(s * 0.9 + 1.4) * 0.03;
  P.leg[0].p = 0.02; P.leg[1].p = -0.02;
  P.headYaw = Math.sin(t * 0.34 + n.seed * 2) * n.lookAbout;
  P.headPitch = Math.sin(t * 0.21 + n.seed) * 0.05;
}

/**
 * A burst of hand-waving, on a per-NPC rhythm. Used for work and for talk.
 * `phase` can be forced so two people in a conversation take turns instead of
 * gesticulating at each other simultaneously.
 */
function overlayGesture(n, t, amt, phase) {
  const cyc = (t * 0.45 + (phase === undefined ? n.seed : phase)) % 1;
  if (cyc > 0.55) return;
  const k = Math.sin((cyc / 0.55) * Math.PI);
  const f = t * 3.1 + n.seed * 5;
  const side = n.handed;
  P.arm[side].p = -(0.5 + Math.sin(f) * 0.34) * k * amt;
  P.arm[side].e = (0.85 + Math.sin(f + 1.1) * 0.45) * k * amt + 0.14;
  P.arm[side].r *= 1 - k * 0.5;
  P.arm[side].r += (side ? -1 : 1) * 0.22 * k * amt;
  P.torsoYaw += (side ? -1 : 1) * 0.09 * k * amt;
  P.headPitch += 0.05 * k * amt;
}

function poseSit(n, t) {
  P.lift = -0.40;
  P.leg[0].p = -1.50; P.leg[1].p = -1.52;
  P.leg[0].k = 1.48; P.leg[1].k = 1.46;
  P.leg[0].a = 0.10; P.leg[1].a = 0.10;
  P.arm[0].p = -0.34; P.arm[1].p = -0.34;
  P.arm[0].e = 0.62; P.arm[1].e = 0.62;
  P.arm[0].r = 0.16; P.arm[1].r = -0.16;
  P.torsoPitch = 0.07 + Math.sin(t * 0.6 + n.seed) * 0.02;
  P.headYaw = Math.sin(t * 0.3 + n.seed * 3) * n.lookAbout;
}

/** Sitting, with a cup or a fork making the trip up every few seconds. */
function overlayHandToMouth(n, t) {
  const cyc = (t * 0.32 + n.seed) % 1;
  if (cyc > 0.4) return;
  const k = Math.sin((cyc / 0.4) * Math.PI);
  const side = n.handed;
  P.arm[side].p = -0.34 - 0.66 * k;
  P.arm[side].e = 0.62 + 1.5 * k;
  P.headPitch = -0.12 * k;
}

/** Something in the hand keeps that arm still and bent, not swinging free. */
function overlayCarry(n) {
  if (!n.carry) return;
  const a = P.arm[n.carrySide];
  a.p = a.p * 0.2 - 0.14;
  a.e = 0.98;
  a.r = (n.carrySide ? -0.06 : 0.06);
}

function poseLean(n, t) {
  P.torsoPitch = 0.24 + Math.sin(t * 0.5 + n.seed) * 0.015;
  P.arm[0].p = -0.86; P.arm[1].p = -0.86;
  P.arm[0].e = 0.30; P.arm[1].e = 0.30;
  P.arm[0].r = 0.20; P.arm[1].r = -0.20;
  P.leg[0].p = 0.14; P.leg[0].k = 0.20;
  P.leg[1].p = -0.05;
  P.bob = -0.03;
  P.headYaw = Math.sin(t * 0.22 + n.seed) * n.lookAbout;
  P.headPitch = 0.06;
}

function poseLie(n, t) {
  P.pitch = Math.PI / 2;
  P.lift = 0.62;
  P.arm[0].r = 0.30; P.arm[1].r = -0.30;
  P.arm[0].p = 0.10; P.arm[1].p = 0.10;
  P.arm[0].e = 0.22; P.arm[1].e = 0.22;
  P.leg[0].p = 0.04; P.leg[1].p = -0.04;
  P.leg[0].k = 0.10; P.leg[1].k = 0.12;
  P.torsoPitch = Math.sin(t * 0.25 + n.seed) * 0.012;   // breathing
}

/* ---- Station Security ---------------------------------------------- */
//
// A guard is read entirely through the weapon.  Slung low means the deck is
// calm; up at the shoulder means it is not, and a player who learns to read the
// carbine at forty metres has learned the whole alert system without a HUD.

/** Both hands on the carbine. `up` blends from low ready (0) to shouldered (1). */
function handsOnWeapon(up) {
  P.arm[0].p = -0.96 - 0.48 * up;  // support hand, on the fore grip
  P.arm[0].e = 0.74 - 0.14 * up;
  P.arm[0].r = 0.34 - 0.04 * up;
  P.arm[1].p = -0.70 - 0.60 * up;  // trigger hand
  P.arm[1].e = 1.18 + 0.26 * up;
  P.arm[1].r = -0.22 - 0.08 * up;
  P.gun.x = 0.09 - 0.07 * up;
  P.gun.y = 0.355 + 0.105 * up;
  P.gun.z = 0.28 + 0.05 * up;
  P.gun.p = 0.34 - 0.37 * up;      // muzzle down at ease, level when up
  P.gun.w = -0.10 + 0.10 * up;
}

/** Standing a post: weight shifting, weapon down, eyes working the room. */
function poseGuardIdle(n, t) {
  const s = t * 0.7 + n.seed;
  handsOnWeapon(0);
  P.torsoRoll = Math.sin(s * 0.8) * 0.03;
  P.bob = Math.sin(s * 1.2) * 0.009;
  P.leg[0].p = 0.05; P.leg[1].p = -0.05;
  P.leg[0].k = 0.05; P.leg[1].k = 0.05;
  P.torsoPitch = 0.03;
  // a slow, deliberate sweep rather than the civilian's idle glance
  const sweep = Math.sin(t * 0.28 + n.seed * 2);
  P.headYaw = sweep * 0.62;
  P.torsoYaw = sweep * 0.14;
  P.headPitch = Math.sin(t * 0.19 + n.seed) * 0.05;
}

/** A deliberate check: turn the body, look, then call it in. */
function poseGuardScan(n, t) {
  const cyc = (t * 0.22 + n.seed) % 1;
  handsOnWeapon(0.18);
  const turn = Math.sin(cyc * Math.PI * 2);
  P.torsoYaw = turn * 0.42;
  P.headYaw = turn * 0.5;
  P.torsoPitch = 0.04;
  P.leg[0].p = 0.05; P.leg[1].p = -0.05;
  P.bob = -0.006;
  if (cyc > 0.62 && cyc < 0.9) {                       // hand to the ear piece
    const k = Math.sin(((cyc - 0.62) / 0.28) * Math.PI);
    P.arm[1].p = -0.70 - 1.45 * k;
    P.arm[1].e = 1.18 + 1.05 * k;
    P.arm[1].r = -0.22 - 0.34 * k;
    P.gun.p = 0.34 + 0.55 * k;                          // carbine drops to the hip
    P.gun.x = 0.09 + 0.05 * k;
    P.headPitch = -0.08 * k;
  }
}

/** On the beat: the legs walk, the hands never leave the weapon. */
function poseGuardWalk(n, t) {
  const ph = n.stride;
  const sw = 0.52 * n.gait;
  P.leg[0].p = -Math.sin(ph) * sw;
  P.leg[1].p = Math.sin(ph) * sw;
  P.leg[0].k = 0.08 + Math.max(0, Math.sin(ph + 0.9)) * 1.0;
  P.leg[1].k = 0.08 + Math.max(0, Math.sin(ph + 0.9 + Math.PI)) * 1.0;
  P.leg[0].a = -P.leg[0].k * 0.35;
  P.leg[1].a = -P.leg[1].k * 0.35;
  handsOnWeapon(n.alerted ? 0.85 : 0.12);
  P.bob = Math.abs(Math.sin(ph)) * 0.028 - 0.014;
  P.torsoYaw = -Math.sin(ph) * 0.05;
  P.torsoPitch = 0.06;
  P.gun.p += Math.sin(ph * 2) * 0.05;
  P.headYaw = Math.sin(t * 0.42 + n.seed) * (n.alerted ? 0.16 : 0.34);
}

/** Weapon up and tracking. `n.aimYaw` is a world yaw; the body twists to it. */
function poseGuardAim(n, t) {
  handsOnWeapon(1);
  let d = (n.aimYaw ?? n.yaw) - n.yaw;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  d = Math.max(-0.7, Math.min(0.7, d));
  P.torsoYaw = d * 0.55;
  P.headYaw = d * 0.45;
  P.headPitch = (n.aimPitch || 0) * 0.6;
  P.gun.p += -(n.aimPitch || 0);
  P.torsoPitch = 0.10 + Math.sin(t * 8 + n.seed) * 0.006;   // held-breath tremor
  P.leg[0].p = -0.16; P.leg[0].k = 0.24;
  P.leg[1].p = 0.14; P.leg[1].k = 0.12;
  P.bob = -0.04;
}

/* ------------------------------------------------------------------ */
/* take-downs, both halves                                             */
/* ------------------------------------------------------------------ */
//
// A kill used to be a camera move around a body that thrashed by itself.
// The thing doing the killing was not in the scene at all: no hands, no
// weight, nobody to blame.  These are paired tracks instead — one shared
// normalised u drives the mimic and the victim together, so a forearm closes
// on a throat that is where the forearm expects it to be, and the two of
// them go down as one shape.
//
// Both bodies face local +Z and a limb swings forward on negative X, same as
// everywhere else in this file.  alien.js owns the two roots and the camera;
// everything from the hips up is here.
//

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
/** Progress through the window [a,b] of a 0..1 track, clamped at both ends. */
const seg = (u, a, b) => clamp01((u - a) / (b - a));
/** Smoothstep — anything a body does under its own power eases in and out. */
const ease = x => x * x * (3 - 2 * x);

/** Slung, not held: a mimic does not do this with a carbine in its hands. */
function stowGun() {
  P.gun.x = 0.02; P.gun.y = 0.26; P.gun.z = -0.17;
  P.gun.p = 0.18; P.gun.w = 0; P.gun.r = 1.35;
}

/*  ---- the mimic's half -------------------------------------------- */

/**
 * Sleeper hold.  Step in, forearm across the windpipe, other hand braced
 * behind the skull so there is nowhere for the head to go, then take the
 * weight and ride it down to one knee.  Slow, quiet, and it leaves you
 * kneeling next to something you now have to carry.
 */
function killSilent(n, u, t) {
  const reach = ease(seg(u, 0.00, 0.20));
  const clamp = ease(seg(u, 0.16, 0.38));
  const wring = ease(seg(u, 0.38, 0.78));
  const down = ease(seg(u, 0.52, 0.90));
  const off = ease(seg(u, 0.92, 1.00));
  const grip = 1 - off;

  P.arm[0].p = (-0.30 - 1.28 * reach) * grip;             // across the throat
  P.arm[0].r = (0.34 + 0.66 * clamp) * grip;
  P.arm[0].e = (0.42 + 1.88 * clamp + 0.20 * wring) * grip;
  P.arm[1].p = (-0.26 - 1.08 * reach) * grip;             // behind the head
  P.arm[1].r = (-0.30 - 0.46 * clamp) * grip;
  P.arm[1].e = (0.34 + 1.58 * clamp) * grip;

  // the strain reads in the forearms and the set of the shoulders, and it
  // stops the instant they do
  const strain = Math.sin(t * 21 + n.seed * 5) * 0.022 * clamp * (1 - wring * 0.6);
  P.arm[0].e += strain; P.arm[1].e -= strain;

  P.torsoPitch = 0.12 * clamp + 0.24 * wring - 0.30 * down;
  P.torsoRoll = 0.09 * wring;
  P.torsoYaw = -0.07 * wring;
  P.headPitch = -0.08 - 0.24 * wring + 0.20 * down;
  P.headYaw = 0.10 * wring;

  P.lift = 0.03 * clamp - 0.50 * down;                    // onto one knee
  P.leg[0].p = -0.18 - 1.20 * down; P.leg[0].k = 0.22 + 1.70 * down; P.leg[0].a = 0.35 * down;
  P.leg[1].p = 0.16 + 0.60 * down; P.leg[1].k = 0.20 + 0.80 * down; P.leg[1].a = -0.30 * down;
  stowGun();
}

/**
 * Neck break.  Both hands find the jaw and the crown, one beat of stillness
 * while the shoulders load, then the whole turn comes out of the hips in
 * about a tenth of a second.  Fast, and the body drops where it stood.
 */
function killSnap(n, u, t) {
  const reach = ease(seg(u, 0.00, 0.24));
  const grip = ease(seg(u, 0.22, 0.44));
  const wind = ease(seg(u, 0.44, 0.55));
  const turn = ease(seg(u, 0.55, 0.62));
  const rel = ease(seg(u, 0.68, 0.94));
  const hold = 1 - rel;

  P.arm[0].p = (-0.26 - 1.36 * reach) * hold;
  P.arm[0].r = (0.58 * grip - 0.30 * turn) * hold;
  P.arm[0].e = (0.30 + 1.18 * grip) * hold;
  P.arm[1].p = (-0.26 - 1.30 * reach) * hold;
  P.arm[1].r = (-0.52 * grip + 0.34 * turn) * hold;
  P.arm[1].e = (0.30 + 1.12 * grip) * hold;

  P.torsoYaw = (-0.12 * wind + 0.50 * turn) * hold;
  P.torsoPitch = 0.08 * wind - 0.10 * turn;
  P.torsoRoll = -0.14 * turn * hold;
  P.headYaw = P.torsoYaw * 0.55;
  P.headPitch = -0.06 - 0.14 * grip + 0.20 * rel;

  P.lift = -0.06 * wind - 0.04 * rel;
  P.leg[0].p = -0.14 - 0.26 * grip; P.leg[0].k = 0.24 + 0.20 * grip;
  P.leg[1].p = 0.14 + 0.28 * grip; P.leg[1].k = 0.22 + 0.18 * grip;
  stowGun();
}

/**
 * Mimic strike.  This is the one you use when they are already looking at
 * you, and it is the only one that shows what you actually are: the forearm
 * runs out into a blade on the wind-up, goes through them on the lunge, and
 * is a forearm again by the time you straighten.  Loud, in every sense.
 */
function killStrike(n, u, t) {
  const coil = ease(seg(u, 0.00, 0.18));
  const grow = ease(seg(u, 0.05, 0.26));
  const gone = ease(seg(u, 0.70, 0.90));
  const drive = ease(seg(u, 0.20, 0.31));
  const pull = ease(seg(u, 0.56, 0.76));
  const flick = ease(seg(u, 0.78, 0.96));
  const s = n.bladeSide === 0 ? 0 : 1;
  const o = s === 0 ? 1 : 0;
  const sgn = s === 0 ? -1 : 1;

  n.blade = 1 + 2.7 * grow * (1 - gone);

  P.arm[s].p = 0.78 * coil - 2.10 * drive + 1.20 * pull;
  P.arm[s].r = sgn * (0.58 * coil - 0.46 * drive);
  P.arm[s].e = 1.30 * coil - 1.26 * drive;
  P.arm[o].p = -0.34 - 1.10 * drive + 0.95 * pull;        // shoulder, held
  P.arm[o].r = -sgn * (0.26 + 0.32 * drive);
  P.arm[o].e = 0.36 + 0.78 * drive - 0.5 * pull;

  P.torsoPitch = -0.14 * coil - 0.32 * drive + 0.20 * pull;
  P.torsoYaw = sgn * (0.36 * coil - 0.34 * drive);
  P.torsoRoll = Math.sin(flick * Math.PI * 2) * 0.16;      // flick it clean
  P.headPitch = -0.22 * drive + 0.26 * flick;
  P.headYaw = sgn * 0.18 * coil;

  P.lift = -0.18 * coil + 0.06 * drive;
  P.leg[0].p = -0.34 * coil - 0.52 * drive + 0.4 * pull;
  P.leg[1].p = 0.30 * coil + 0.46 * drive - 0.36 * pull;
  P.leg[0].k = 0.46 * coil + 0.30 * drive;
  P.leg[1].k = 0.30 * coil + 0.56 * drive;
  stowGun();
}

/**
 * Over the rail.  Take them by the collar and the belt, lift, turn through
 * the hips and let go at the top of the arc.  Nothing to carry afterwards,
 * which is the whole point of standing near a drop.
 */
function killToss(n, u, t) {
  const reach = ease(seg(u, 0.00, 0.20));
  const grab = ease(seg(u, 0.18, 0.34));
  const haul = ease(seg(u, 0.34, 0.56));
  const heave = ease(seg(u, 0.56, 0.74));
  const after = ease(seg(u, 0.74, 1.00));
  const hold = 1 - heave;

  P.arm[0].p = (-0.32 - 1.18 * reach - 0.58 * haul) * hold - 1.90 * heave;
  P.arm[1].p = (-0.32 - 1.16 * reach - 0.56 * haul) * hold - 1.84 * heave;
  P.arm[0].r = 0.48 * grab * hold + 0.34 * heave;
  P.arm[1].r = -0.48 * grab * hold - 0.34 * heave;
  P.arm[0].e = (0.58 + 0.88 * grab) * hold + 0.14;
  P.arm[1].e = (0.58 + 0.86 * grab) * hold + 0.14;

  P.torsoPitch = 0.34 * haul - 0.60 * heave + 0.20 * after;
  P.torsoRoll = 0.18 * heave - 0.10 * after;
  P.torsoYaw = -0.22 * haul + 0.26 * heave;
  P.headPitch = -0.12 * haul + 0.34 * after;              // watching them go

  P.lift = -0.24 * haul + 0.12 * heave - 0.04 * after;
  P.leg[0].p = -0.34 * haul - 0.18 * heave; P.leg[0].k = 0.58 * haul;
  P.leg[1].p = 0.32 * haul + 0.40 * heave; P.leg[1].k = 0.36 * haul + 0.32 * heave;
  stowGun();
}

/** The mimic's half of whatever is happening.  n.killU runs 0..1. */
function poseKiller(n, t) {
  const u = n.killU || 0;
  n.blade = 0;
  switch (n.killKind) {
    case 'snap': killSnap(n, u, t); break;
    case 'strike': killStrike(n, u, t); break;
    case 'toss': killToss(n, u, t); break;
    default: killSilent(n, u, t); break;
  }
}

/*  ---- and theirs --------------------------------------------------- */

/** Generic: held from behind, clawing, heels off the deck, then nothing. */
function grabbedHold(n, u, t) {
  const k = 1 - Math.min(1, (n.killPhase || 0));
  const f = t * 13 + n.seed * 6;
  const down = ease(seg(u, 0.52, 0.90));
  P.torsoPitch = -0.30 - Math.sin(f * 0.5) * 0.06 * k + 0.30 * down;
  P.torsoRoll = Math.sin(f * 0.7) * 0.10 * k;
  P.torsoYaw = Math.sin(f * 0.31) * 0.14 * k;
  P.lift = 0.10 * k - 0.50 * down;                 // up on the toes, then down
  P.headPitch = -0.42 - Math.sin(f * 0.6) * 0.08 * k + 0.30 * down;
  P.headYaw = Math.sin(f * 0.44) * 0.30 * k;
  // one hand up at the throat trying to get under the arm, the other flung out
  P.arm[0].p = -1.05 + Math.sin(f) * 0.22 * k;
  P.arm[0].r = 0.60; P.arm[0].e = 1.35 + Math.sin(f * 1.3) * 0.3 * k;
  P.arm[1].p = -0.35 - Math.sin(f * 0.8) * 0.5 * k;
  P.arm[1].r = -0.95 - Math.sin(f * 0.5) * 0.35 * k;
  P.arm[1].e = 0.45;
  P.leg[0].p = 0.10 + Math.sin(f * 1.1) * 0.24 * k - 1.15 * down;
  P.leg[1].p = -0.08 - Math.sin(f * 1.1) * 0.24 * k + 0.55 * down;
  P.leg[0].k = 0.30 + Math.max(0, Math.sin(f)) * 0.5 * k + 1.55 * down;
  P.leg[1].k = 0.30 + Math.max(0, -Math.sin(f)) * 0.5 * k + 0.75 * down;
  handsOnWeapon(0);
  P.gun.x = 0.30; P.gun.y = 0.02; P.gun.p = 1.3;   // the carbine is on the deck
}

/** Two hands on the head: braced, then turned, then a sack of laundry. */
function grabbedSnap(n, u, t) {
  const held = ease(seg(u, 0.22, 0.44));
  const turn = ease(seg(u, 0.55, 0.62));
  const drop = ease(seg(u, 0.62, 1.00));
  const k = (1 - turn) * (1 - drop);
  const f = t * 14 + n.seed * 6;

  P.headYaw = 1.42 * turn;                          // the wrong way round
  P.headPitch = -0.14 * held + 0.36 * drop;
  P.torsoYaw = 0.32 * turn;
  P.torsoPitch = -0.12 * held - 0.50 * drop;
  P.torsoRoll = 0.22 * turn - 0.30 * drop;
  P.lift = 0.07 * held * (1 - turn) - 0.56 * drop;

  P.arm[0].p = (-0.88 + Math.sin(f) * 0.30) * k - 0.24 * drop;
  P.arm[1].p = (-0.82 - Math.sin(f * 0.8) * 0.30) * k - 0.22 * drop;
  P.arm[0].r = 0.55 * k + 0.42 * drop;
  P.arm[1].r = -0.55 * k - 0.42 * drop;
  P.arm[0].e = 1.12 * k; P.arm[1].e = 1.02 * k;
  P.leg[0].p = 0.16 * k + 0.44 * drop; P.leg[0].k = 0.28 + 0.95 * drop;
  P.leg[1].p = -0.12 * k + 0.38 * drop; P.leg[1].k = 0.28 + 0.85 * drop;
  handsOnWeapon(0);
  P.gun.x = 0.30; P.gun.y = 0.02; P.gun.p = 1.3;
}

/** Face to face: the arch when it goes in, the shudder, then the slide. */
function grabbedStrike(n, u, t) {
  const hit = ease(seg(u, 0.20, 0.31));
  const arch = ease(seg(u, 0.28, 0.48));
  const slump = ease(seg(u, 0.58, 0.94));
  const live = 1 - slump;
  const f = t * 16 + n.seed * 6;

  P.torsoPitch = 0.44 * arch * live - 0.38 * slump;
  P.torsoRoll = Math.sin(f * 0.9) * 0.11 * arch * live + 0.24 * slump;
  P.headPitch = 0.58 * arch * live - 0.52 * slump;
  P.headYaw = Math.sin(f * 0.5) * 0.18 * arch * live;
  P.lift = 0.13 * hit * live - 0.64 * slump;

  P.arm[0].p = -1.38 * hit * live - 0.30 * slump;
  P.arm[1].p = -1.32 * hit * live - 0.30 * slump;
  P.arm[0].r = (0.98 + Math.sin(f) * 0.12) * hit * live + 0.44 * slump;
  P.arm[1].r = (-0.98 - Math.sin(f * 1.1) * 0.12) * hit * live - 0.44 * slump;
  P.arm[0].e = 0.38 * live; P.arm[1].e = 0.32 * live;
  P.leg[0].p = -0.30 * hit * live + 0.52 * slump; P.leg[0].k = 0.20 + 1.05 * slump;
  P.leg[1].p = 0.26 * hit * live + 0.46 * slump; P.leg[1].k = 0.20 + 0.92 * slump;
  handsOnWeapon(0);
  P.gun.x = 0.30; P.gun.y = 0.02; P.gun.p = 1.3;
}

/** Lifted clear of the deck, kicking at nothing, then gone over the edge. */
function grabbedToss(n, u, t) {
  const grab = ease(seg(u, 0.18, 0.34));
  const haul = ease(seg(u, 0.34, 0.56));
  const heave = ease(seg(u, 0.56, 0.74));
  const f = t * 15 + n.seed * 6;
  const k = 1 - heave * 0.55;

  P.lift = 0.66 * haul + 0.40 * heave;
  P.pitch = 0.62 * heave;                           // head first, over and out
  P.torsoPitch = -0.36 * grab - 0.22 * haul;
  P.torsoRoll = Math.sin(f * 0.6) * 0.16 * k;
  P.headPitch = -0.30 - 0.14 * heave;
  P.headYaw = Math.sin(f * 0.4) * 0.34 * k;

  P.arm[0].p = (-1.58 - Math.sin(f) * 0.34) * k;
  P.arm[1].p = (-1.46 + Math.sin(f * 1.2) * 0.34) * k;
  P.arm[0].r = 0.88 * k; P.arm[1].r = -0.92 * k;
  P.arm[0].e = 0.56; P.arm[1].e = 0.48;
  P.leg[0].p = 0.56 + Math.sin(f * 1.3) * 0.42 * k;
  P.leg[1].p = 0.32 - Math.sin(f * 1.3) * 0.42 * k;
  P.leg[0].k = 0.62 + Math.max(0, Math.sin(f)) * 0.6 * k;
  P.leg[1].k = 0.52 + Math.max(0, -Math.sin(f)) * 0.6 * k;
  handsOnWeapon(0);
  P.gun.x = 0.30; P.gun.y = 0.02; P.gun.p = 1.3;
}

/** The victim's half.  Same u, opposite end of the same pair of hands. */
function poseGrabbed(n, t) {
  const u = n.killU || 0;
  switch (n.killKind) {
    case 'snap': grabbedSnap(n, u, t); break;
    case 'strike': grabbedStrike(n, u, t); break;
    case 'toss': grabbedToss(n, u, t); break;
    default: grabbedHold(n, u, t); break;
  }
}
/** Going over a rail: nothing under the heels and both arms out. */
function poseFalling(n, t) {
  const f = t * 9 + n.seed;
  P.torsoPitch = -0.55;
  P.torsoRoll = Math.sin(f * 0.5) * 0.35;
  P.lift = 0.08;
  P.arm[0].p = -1.75; P.arm[0].r = 0.95; P.arm[0].e = 0.30;
  P.arm[1].p = -1.62; P.arm[1].r = -1.05; P.arm[1].e = 0.42;
  P.leg[0].p = 0.55; P.leg[0].k = 0.85;
  P.leg[1].p = 0.30; P.leg[1].k = 0.40;
  P.headPitch = -0.55;
  handsOnWeapon(0);
}

/** Down and staying down. */
function poseDead(n, t) {
  P.pitch = Math.PI / 2;
  P.lift = 0.34;
  P.torsoRoll = n.deadRoll || 0.3;
  P.torsoYaw = 0.18;
  P.arm[0].p = 0.55; P.arm[1].p = -0.25;
  P.arm[0].r = 0.85; P.arm[1].r = -1.05;
  P.arm[0].e = 0.35; P.arm[1].e = 0.60;
  P.leg[0].p = 0.20; P.leg[1].p = -0.12;
  P.leg[0].k = 0.42; P.leg[1].k = 0.14;
  P.headYaw = 0.5;
  handsOnWeapon(0);
  P.gun.x = 0.34; P.gun.y = 0.05; P.gun.z = -0.05;   // dropped clear of the body
  P.gun.p = 1.57; P.gun.w = 0.6;
}

/* ------------------------------------------------------------------ */
/* 4 — activity model                                                  */
/* ------------------------------------------------------------------ */

// Which spot kinds satisfy which activity, and how the body reads while there.
const KIND_ANIM = {
  work: 'work', station_work: 'work',
  shop: 'browse',
  sit: 'sit', home_sit: 'sit',
  eat: 'meal', home_eat: 'meal', drink: 'meal',
  lean: 'lean',
  view: 'gaze',
  sleep: 'lie',
  social: 'talk', home_stand: 'talk', idle: 'talk',
  guard_post: 'guard', patrol: 'guard',
  investigate: 'scan', confront: 'scan',
};

// What somebody actually does while they are somewhere, beat by beat.
//
// A stallholder does not stand at her counter waving her hands for a solid
// minute.  She serves someone, turns to the shelf behind her, reads the slate,
// straightens up, serves again.  Each entry is [animation, min secs, max secs]
// and the list is walked in order and then round again, so the rhythm of a
// place is legible from across the Concourse without anybody scripting it.
const BEATS = {
  work: [['work', 7, 15], ['browse', 4, 9], ['talk', 5, 12], ['work', 9, 18], ['lean', 4, 9]],
  station_work: [['work', 9, 19], ['gaze', 4, 9], ['work', 7, 14], ['lean', 5, 11]],
  shop: [['browse', 6, 13], ['talk', 4, 9], ['browse', 7, 15], ['gaze', 3, 7]],
  eat: [['meal', 9, 17], ['talk', 5, 12], ['sit', 4, 9], ['meal', 7, 15]],
  home_eat: [['meal', 10, 20], ['sit', 5, 11], ['meal', 8, 16]],
  drink: [['meal', 7, 14], ['talk', 8, 17], ['sit', 4, 10], ['talk', 6, 13]],
  sit: [['sit', 10, 22], ['talk', 5, 12], ['gaze', 6, 13]],
  home_sit: [['sit', 12, 26], ['gaze', 6, 14], ['talk', 4, 9]],
  social: [['talk', 6, 13], ['gaze', 3, 7], ['talk', 8, 16], ['lean', 4, 10]],
  home_stand: [['talk', 6, 14], ['browse', 4, 9], ['gaze', 4, 9]],
  idle: [['talk', 5, 11], ['gaze', 5, 12], ['lean', 4, 10]],
  lean: [['lean', 9, 19], ['gaze', 5, 11], ['talk', 4, 10]],
  view: [['gaze', 12, 26], ['lean', 6, 13], ['talk', 4, 9]],
  // A guard standing a post mostly stands it.  The scan beat is the one that
  // reads at distance: the body turns, the hand goes to the ear piece, and a
  // player watching from cover learns when it is safe to move.
  guard_post: [['guard', 16, 30], ['scan', 7, 13], ['guard', 12, 24], ['talk', 5, 10], ['scan', 6, 12]],
  patrol: [['guard', 3, 6], ['scan', 4, 8]],
};

// Something in the hand: [half-width, half-height, half-depth, colour].
// Nobody crosses a market carrying nothing.
const CARRY = {
  crate: [0.15, 0.11, 0.12, '#6d5334'],
  case: [0.17, 0.05, 0.11, '#2b2f36'],
  slate: [0.11, 0.012, 0.08, '#1d242b'],
  cup: [0.045, 0.055, 0.045, '#d8d2c4'],
  tray: [0.16, 0.015, 0.11, '#8d8579'],
  crop: [0.10, 0.13, 0.10, '#4c6b34'],
};
const CARRY_KEYS = Object.keys(CARRY);

const ACT_KINDS = {
  shop: ['shop', 'lean', 'idle'],
  eat: ['eat', 'home_eat', 'drink'],
  drink: ['drink', 'eat', 'sit', 'lean'],
  social: ['social', 'sit', 'home_sit', 'lean', 'eat'],
  leisure: ['sit', 'lean', 'view', 'shop', 'idle', 'social'],
};

const LIKE_TAGS = ['terrace', 'bells', 'vetla', 'canteen', 'plaza', 'rail', 'mezz',
  'kiosk', 'hab', 'lounge', 'hub', 'hydro', 'stall', 'shop'];

const FIRST = ['Ama', 'Ines', 'Tobias', 'Wren', 'Kito', 'Salla', 'Dmitri', 'Noor',
  'Halcyon', 'Junia', 'Ozi', 'Fen', 'Marek', 'Talise', 'Bo', 'Imani', 'Casper',
  'Rue', 'Anselm', 'Yara', 'Dov', 'Petra', 'Sunil', 'Odile', 'Kestrel', 'Nkem',
  'Vidya', 'Erol', 'Mira', 'Joss', 'Adaeze', 'Lior', 'Tam', 'Sable', 'Rhoda',
  'Emeka', 'Nadia', 'Corin', 'Ilse', 'Bastien', 'Zuri', 'Han', 'Mirembe', 'Ovid'];
const LAST = ['Okwu', 'Sarnas', 'Vey', 'Holt', 'Ndiaye', 'Ferrant', 'Bassi', 'Kaur',
  'Renko', 'Amadi', 'Loew', 'Trask', 'Osei', 'Vaino', 'Cardoso', 'Ibarra', 'Quist',
  'Nabor', 'Selkirk', 'Achebe', 'Mihaylov', 'Rask', 'Devi', 'Pyre'];

const JOB_TITLE = {
  ARDENT: 'tailor', KESSLER: 'chandler', GREENLINE: 'grocer', SALVAGE: 'dealer',
  BELLS: 'publican', PAPERMOON: 'bookseller', ORBITINK: 'tattooist',
  SUNDRIES: 'shopkeeper', AMARANTH: 'florist', DEEPFIELD: 'optician', VETLA: 'cook',
  canteen: 'canteen cook', kiosk: 'kiosk keeper', laundry: 'laundry hand',
  bridge: 'watch officer', hydro: 'hydroponicist', server: 'data tech',
  med: 'medic', workshop: 'fitter', cargo: 'loadmaster', reactor: 'reactor tech',
  eva: 'EVA rigger', lounge: 'steward',
};

// Mirrors world.flags.alarm; planAct is module scope and has no world to ask.
let ALARM = false;

/** Cyclic "is h inside [a, a+len)" on a 24 h dial. */
const inBand = (h, a, len) => ((h - a + 24) % 24) < len;

function planAct(n, h) {
  if (n.role === 'crew') {
    const start = n.shiftStart;
    if (inBand(h, start, 8)) {
      const into = (h - start + 24) % 24;
      return (into > 3.6 && into < 4.4) ? 'eat' : 'work';
    }
    const off = (h - ((start + 8) % 24) + 24) % 24;    // 0 .. 16 h since watch end
    if (off < 1.0) return 'eat';
    if (off < 3.4) return 'leisure';
    if (off < 11.0) return 'rest';
    if (off < 12.0) return 'eat';
    return 'leisure';
  }
  if (n.role === 'shopkeep') {
    if (h >= 8 && h < 20) return (h >= 13 && h < 13.9) ? 'eat' : 'work';
    if (h >= 20 && h < 22) return 'drink';
    if (h >= 6.5 && h < 8) return 'eat';
    return 'rest';
  }
  if (n.role === 'resident') {
    if (n.job && h >= 9 && h < 17) return (h >= 12.8 && h < 13.6) ? 'eat' : 'work';
    if (h >= 6.6 && h < 8.2) return 'eat';
    if (h >= 8.2 && h < 12) return 'leisure';
    if (h >= 12 && h < 13.2) return 'eat';
    if (h >= 13.2 && h < 17.6) return 'leisure';
    if (h >= 17.6 && h < 19.2) return 'eat';
    if (h >= 19.2 && h < 21.6) return 'social';
    return 'rest';
  }
  if (n.role === 'guard') {
    const start = n.shiftStart;
    if (inBand(h, start, 12)) {
      const into = (h - start + 24) % 24;
      if (into > 5.6 && into < 6.3) return 'eat';        // relieved for a meal
      if (ALARM) return 'patrol';                        // everybody walks
      if (!n.roving) return 'post';
      // a rover holds the post at the top and tail of the watch, when the
      // relief is changing over and somebody has to be standing there
      return (into < 0.8 || into > 11.1) ? 'post' : 'patrol';
    }
    const off = (h - ((start + 12) % 24) + 24) % 24;
    if (off < 1.0) return 'eat';
    if (off < 3.2) return 'leisure';
    if (off < 11.0) return 'rest';
    if (off < 12.0) return 'eat';
    return 'leisure';
  }
  // visitor
  if (h >= 8 && h < 11.5) return 'leisure';
  if (h >= 11.5 && h < 12.6) return 'eat';
  if (h >= 12.6 && h < 18) return 'leisure';
  if (h >= 18 && h < 20) return 'drink';
  if (h >= 20 && h < 22.5) return 'leisure';
  return 'rest';
}

/* ------------------------------------------------------------------ */
/* 4b - drives                                                         */
/* ------------------------------------------------------------------ */
//
// planAct above is a timetable: what a person believes they ought to be doing
// at this hour.  A timetable is not a brain.  A brain is the thing that makes
// somebody leave it - walk off a quiet post for ten minutes because they have
// not eaten since the watch began, take the evening in the Bells instead of
// on the terrace because they have not spoken to anybody all day, or cross
// the Concourse to spend the wage that landed an hour ago.
//
// Four drives, each 0..1, each climbing in shipboard hours so the model does
// not care about frame rate or how fast the day is set to run.  RISE is how
// long a drive takes to go from satisfied to unbearable; FALL is how quickly
// doing the thing puts it back down.
const RISE = { food: 1 / 9, rest: 1 / 18, fun: 1 / 10, buy: 1 / 16 };
const FALL = { food: 1.70, rest: 0.30, fun: 0.85, buy: 0 };

// Which activity answers which drive, and which drive sent somebody after it.
const SATES = { eat: 'food', drink: 'fun', social: 'fun', leisure: 'fun', rest: 'rest' };
const URGE_NEED = { eat: 'food', drink: 'fun', social: 'fun', shop: 'buy', rest: 'rest' };
// How far down a drive has to come before the errand counts as finished.
const LOW = 0.24;

/** Advance one person's drives by dh shipboard hours. */
function stepNeeds(n, dh) {
  const q = n.need, k = n.needK;
  if (!q) return;
  q.food = Math.min(1.6, q.food + RISE.food * k.food * dh);
  q.rest = Math.min(1.6, q.rest + RISE.rest * k.rest * dh);
  q.fun = Math.min(1.6, q.fun + RISE.fun * k.fun * dh);
  // nobody window-shops with an empty pocket
  if ((n.wallet || 0) > 20) q.buy = Math.min(1.2, q.buy + RISE.buy * k.buy * dh);
  const sat = SATES[n.act];
  if (sat && n.state === 'perform') q[sat] = Math.max(0, q[sat] - FALL[sat] * dh);
  // sleep happens off-deck, where there is no state machine to speak of
  if (n.away && n.act === 'rest') q.rest = Math.max(0, q.rest - FALL.rest * dh);
  // and a conversation counts for something whatever else is going on
  if (n.chat || n.greet) q.fun = Math.max(0, q.fun - 0.60 * dh);
}

/**
 * The timetable, argued with.
 *
 * Duty is heavy.  A guard on a post or a keeper behind a counter has to be
 * genuinely pushed before they walk away from it, and during an alarm a guard
 * is not pushed by anything.  Off duty the loudest drive over the line simply
 * wins, which is why the Concourse fills up at the hour the shops shut, and
 * why somebody with a wage in their pocket goes and gets rid of it.
 */
function decide(n, h) {
  const base = planAct(n, h);
  const q = n.need;
  if (!q) return base;
  if (n.role === 'guard' && ALARM) { n.urge = ''; return base; }
  // A drive that has been acted on stays acted on until it is answered.
  // Without this the same person walks to a table, eats for four seconds,
  // drops back under the line, wanders off, climbs over it again twenty metres
  // later and turns round - which is how you get a crowd that looks frantic
  // and never finishes a meal.  Errands commit; only an alarm cancels one.
  if (n.urge) {
    const k = URGE_NEED[n.urge];
    if (k && q[k] > LOW) return n.urge;
    n.urge = '';
  }
  const duty = base === 'work' || base === 'post' || base === 'patrol';
  let best = '', bv = duty ? 0.92 : 0.58;
  if (q.food > bv) { bv = q.food; best = 'eat'; }
  if (q.fun > bv) { bv = q.fun; best = (h >= 18 || h < 2) ? 'drink' : 'social'; }
  if (q.buy > bv && (n.wallet || 0) > 25 && h >= 7.5 && h < 21) { bv = q.buy; best = 'shop'; }
  // Going to bed takes a body off the deck entirely, so it wants a real need
  // and an evening they were only loafing through anyway.
  if (!duty && q.rest > Math.max(bv, 0.86) &&
      (base === 'leisure' || base === 'social' || base === 'drink')) best = 'rest';
  if (!best || best === base) { n.urge = ''; return base; }
  n.urge = best;
  return best;
}

/* ------------------------------------------------------------------ */
/* 5 — build                                                           */
/* ------------------------------------------------------------------ */

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export function buildNPCs(world, count = 96) {
  const civic = world.civic;
  if (!civic) return null;
  const SPOTS = civic.spots, NAV = civic.nav;

  const byKind = {};
  for (const s of SPOTS) (byKind[s.kind] || (byKind[s.kind] = [])).push(s);
  const kindOf = k => byKind[k] || [];

  // One spare of everything.  The last body index and the last security-kit
  // index are the player's: a mimic wearing somebody's face should be built
  // out of the same boxes as the face it is wearing, which makes third person
  // free (no new draw calls, no second skeleton) and lets an assassination put
  // a real pair of hands on a real throat.
  const parts = buildBody(count + 1, GUARD_N + 1);
  const AVI = count, AGI = GUARD_N;
  const group = new THREE.Group();
  group.name = 'npcs';
  for (const k of PARTS) {
    group.add(parts[k]);
  }
  world.station.add(group);
  for (const k of KIT_PARTS) {
    const m = parts[k];
    for (let q = 0; q < m.count; q++) m.setMatrixAt(q, _zero);
    m.instanceMatrix.needsUpdate = true;
  }

  // The true shape is one body and it is not usually out, so its parts start
  // scaled to nothing.  Their colours never change afterwards, unlike a
  // person, who gets repainted every time the mimic wears a new one.
  const TRUE_COLOUR = {
    mandible: '#9fa8a2', spine: '#5f6f70', claw: '#c3ccc4',
    tail: '#66767a', eye: '#a6ff4e',
  };
  for (const k of ALIEN_PARTS) {
    const m = parts[k];
    group.add(m);
    const c = new THREE.Color(TRUE_COLOUR[k]);
    for (let q = 0; q < m.count; q++) {
      m.setMatrixAt(q, _zero);
      m.instanceColor.setXYZ(q, c.r, c.g, c.b);
    }
    m.instanceMatrix.needsUpdate = true;
    m.instanceColor.needsUpdate = true;
  }

  /* ---- role quotas ------------------------------------------------ */
  // 12 residences exist, so twelve people genuinely live here; everyone else
  // takes their rest off-deck, which is also how the deck empties out at night.
  const sleeps = kindOf('sleep').slice();
  const workSpots = kindOf('work').slice();
  const postSpots = kindOf('station_work').slice();

  // one worker per distinct shopfront first, so no stall stands empty while
  // three people crowd the noodle counter
  const byTag = {};
  for (const s of workSpots) (byTag[s.tag] || (byTag[s.tag] = [])).push(s);
  const workOrder = [];
  const tags = Object.keys(byTag);
  for (let r = 0; r < 4; r++) for (const tg of tags) if (byTag[tg][r]) workOrder.push(byTag[tg][r]);

  /* ---- Station Security: posts and beats --------------------------- */
  //
  // Posts sit on the doors that matter — the ones a stranger has no business
  // walking through — plus the three or four places on the promenade where a
  // uniform is there to be seen rather than to stop anybody.  The last number
  // is the clearance the post is guarding, which is what a disguise has to
  // satisfy to walk past it.

  const _sp = new THREE.Vector3();
  const _spRes = makeContactResult();
  /** Nudge a hand-placed post off whatever it was authored into; fall back to
   *  the nav node itself, which is walkable by construction. */
  function safePost(x, y, z, nodeId) {
    _sp.set(x, y + 0.95, z);
    world.collider.resolveSphere(_sp, 0.42, _spRes);
    const dx = _sp.x - x, dz = _sp.z - z;
    if (dx * dx + dz * dz < 0.12) return new THREE.Vector3(x, y, z);
    const nd = NAV.by[nodeId];
    return nd ? nd.pos.clone() : new THREE.Vector3(x, y, z);
  }

  const mkSpot = (kind, pos, yaw, tag, node) => ({ kind, pos, yaw, tag, node, taken: null });

  const POST_TABLE = [
    ['bridge', 52, 0, -3.2, Math.PI / 2, 'bridge', 3],
    ['bridge', 52, 0, 3.2, Math.PI / 2, 'bridge', 3],
    ['engine', -16, 0, -52, Math.PI, 'reactor', 3],
    ['cargo', 14, 0, -52, Math.PI, 'cargo', 3],
    ['eva', -14, 0, -22.5, Math.PI, 'eva', 3],
    ['server', 14.2, 0, 23, 0, 'server', 2],
    ['med', -14.2, 0, 23, 0, 'med', 2],
    ['hydro', -15, 0, 51, 0, 'hydro', 2],
    ['quarters', 13.6, 0, 52, 0, 'quarters', 2],
    ['link_e', 49, 0, 34.2, 0, 'dock', 1],
    ['link_w', 35.5, 0, 34.2, 0, 'dock', 1],
    ['hub', 3.2, 0, 3.2, -Math.PI * 0.75, 'hub', 1],
    ['prom_plaza_s', 74, 0, 39.2, 0, 'plaza', 0],
    ['prom_gate_w', 65.6, 0, 71, 0, 'gate', 0],
    ['arc_m', 73.2, 0, 84.2, Math.PI, 'arcade', 0],
    ['hab_lobby', 73.2, 0, 97.4, Math.PI, 'hab', 1],
  ];
  const guardPosts = POST_TABLE.map(([nd, x, y, z, yaw, tag, cl]) => {
    const sp = mkSpot('guard_post', safePost(x, y, z, nd), yaw, tag, nd);
    sp.clearance = cl;
    return sp;
  });

  // A beat is a ring of nav nodes.  Consecutive entries need not be adjacent —
  // pathTo fills in the walking — so a route can be written as the handful of
  // places the guard is actually meant to be seen at.
  const ROUTE_TABLE = [
    ['hub', 'ncor', 'hall_n_m', 'hall_n_e', 'link_e', 'link_w', 'hall_n_m'],
    ['prom_w', 'prom_shopw2', 'prom_plaza_w', 'prom_plaza_n', 'prom_mid', 'prom_plaza_e', 'prom_plaza_s', 'prom_cafe'],
    ['arc_gate_w', 'arc_w', 'arc_cw', 'arc_m', 'arc_n', 'arc_e', 'arc_ce', 'arc_gate_e'],
    ['hab_lobby', 'hab_st_w', 'hab_st_e', 'hab_s', 'arc_m', 'hab_lobby'],
    ['hub', 'scor', 'workshop', 'eva', 'hall_s_m', 'cargo', 'engine', 'scor'],
    ['hub', 'wcor', 'lounge', 'wcor', 'ecor', 'bridge', 'ecor'],
    ['ncor', 'med', 'server', 'hall_n_m', 'hall_n_w', 'hydro', 'hall_n_e', 'quarters'],
    ['prom_terr_s', 'prom_terr_m', 'prom_terr_n', 'prom_n', 'prom_gate_w', 'prom_gate_e'],
    ['prom_shopw1', 'prom_shopw3', 'prom_gate_w', 'arc_cw', 'arc_m', 'prom_gate_e', 'prom_mid'],
  ];
  const guardRoutes = [];
  for (const ids of ROUTE_TABLE) {
    const r = [];
    for (const id of ids) {
      const nd = NAV.by[id];
      if (nd) r.push(mkSpot('patrol', nd.pos.clone(), 0, id, id));
    }
    if (r.length < 2) continue;
    // face the next stop, so a guard on a straight stretch is not looking at a wall
    for (let k = 0; k < r.length; k++) {
      const nx = r[(k + 1) % r.length];
      r[k].yaw = Math.atan2(nx.pos.x - r[k].pos.x, nx.pos.z - r[k].pos.z);
    }
    guardRoutes.push(r);
  }
  /** Two guards on the same beat need their own copies: spots carry a claim. */
  const cloneRoute = r => r.map(sp => mkSpot('patrol', sp.pos.clone(), sp.yaw, sp.tag, sp.node));

  const doors = civic.doors || [];
  const pop = [];
  let wi = 0, pi = 0, si = 0, gi = 0;

  const makeName = () => `${pick(FIRST)} ${pick(LAST)}`;

  // Twelve residences exist, so twelve people genuinely live aboard.  The rest
  // of the split is what makes the deck read as a place of work with a town
  // bolted to it, rather than a crowd.
  const roles = [];
  for (let i = 0; i < 12; i++) roles.push('resident');
  for (let i = 0; i < 22; i++) roles.push('shopkeep');
  for (let i = 0; i < 18; i++) roles.push('crew');
  for (let i = 0; i < GUARD_N; i++) roles.push('guard');
  while (roles.length < count) roles.push('visitor');
  roles.length = count;
  // interleave, or the first thirty people out of the loop are all shopkeepers
  // and the seeding puts them all in the same quarter of the station
  for (let i = roles.length - 1; i > 0; i--) {
    const j = rndInt(0, i);
    const t = roles[i]; roles[i] = roles[j]; roles[j] = t;
  }

  for (let i = 0; i < count; i++) {
    const role = roles[i];
    const crew = role === 'crew';
    const n = {
      i, role,
      name: makeName(),
      seed: rand() * 6.283,
      gait: rnd(0.86, 1.14),
      speed: rnd(1.32, 1.82),
      handed: rand() < 0.5 ? 0 : 1,
      lookAbout: rnd(0.12, 0.5),
      pos: new THREE.Vector3(),
      yaw: 0, targetYaw: 0,
      stride: rand() * 6.283,
      state: 'idle',
      act: '',
      spot: null, job: null, home: null, homeDoor: null,
      path: null, pathIdx: 0, finalLeg: false, travelAt: 0,
      node: NAV.nodes[0].id,
      until: 0, checkAt: 0, probeAt: 0,
      away: false, hidden: false, lod: 0,
      anim: 'talk',
      // the moment-to-moment layer: which beat of the current activity, what
      // is in the hand, who is being talked to, and whether we have stopped
      // on the way to look at something
      beats: null, beatI: 0, beatUntil: 0,
      carry: null, carrySide: 0, hasBought: false,
      // What this person wants, as opposed to what the roster says.  Everyone
      // starts part way up a different slope on purpose: seeded flat, the
      // whole station gets hungry inside the same thirty seconds and the
      // canteen queue becomes a stampede twice a day.
      need: { food: rand() * 0.45, rest: rand() * 0.35, fun: rand() * 0.5, buy: rand() * 0.6 },
      needK: { food: rnd(0.82, 1.30), rest: rnd(0.85, 1.20), fun: rnd(0.70, 1.45), buy: rnd(0.60, 1.50) },
      needAt: 0, urge: '',
      // a moment at a counter that outranks the ordinary beat loop
      payUntil: 0, payAnim: 'work',
      chat: null, chatAt: 0, pauseUntil: 0, greet: null, greetUntil: 0,
      // wall contact: the last push-out direction, how long we have been
      // getting nowhere, and the grace window that frees a pinned body
      wallX: 0, wallZ: 0, jam: 0,
      // Going round something.  'side' is the direction we committed to and
      // 'sideUntil' is how long that commitment holds, so a body picks a way
      // past the planter and takes it instead of dithering in front of it.
      // 'avoid' is the cached feeler heading; 'replan' counts how many times
      // this journey has had to be re-thought before it is abandoned.
      side: 0, sideUntil: 0, avoidX: 0, avoidZ: 0, avoidUntil: 0, feelAt: 0,
      replan: 0, destNode: null,
      // closest this body has got to whatever it is currently walking at, and
      // how many seconds it has failed to beat that
      near: 1e9, nearAt: 0, lost: 0,
      likes: [],
      skin: pick(SKIN), hair: pick(HAIR), boot: pick(BOOT),
      coat: crew ? pick(CREW_COAT) : pick(COAT),
      pant: pick(PANT),
      bald: rand() < 0.16,
    };
    // two or three things this person actually enjoys, which biases every
    // leisure choice they make for the rest of their life aboard
    const likeN = rndInt(2, 3);
    for (let k = 0; k < likeN; k++) {
      const tg = pick(LIKE_TAGS);
      if (!n.likes.includes(tg)) n.likes.push(tg);
    }

    if (role === 'resident') {
      n.home = sleeps[si++ % sleeps.length];
      if (n.home) {
        n.home.taken = n;
        n.homeDoor = doors.find(d => d.owner === n.home.tag) || null;
        n.surname = n.home.tag;
      }
      if (i % 2 === 0 && workOrder[wi]) { n.job = workOrder[wi++]; n.job.taken = n; }
    } else if (role === 'shopkeep') {
      n.job = workOrder[wi++ % workOrder.length];
      if (n.job) n.job.taken = n;
      n.offNode = 'hab_lobby';
    } else if (role === 'guard') {
      n.gi = gi++;
      n.post = guardPosts[n.gi % guardPosts.length];
      n.post.taken = n;
      n.job = n.post;                       // so claim() never releases it
      // nine of sixteen walk a beat; the rest hold a door all watch.  Sparse
      // enough that a corridor can be empty, dense enough that the promenade
      // always has one in sight of the next.
      n.roving = (n.gi % 16) < 9 && guardRoutes.length > 0;
      n.beatRoute = n.roving ? cloneRoute(guardRoutes[n.gi % guardRoutes.length]) : null;
      n.beatIdx = 0;
      n.shiftStart = (n.gi % 2) ? 19 : 7;
      n.offNode = 'quarters';
      n.clearance = 3;
      n.armour = pick(ARMOUR); n.trimC = pick(ARM_TRIM); n.visorC = pick(VISOR);
      n.coat = n.armour; n.pant = '#262c34'; n.boot = '#1c2128'; n.glove = '#20252c';
      n.bald = true;                        // the helmet is the hair
      // perception state, read by the stealth system
      n.sus = 0; n.alerted = false; n.aimYaw = 0; n.aimPitch = 0;
    } else if (crew) {
      n.job = postSpots[pi++ % postSpots.length];
      if (n.job) n.job.taken = n;
      n.shiftStart = [7, 7, 7, 7, 7, 7, 15, 15, 15, 15, 23, 23, 23, 23][pi % 14];
      n.offNode = 'quarters';
    } else {
      n.offNode = 'link_e';
    }
    n.title = role === 'guard' ? 'station security'
      : n.job ? (JOB_TITLE[n.job.tag] || (n.job.tag.startsWith('stall') ? 'stallholder' : 'trader'))
      : (role === 'crew' ? 'crew' : role === 'visitor' ? 'passing through' : 'resident');

    // start everyone parked on a plausible node so the first path is short
    const seedSpot = n.post || n.job || n.home || pick(kindOf('idle').concat(kindOf('sit')));
    if (seedSpot) { n.pos.copy(seedSpot.pos); n.node = seedSpot.node; n.yaw = seedSpot.yaw; }
    n.targetYaw = n.yaw;
    pop.push(n);

    // per-instance colouring, written once
    const c = new THREE.Color();
    const setC = (mesh, idx, hex) => {
      c.set(hex);
      mesh.instanceColor.setXYZ(idx, c.r, c.g, c.b);
    };
    setC(parts.head, i, n.skin);
    setC(parts.hair, i, n.bald ? n.skin : n.hair);
    setC(parts.torso, i, n.coat);
    setC(parts.pelvis, i, n.pant);
    for (let s = 0; s < 2; s++) {
      setC(parts.upperArm, i * 2 + s, n.coat);
      setC(parts.lowerArm, i * 2 + s, n.glove || n.skin);
      setC(parts.thigh, i * 2 + s, n.pant);
      setC(parts.shin, i * 2 + s, n.pant);
      setC(parts.foot, i * 2 + s, n.boot);
    }
    if (role === 'guard') {
      const g = n.gi;
      setC(parts.helm, g, n.armour);
      setC(parts.plate, g, n.armour);
      setC(parts.visor, g, n.visorC);
      setC(parts.gun, g, '#23282f');
      setC(parts.gunGlow, g, n.visorC);
      for (let s = 0; s < 2; s++) {
        setC(parts.pauldron, g * 2 + s, n.trimC);
        setC(parts.greave, g * 2 + s, n.armour);
      }
    }
  }
  for (const k of PARTS) {
    parts[k].instanceColor.needsUpdate = true;
  }

  /* ---- talking to people ----------------------------------------- */
  for (const n of pop) {
    const anchor = new THREE.Object3D();
    world.station.add(anchor);
    n.anchor = anchor;
    world.addInteractable({
      object: anchor, radius: 2.4,
      enabled: () => !n.away && !n.hidden && n.pos.distanceToSquared(world.rig.position) < 16,
      label: () => `${n.name} — ${n.title}`,
      onUse: w => w.emit('toast', { text: `${n.name}: "${lineFor(n, w)}"`, kind: '' }),
    });
  }

  /* ---- things the player can actually witness ---------------------- */

  // Two people talking at the far end of the deck is set dressing.  Two people
  // talking inside seven metres is information, so that is the only case that
  // surfaces, and only one exchange at a time - a crowd this size would
  // otherwise bury the toast rail in small talk.
  let sayAt = 0;
  function overheard(a, now) {
    if (now < sayAt || a.pos.distanceToSquared(world.rig.position) > 49) return;
    sayAt = now + 6;
    world.emit('toast', { text: a.name + ': "' + lineFor(a, world) + '"', kind: '' });
  }

  // economy.js does the arithmetic when somebody reaches a counter; this is
  // the part with hands in it.  The customer reaches over and pays, the keeper
  // turns from the shelf and works the till, and a moment later the customer
  // is carrying something they were not carrying before.  Watching a stall for
  // a minute should tell you it is a going concern.
  let tillAt = 0;
  world.on('eco:sale', ev => {
    const n = ev && ev.npc, f = ev && ev.firm;
    if (!n || n.dead) return;
    const now = world.time;
    if (n.need) n.need.buy = 0;
    n.hasBought = true;
    n.payAnim = 'work'; n.payUntil = now + 2.2;
    n.anim = 'work';
    n.until = Math.max(n.until, now + 7);
    refreshCarry(n);
    const k = f && f.keeper;
    if (k && !k.dead && !k.away) {
      k.payAnim = 'work'; k.payUntil = now + 2.6;
      k.anim = 'work';
      k.targetYaw = Math.atan2(n.pos.x - k.pos.x, n.pos.z - k.pos.z);
      k.chat = n; k.chatAt = now + 4;
      refreshCarry(k);
    }
    if (now > tillAt && n.pos.distanceToSquared(world.rig.position) < 64) {
      tillAt = now + 4;
      world.emit('toast', { text: n.name + ' pays C' + ev.price + ' at ' + f.name + '.', kind: '' });
    }
  });

  /* ---- spot selection --------------------------------------------- */

  function claim(n, s) {
    if (n.spot && n.spot.taken === n && n.spot !== n.job && n.spot !== n.home) n.spot.taken = null;
    n.spot = s;
    if (s) s.taken = n;
  }

  // Where everybody currently is, for the gregarious bias below.  Rebuilt per
  // call rather than kept live: findSpot runs about once a second across the
  // whole station, and forty-four positions is nothing.
  const busy = [];
  function occupied(exclude) {
    busy.length = 0;
    for (let i = 0; i < pop.length; i++) {
      const o = pop[i];
      if (o === exclude || o.away || !o.spot) continue;
      busy.push(o.spot.pos);
    }
    return busy;
  }

  function findSpot(n, act) {
    if (act === 'post') return n.post;
    if (act === 'patrol') {
      const r = n.beatRoute;
      if (!r || r.length < 2) return n.post;
      n.beatIdx = (n.beatIdx + 1) % r.length;
      return r[n.beatIdx];
    }
    if (act === 'work') return n.job;
    if (act === 'rest') return n.home;
    const kinds = ACT_KINDS[act] || ACT_KINDS.leisure;
    // People go where other people are.  A cafeteria with one person in it is
    // a room; with three it is a cafeteria.  Without this the population
    // spreads itself perfectly evenly over a very large station and nobody is
    // ever close enough to anybody to say a word to them.
    const social = act !== 'work' && act !== 'rest';
    const near = social ? occupied(n) : null;
    let bestLiked = null, bestAny = null, bestNear = null;
    let likedW = 0, anyW = 0, nearW = 0;
    for (const k of kinds) {
      const list = kindOf(k);
      for (let j = 0; j < list.length; j++) {
        const s = list[j];
        if (s.taken && s.taken !== n) continue;
        // a stranger's flat is not a leisure destination
        if (k === 'home_eat' || k === 'home_sit') { if (s.tag !== n.surname) continue; }
        const liked = n.likes.some(tg => s.tag.startsWith(tg)) ||
          (n.likes.includes('shop') && k === 'shop') ||
          (n.likes.includes('stall') && s.tag.startsWith('stall'));
        // Weighted reservoir sample.  Uniform sampling over a two-hundred-metre
        // station sends everybody on a two-minute walk for a cup of coffee, and
        // the deck ends up permanently full of people in transit rather than
        // people doing things.  Weighting by distance keeps a person in their
        // own quarter most of the time without ever forbidding the long trip.
        const dx0 = s.pos.x - n.pos.x, dy0 = s.pos.y - n.pos.y, dz0 = s.pos.z - n.pos.z;
        const w = 1 / (1 + (dx0 * dx0 + dz0 * dz0) / 260 + Math.abs(dy0) * 0.35);
        if (liked) { likedW += w * 1.6; if (rand() < w * 1.6 / likedW) bestLiked = s; }
        anyW += w; if (rand() < w / anyW) bestAny = s;
        if (near) {
          for (let q = 0; q < near.length; q++) {
            const p = near[q];
            if (Math.abs(p.y - s.pos.y) > 1.2) continue;
            const dx = p.x - s.pos.x, dz = p.z - s.pos.z;
            if (dx * dx + dz * dz > 9) continue;          // within 3 m of somebody
            nearW += w; if (rand() < w / nearW) bestNear = s;
            break;
          }
        }
      }
    }
    // sociable first, then a favourite haunt, then anywhere at all
    if (bestNear && rand() < 0.62) return bestNear;
    return (bestLiked && rand() < 0.78) ? bestLiked : (bestAny || bestLiked);
  }

  function pathTo(n, target) {
    if (!target) return null;
    const to = target.node;
    if (!to || to === n.node) return [];
    const out = [];
    let cur = n.node, guard = 0;
    while (cur !== to && guard++ < 240) {
      const nx = NAV.step(cur, to);
      if (!nx) return null;
      out.push(nx);
      cur = nx;
    }
    return out;
  }

  function goal(n, act) {
    n.act = act;
    const s = findSpot(n, act);
    if (act === 'rest' && !s) {          // no bed aboard: go off-deck and vanish
      const off = NAV.by[n.offNode] || NAV.nodes[0];
      claim(n, null);
      n.restNode = off.id;
      n.path = pathTo(n, { node: off.id });
      n.dest = off.pos;
      n.state = 'travel'; n.pathIdx = 0;
      n.travelAt = world.time;
      n.goingAway = true;
      n.beats = null; n.chat = null; n.greet = null;
      n.destNode = off.id;
      clearSteering(n);
      refreshCarry(n);
      return;
    }
    if (s && s === n.spot && n.state === 'perform' &&
        n.pos.distanceToSquared(s.pos) < 0.75) {
      n.until = world.time + rnd(20, 48);      // already exactly where we belong
      return;
    }
    n.goingAway = false;
    claim(n, s);
    if (!s) {
      n.state = 'perform'; n.until = world.time + rnd(35, 90);
      startBeats(n, world.time);
      return;
    }
    const p = pathTo(n, s);
    if (p === null) {                    // unreachable: give up and stay put
      n.state = 'perform'; n.until = world.time + rnd(10, 25);
      startBeats(n, world.time);
      return;
    }
    n.path = p; n.pathIdx = 0;
    n.destNode = s.node;
    n.replan = 0;
    clearSteering(n);
    n.dest = s.pos;
    n.travelAt = world.time;
    n.state = 'travel';
    n.beats = null; n.chat = null; n.greet = null;
    n.pauseUntil = 0;
    refreshCarry(n);
  }

  /* ---- what a person is doing, moment to moment -------------------- */

  const _cc = new THREE.Color();

  /** What ought to be in this person's hands right now, given what they are at. */
  function carryFor(n) {
    if (n.away || n.anim === 'lie') return null;
    if (n.role === 'guard' && (n.act === 'post' || n.act === 'patrol')) return null;
    if (n.state === 'travel') {
      if (n.act === 'work') return n.role === 'crew' ? 'case' : 'crate';
      if (n.act === 'eat' && rand() < 0.4) return 'tray';
      return n.hasBought ? 'crate' : null;      // walking home with the shopping
    }
    const k = n.spot ? n.spot.kind : 'idle';
    if (k === 'eat' || k === 'home_eat') return n.anim === 'meal' ? 'cup' : 'tray';
    if (k === 'drink') return 'cup';
    if (k === 'work' || k === 'station_work') {
      if (n.job && /hydro|garden|grow|farm/.test(n.job.tag)) return n.anim === 'work' ? 'crop' : 'slate';
      if (n.anim === 'browse') return 'slate';
      return n.anim === 'work' ? 'crate' : null;
    }
    if (k === 'shop') return n.anim === 'browse' ? 'slate' : (n.hasBought ? 'crate' : null);
    return n.hasBought ? 'crate' : null;
  }

  function refreshCarry(n) {
    // a cup goes in the hand that reaches the mouth; everything else goes in
    // the other one, so the talking hand stays free
    n.carrySide = (n.anim === 'meal' || n.anim === 'sit') ? n.handed : 1 - n.handed;
    const kind = carryFor(n);
    if (n.carry === kind) return;
    n.carry = kind;
    if (!kind) return;
    _cc.set(CARRY[kind][3]);
    parts.carry.instanceColor.setXYZ(n.i, _cc.r, _cc.g, _cc.b);
    parts.carry.instanceColor.needsUpdate = true;
  }

  function beatNow(n, now) {
    const b = n.beats[n.beatI % n.beats.length];
    n.anim = b[0];
    n.beatUntil = now + rnd(b[1], b[2]);
    refreshCarry(n);
  }

  /** Arrived somewhere: start working through what people do in a place like this. */
  function startBeats(n, now) {
    const k = n.spot ? n.spot.kind : 'idle';
    const list = n.act === 'rest' ? null : BEATS[k];
    if (!list) {
      n.beats = null;
      n.anim = n.spot ? (KIND_ANIM[k] || 'talk') : 'talk';
      refreshCarry(n);
      return;
    }
    n.beats = list;
    n.beatI = rndInt(0, list.length - 1);
    beatNow(n, now);
  }

  // Two people standing near each other with nothing pressing to do will turn
  // and talk to each other instead of gesturing at a wall.  Each person looks
  // for a partner every few seconds rather than every frame, which makes the
  // whole thing free.
  // who starts a conversation, and who can be talked *at*: somebody behind a
  // counter is busy, but a customer will still lean over and say something.
  const CHATTY = { talk: 1, lean: 1, sit: 1, gaze: 1, browse: 1, guard: 1 };
  const CHAT_OTHER = { talk: 1, lean: 1, sit: 1, gaze: 1, work: 1, browse: 1, meal: 1, guard: 1, scan: 1 };
  // Somebody walking through is no use as a partner; somebody who has stopped
  // in the middle of the deck is.
  const moving = o => o.state === 'travel' && world.time >= o.pauseUntil;

  function nearestTalkable(n, r2) {
    let best = null, bd = r2;
    for (let j = 0; j < pop.length; j++) {
      const o = pop[j];
      if (o === n || o.away || moving(o) || !CHAT_OTHER[o.anim]) continue;
      if (Math.abs(o.pos.y - n.pos.y) > 1.2) continue;
      const dx = o.pos.x - n.pos.x, dz = o.pos.z - n.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bd && d2 > 0.05) { bd = d2; best = o; }
    }
    return best;
  }

  function chatCheck(n, now) {
    n.chatAt = now + rnd(2.5, 5.5);
    n.chat = null;
    if (!CHATTY[n.anim]) return;
    const best = nearestTalkable(n, 14.4);      // 3.8 m, squared
    if (!best) return;
    n.chat = best;
    n.targetYaw = Math.atan2(best.pos.x - n.pos.x, best.pos.z - n.pos.z);
  }

  // The spots on this station are authored a good seven metres apart, so two
  // people who are both parked at one will essentially never be in earshot.
  // Where they *do* meet is in transit — somebody crossing the Concourse
  // passes within arm's length of somebody standing at a stall.  So the
  // walker is the one who stops and says something.
  // Spotted at six metres, which on a deck this size is most of a room away.
  // Rather than shout, they break off the route and walk over — `greet` holds
  // the detour until they are close enough to actually say it.
  function encounter(n, now) {
    const o = nearestTalkable(n, 36);            // 6 m, squared
    if (!o) return;
    n.chat = o;
    n.greet = o;
    n.greetUntil = now + 9;
    n.targetYaw = Math.atan2(o.pos.x - n.pos.x, o.pos.z - n.pos.z);
  }

  /* ---- per-frame -------------------------------------------------- */

  const res = makeContactResult();
  const openers = [];
  const openerPool = [];
  for (let i = 0; i < count; i++) openerPool.push(new THREE.Vector3());
  world.doorOpeners = openers;

  let frame = 0;

  // Wall collision.  The nav graph says where the route *runs*; the collider
  // knows what is actually there — a crate left in the doorway, the planter in
  // the middle of the Concourse, the railing along Terrace Four.  Push the body
  // back out of anything it has walked into, horizontally only: deck height is
  // followed separately by the ground probe below, and taking the vertical
  // component here would shove people up over the rails.
  //
  // The push direction is kept so the next step can be steered *along* the
  // face rather than into it.  A body that clips a doorframe should round it,
  // not stand there leaning on it.
  const WALL_R = 0.27, WALL_Y = 1.02;
  function unstick(n) {
    // The last few steps onto a claimed spot are exempt: a bunk is against a
    // wall and a stall has a counter across it, so those places are *authored*
    // to be occupied and pushing a body out of one only stops it arriving.
    if (n.finalLeg) { n.wallX = n.wallZ = 0; return; }
    _v.set(n.pos.x, n.pos.y + WALL_Y, n.pos.z);
    world.collider.resolveSphere(_v, WALL_R, res);
    const px = _v.x - n.pos.x, pz = _v.z - n.pos.z;
    const pl = Math.hypot(px, pz);
    if (pl < 1e-5) { n.wallX = n.wallZ = 0; return; }
    n.pos.x = _v.x;
    n.pos.z = _v.z;
    n.wallX = px / pl; n.wallZ = pz / pl;
  }

  /* ---- getting round things --------------------------------------- */
  //
  // The nav graph says the route is clear.  It was, at boot.  It is not clear
  // now that there are ninety-six people on it, a delivery crate parked in the
  // south trunk and a hatch that has not finished opening.  Three layers deal
  // with that, in order of how much they cost:
  //
  //   feel()      - look a stride ahead and go round before touching anything
  //   sidestep    - having touched it, commit to a way past and hold to it
  //   replanTo()  - still nowhere after two seconds: get back on the graph, or
  //                 failing that, decide to do something else entirely
  //
  // What there is no longer is a way to walk through the wall.

  const LOOK = 1.25;                    // how far ahead a walking body looks
  const FEEL_R = [0, 0.5, -0.5, 0.95, -0.95, 1.5, -1.5];
  const FEEL_L = [0, -0.5, 0.5, -0.95, 0.95, -1.5, 1.5];

  function clearSteering(n) {
    n.wallX = n.wallZ = 0; n.jam = 0;
    n.near = 1e9; n.nearAt = 0; n.lost = 0;
    n.side = 0; n.sideUntil = 0; n.avoidUntil = 0; n.feelAt = 0;
  }

  /**
   * Probe the deck a stride ahead and pick a heading that is actually open.
   *
   * Throttled to about five looks a second, staggered by the RNG so the cost
   * is flat across the population.  The offsets are tried in the order that
   * favours whichever way this person already committed to: turning back
   * across your own path is exactly what makes an NPC read as broken.
   */
  function feel(n, now, gx, gz) {
    // The last few steps onto a claimed spot are exempt for the same reason
    // unstick() exempts them: a bunk is against a wall and a stall has a
    // counter across it, so the feelers would steer a body away from the one
    // place it is trying to reach.
    if (n.finalLeg || now < n.feelAt) return;
    n.feelAt = now + 0.16 + rand() * 0.08;
    const base = Math.atan2(gx, gz);
    const order = n.side < 0 ? FEEL_L : FEEL_R;
    for (let i = 0; i < order.length; i++) {
      const off = order[i];
      const a = base + off;
      const px = n.pos.x + Math.sin(a) * LOOK;
      const pz = n.pos.z + Math.cos(a) * LOOK;
      if (obstruction(world.collider, res, px, n.pos.y, pz) > BLOCK) continue;
      if (off === 0) { n.avoidUntil = 0; return; }        // straight on is fine
      n.side = off > 0 ? 1 : -1;
      n.avoidX = Math.sin(a); n.avoidZ = Math.cos(a);
      n.avoidUntil = now + 0.30;
      return;
    }
    // Boxed in on every feeler.  Leave the last heading standing and let the
    // jam ladder below take it from here.
  }

  /** Nearest waypoint this body could walk to in a straight line right now. */
  function reachableNode(n) {
    let best = null, bd = Infinity;
    const ax = n.pos.x, ay = n.pos.y + CHEST, az = n.pos.z;
    for (let i = 0; i < NAV.nodes.length; i++) {
      const nd = NAV.nodes[i];
      if (Math.abs(nd.pos.y - n.pos.y) > 1.6) continue;
      const dx = nd.pos.x - ax, dz = nd.pos.z - az;
      const d = dx * dx + dz * dz;
      if (d > 484 || d >= bd) continue;                   // 22 m, and no worse
      if (world.collider.segmentBlocked(ax, ay, az, nd.pos.x, nd.pos.y + CHEST, nd.pos.z)) continue;
      bd = d; best = nd;
    }
    return best;
  }

  /**
   * Two seconds of getting nowhere.  Twice we try to rejoin the graph at a
   * waypoint we can actually see and walk the route again from there.  The
   * third time we stop trying to get there at all and go and do something
   * else, which is what a person does when the way is shut.
   */
  function replanTo(n, h, now) {
    n.replan++;
    n.jam = 0;
    n.near = 1e9; n.nearAt = 0; n.lost = 0;
    n.side = n.side > 0 ? -1 : 1;        // that way did not work; try the other
    n.sideUntil = 0; n.avoidUntil = 0;
    if (n.replan <= 2 && n.destNode) {
      const nd = reachableNode(n);
      if (nd) {
        n.node = nd.id;
        const p = pathTo(n, { node: n.destNode });
        if (p) { n.path = p; n.pathIdx = 0; n.travelAt = now; return true; }
      }
    }
    n.replan = 0;
    claim(n, null);
    // Three attempts at the same spot.  The way is shut, and since it was a
    // drive that sent us there, decide() will simply send us straight back
    // unless the drive is let go of as well - which is how somebody ends up
    // spending an entire watch walking at a counter they are never going to
    // reach.  Take the edge off the need, drop the errand, do something else.
    const k = URGE_NEED[n.urge];
    if (k && n.need) n.need[k] = Math.min(n.need[k], LOW * 0.9);
    n.urge = '';
    goal(n, decide(n, h));
    return false;
  }

  function stepLogic(n, dt, h, now) {
    // A body keeps its last position and its dead pose, and nothing else in
    // here touches it again.  It stays claimable by the spot it died on so
    // nobody walks up and stands inside it.
    if (n.dead) return;
    // security.js takes the wheel while somebody is transmitting or shooting.
    // It drives position, yaw and pose itself; the walking brain would only
    // fight it for control and drag them off down a corridor mid-burst.
    if (n.combatUntil && now < n.combatUntil) {
      n.anim = n.combatAnim || 'aim';
      n.state = 'perform';
      n.chat = null; n.greet = null; n.beats = null;
      n.checkAt = now + 1.5;
      return;
    }
    // shift changes and shop hours land here, within five seconds
    if (now > n.checkAt) {
      n.checkAt = now + rnd(3.5, 6.5);
      // Drives move on the ship's clock rather than the frame's, and whatever
      // real time has passed since this person was last thought about is
      // converted and applied in one step.  A body at the far end of the
      // station is therefore exactly as hungry as one under the player's nose,
      // even though it is being updated a third as often.
      const scale = world.clock ? world.clock.scale : 24 / 1800;
      stepNeeds(n, Math.min(1.5, (now - (n.needAt || now)) * scale));
      n.needAt = now;
      const want = decide(n, h);
      // Somebody who is mid-meal does not get up because the clock has rolled
      // over into their leisure hour; they finish, and the perform branch below
      // re-plans when it runs out.  A watch starting, or an alarm, does move
      // them - those are the only two things that outrank sitting down.
      const urgent = ALARM || want === 'work' || want === 'post' || want === 'patrol';
      const settled = n.state === 'perform' && now < n.until && !urgent;
      // A journey is allowed to finish.  Re-planning somebody who is halfway
      // down a corridor turns them round, and with a station this size that
      // left most of the population permanently walking somewhere they never
      // arrived at.  The new plan is picked up the moment they get there.
      if (want !== n.act && !settled &&
          (n.away || n.state !== 'travel' || (ALARM && n.role === 'guard'))) {
        if (n.away) { n.away = false; const o = NAV.by[n.restNode] || NAV.nodes[0]; n.pos.copy(o.pos); n.node = o.id; }
        goal(n, want);
      }
    }
    if (n.away) return;

    if (n.state === 'travel' && now < n.pauseUntil) {
      // Stopped in the middle of the deck — either to look at something, or
      // because they ran into somebody.  A crowd that never pauses reads as
      // traffic; one that does reads as people.
      n.travelAt += dt;                 // a pause is not a stall
      if (n.chat) {
        if (n.chat.away || moving(n.chat) || !CHAT_OTHER[n.chat.anim]) {
          n.chat = null;
          n.pauseUntil = Math.min(n.pauseUntil, now + 0.7);   // trail off, then walk on
          n.anim = 'gaze';
        } else {
          n.anim = 'talk';
          n.targetYaw = Math.atan2(n.chat.pos.x - n.pos.x, n.chat.pos.z - n.pos.z);
        }
      } else {
        n.anim = 'gaze';
      }
    } else if (n.state === 'travel') {
      // the detour expires if they cannot get to them, or the other walks off
      if (n.greet && (now > n.greetUntil || n.greet.away || moving(n.greet) ||
        !CHAT_OTHER[n.greet.anim])) { n.greet = null; n.chat = null; }
      if (!n.greet) n.chat = null;      // whoever it was, we have moved on
      // next waypoint, or the spot itself once the path is spent
      const onLastLeg = !(n.path && n.pathIdx < n.path.length);
      n.finalLeg = onLastLeg && !n.greet;
      let tx, ty, tz, arriveR;
      if (n.greet) {
        tx = n.greet.pos.x; ty = n.greet.pos.y; tz = n.greet.pos.z; arriveR = 1.5;
      } else if (!onLastLeg) {
        const nd = NAV.by[n.path[n.pathIdx]];
        tx = nd.pos.x; ty = nd.pos.y; tz = nd.pos.z; arriveR = 0.62;
      } else {
        tx = n.dest.x; ty = n.dest.y; tz = n.dest.z; arriveR = 0.3;
      }
      const dx = tx - n.pos.x, dz = tz - n.pos.z;
      const d = Math.hypot(dx, dz);
      // Nobody walks the deck for two minutes.  If they are still going, they
      // are being shouldered off their own doorstep by the crowd around it —
      // let them have it.  Without this the four crew who share a hatch back
      // to Quarters push each other in a slow circle for ever.
      const gaveUp = now - n.travelAt > 110;
      if (d < arriveR || (gaveUp && onLastLeg && !n.greet)) {
        if (n.greet) {
          // Close enough now: stop, turn, and have the conversation.  The
          // other half of it matters more than this half - being walked up to
          // and then not acknowledged is exactly what made the old crowd read
          // as a screensaver.  So they turn back, they answer, and for as long
          // as it lasts neither of them is available to anybody else.
          const o = n.greet, dur = rnd(5.5, 12);
          n.pauseUntil = now + dur;
          n.anim = 'talk';
          n.chat = o;
          n.greet = null;
          n.targetYaw = Math.atan2(dx, dz);
          n.need.fun = Math.max(0, n.need.fun - 0.22);
          if (!o.away && !o.dead) {
            o.chat = n;
            o.chatAt = now + dur;                 // not looking round for anybody else
            o.targetYaw = Math.atan2(n.pos.x - o.pos.x, n.pos.z - o.pos.z);
            o.anim = 'talk';
            if (o.state === 'perform') {
              o.beatUntil = Math.max(o.beatUntil, now + dur);
              o.until = Math.max(o.until, now + dur + 2);
            } else {
              o.pauseUntil = Math.max(o.pauseUntil, now + dur);
            }
            if (o.need) o.need.fun = Math.max(0, o.need.fun - 0.22);
          }
          overheard(n, now);
        } else if (!onLastLeg) {
          n.node = n.path[n.pathIdx];
          n.pathIdx++;
          // back on the graph: the trouble getting here is behind us
          n.jam = 0; n.replan = 0; n.side = 0; n.sideUntil = 0;
          n.near = 1e9; n.nearAt = 0; n.lost = 0;
          // window, sign, someone they know — whatever it is, they stop for it
          if (rand() < 0.06) n.pauseUntil = now + rnd(1.8, 5.2);
        } else {
          // arrived
          n.finalLeg = false;
          if (n.goingAway) {
            n.away = true; n.hidden = false;
            n.until = now + 9999;
            return;
          }
          n.pos.set(n.dest.x, n.dest.y, n.dest.z);
          n.state = 'perform';
          n.targetYaw = n.spot ? n.spot.yaw : n.yaw;
          // Kestrel is two hundred metres end to end, so getting anywhere costs a
          // minute or more.  A stay that lasted less than the walk to it was the
          // whole reason the deck looked like a concourse at boarding time: at any
          // moment five people in six were in transit and nobody was ever sitting
          // down.  Journeys are long, so visits are longer.
          n.until = now + (n.act === 'patrol' ? rnd(6, 14) : rnd(70, 190));
          n.chatAt = now + rnd(1, 4);
          if (n.spot && n.spot.kind === 'shop') {
            n.hasBought = true;
            // money actually changes hands here, at the counter, not in the plan
            world.emit('npc:shop', { npc: n, tag: n.spot.tag });
          }
          // Reaching the shop is what answers the itch to spend, not the
          // receipt.  A sale zeroes the drive outright; a look at a shelf and
          // a decision not to bother still settles it for a while.  Without
          // this, everybody the till turned down - the broke, the keeper of
          // the stall itself, anyone whose errand ended at a bench outside -
          // kept the urge for ever and walked the deck with it.
          if (n.urge === 'shop' && n.need && n.need.buy > LOW * 0.9) {
            n.need.buy = LOW * 0.9;
            n.urge = '';
          }
          if (n.act === 'rest' || n.act === 'eat') n.hasBought = false;   // shopping put away
          startBeats(n, now);
          if (n.homeDoor && n.act === 'rest') n.homeDoor.target = 0;
        }
      } else if (gaveUp && !n.greet) {
        // Two minutes on the same errand.  Skipping to the end of the path is
        // what this used to do, and it is how people ended up walking out of
        // rooms through the wall.  Re-think it instead.
        replanTo(n, h, now);
        return;
      } else {
        // The jam counter below notices a body that has stopped moving.  It
        // does not notice one that is moving perfectly well and getting
        // nowhere: hit a corner the feelers cannot turn and a walker will orbit
        // it at full speed for ever, legs swinging, jam sitting at zero, never
        // arriving.  Half the deck was doing exactly that - permanently in
        // transit, which is why the place read as a railway station rather than
        // somewhere people live.  So watch the distance to the thing we are
        // walking at rather than the ground covered getting there.  Four
        // seconds without beating our own best is a route problem, not a
        // walking problem, and replanTo knows what to do about those.
        if (now > n.nearAt) {
          n.nearAt = now + 1;
          if (d < n.near - 0.45) { n.near = d; n.lost = 0; }
          else if (++n.lost >= 4) { replanTo(n, h, now); return; }
        }
        const inv = 1 / d;
        const step = Math.min(d, n.speed * dt);
        const wasX = n.pos.x, wasZ = n.pos.z;
        let mx = dx * inv, mz = dz * inv;
        // 0 - round the corner rather than pivot on it.  Inside two and a half
        //     metres the waypoint after this one starts pulling on the heading,
        //     so a body leans into the turn the way a person does instead of
        //     walking to a dot, stopping, and rotating on the spot.
        if (!onLastLeg && d < 2.5 && n.path[n.pathIdx + 1]) {
          const nx2 = NAV.by[n.path[n.pathIdx + 1]];
          if (nx2) {
            const ex = nx2.pos.x - n.pos.x, ez = nx2.pos.z - n.pos.z;
            const el = Math.hypot(ex, ez) || 1;
            const k = (1 - d / 2.5) * 0.55;
            mx += (ex / el) * k; mz += (ez / el) * k;
            const l0 = Math.hypot(mx, mz) || 1;
            mx /= l0; mz /= l0;
          }
        }
        // 1 - look ahead and go round it before we ever touch it
        feel(n, now, mx, mz);
        if (now < n.avoidUntil) {
          // blend, so the goal still pulls: a wide berth, not a right angle
          mx = mx * 0.42 + n.avoidX; mz = mz * 0.42 + n.avoidZ;
          const l = Math.hypot(mx, mz) || 1;
          mx /= l; mz /= l;
        }
        // 2 - having touched something, hold to one way past it.  Sliding on
        //     the contact normal alone lets a body oscillate in a corner; a
        //     committed tangent walks it out.
        if (now < n.sideUntil && !n.finalLeg && (n.wallX || n.wallZ)) {
          const tx = -n.wallZ * n.side, tz = n.wallX * n.side;
          mx = mx * 0.25 + tx; mz = mz * 0.25 + tz;
          const l = Math.hypot(mx, mz) || 1;
          mx /= l; mz /= l;
        }
        // steer along the face we are pressed against instead of into it
        if (n.wallX || n.wallZ) {
          const into = mx * n.wallX + mz * n.wallZ;
          if (into < 0) {
            mx -= n.wallX * into; mz -= n.wallZ * into;
            const l = Math.hypot(mx, mz);
            if (l > 1e-4) { mx /= l; mz /= l; } else { mx = dx * inv; mz = dz * inv; }
          }
        }
        n.pos.x += mx * step;
        n.pos.z += mz * step;
        // Face the way the feet are going, not the way the errand is.  This is
        // the whole difference between someone walking round a planter and
        // someone sliding sideways while staring through it.
        n.targetYaw = Math.atan2(mx, mz);
        n.anim = 'walk';
        // her own front door, opened as she reaches it
        if (n.homeDoor && n.act === 'rest') {
          const hd = n.homeDoor.pos;
          if ((hd.x - n.pos.x) ** 2 + (hd.z - n.pos.z) ** 2 < 12) n.homeDoor.target = 1;
        }
        if (openers.length < openerPool.length) {
          openers.push(openerPool[openers.length].copy(n.pos));
        }
        // did we just walk past somebody worth a word?
        if (now > n.chatAt) {
          n.chatAt = now + rnd(3, 7);
          if (!n.goingAway && rand() < 0.55) encounter(n, now);
        }
        // and back out of whatever that step walked into
        unstick(n);
        // Did that step actually go anywhere?  Everybody aboard starts the day
        // wedged into their own furniture — a bunk is against a wall, a stall
        // has a counter in front of it — and a body that is genuinely pinned
        // must never stay pinned.  After a second of getting nowhere the
        // collider is let go of for a moment so they can walk out of it.
        const gained = Math.hypot(n.pos.x - wasX, n.pos.z - wasZ);
        n.stride += gained * 4.4 / n.gait;
        if (gained < step * 0.35) {
          n.jam += dt;
          // Half a second of scraping: stop trying to push through it and
          // commit to a way round.  Whichever side the feelers last liked, or
          // failing that whichever side of the contact normal the goal is on.
          if (n.jam > 0.5 && now > n.sideUntil) {
            if (!n.side) {
              const cross = n.wallX * (dx * inv) - n.wallZ * (dz * inv);
              n.side = cross >= 0 ? 1 : -1;
            }
            n.sideUntil = now + 1.2;
            n.feelAt = 0;                 // and look again on the next frame
          }
          // Two seconds and still nowhere.  The route is wrong, not the body.
          if (n.jam > 2.0) { replanTo(n, h, now); return; }
        } else if (n.jam > 0) {
          n.jam = Math.max(0, n.jam - dt * 1.5);
        }
      }
      // vertical: follow the deck, so stairs and the terrace tread read right
      if (now > n.probeAt) {
        n.probeAt = now + 0.14;
        _v.set(n.pos.x, n.pos.y + 0.35, n.pos.z);
        world.collider.resolveSphere(_v, 0.40, res);
        if (res.grounded && Math.abs(res.groundY - n.pos.y) < 1.3) {
          n.pos.y += (res.groundY - n.pos.y) * Math.min(1, dt * 9);
        } else {
          n.pos.y += (ty - n.pos.y) * Math.min(1, dt * 3);
        }
      }
    } else if (now > n.until) {
      goal(n, decide(n, h));
    } else if (n.state === 'perform') {
      // Standing somewhere, working through what people do in a place like
      // this: one beat of the activity at a time, with a look round for
      // somebody to talk to in between.
      // A transaction interrupts whatever rhythm the place had; when it is
      // done the place picks its rhythm back up.
      if (n.payUntil) {
        if (now < n.payUntil) n.anim = n.payAnim;
        else { n.payUntil = 0; startBeats(n, now); }
      } else if (n.beats && now > n.beatUntil) { n.beatI++; beatNow(n, now); }
      if (now > n.chatAt) chatCheck(n, now);
      if (n.chat) {
        if (n.chat.away || n.chat.state === 'travel' || !CHATTY[n.anim] || !CHAT_OTHER[n.chat.anim]) {
          n.chat = null;
          n.targetYaw = n.spot ? n.spot.yaw : n.yaw;
        } else {
          n.targetYaw = Math.atan2(n.chat.pos.x - n.pos.x, n.chat.pos.z - n.pos.z);
        }
      }
    }

    // turn toward where we are going / what we are facing
    let dy = n.targetYaw - n.yaw;
    while (dy > Math.PI) dy -= 6.283185;
    while (dy < -Math.PI) dy += 6.283185;
    n.yaw += dy * Math.min(1, dt * 7);
  }

  function separate(dt) {
    // Only walkers push, and only against each other and the player: standing
    // NPCs are on claimed spots and should not drift off them.  Someone on the
    // last few steps to their own chair is exempt too — the push radius is
    // twice the arrival radius, so a crowded doorway would otherwise hold them
    // just outside their destination indefinitely.
    const eye = world.rig.position;
    for (let a = 0; a < pop.length; a++) {
      const na = pop[a];
      if (na.away || na.state !== 'travel' || na.finalLeg) continue;
      const pdx = na.pos.x - eye.x, pdz = na.pos.z - eye.z;
      const pd2 = pdx * pdx + pdz * pdz;
      if (pd2 < 0.72 && pd2 > 1e-5) {
        const f = (0.85 - Math.sqrt(pd2)) * 2.2 * dt;
        const inv = 1 / Math.sqrt(pd2);
        na.pos.x += pdx * inv * f; na.pos.z += pdz * inv * f;
      }
      for (let b = a + 1; b < pop.length; b++) {
        const nb = pop[b];
        if (nb.away) continue;
        const dx = na.pos.x - nb.pos.x, dz = na.pos.z - nb.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.36 || d2 < 1e-5) continue;
        if (Math.abs(na.pos.y - nb.pos.y) > 1.2) continue;
        const d = Math.sqrt(d2);
        const f = (0.6 - d) * 1.6 * dt / d;
        na.pos.x += dx * f; na.pos.z += dz * f;
        if (nb.state === 'travel' && !nb.finalLeg) { nb.pos.x -= dx * f; nb.pos.z -= dz * f; }
      }
    }
  }

  function poseFor(n, t) {
    clearPose();
    // In a conversation, people take turns.  The one with the lower index
    // leads; the other keeps their hands still and nods along until it is
    // their go.  Costs one comparison and turns two waving mannequins into a
    // pair of people having a chat.
    const turn = n.chat ? (n.i < n.chat.i ? 0 : 0.5) : undefined;
    switch (n.anim) {
      case 'walk': (n.role === 'guard' ? poseGuardWalk : poseWalk)(n, t); break;
      case 'guard': poseGuardIdle(n, t); if (n.chat) overlayGesture(n, t, 0.16, turn); break;
      case 'scan': poseGuardScan(n, t); break;
      case 'aim': poseGuardAim(n, t); break;
      case 'dead': poseDead(n, t); break;
      case 'grabbed': poseGrabbed(n, t); break;
      case 'killer': poseKiller(n, t); break;
      case 'falling': poseFalling(n, t); break;
      case 'sit': poseSit(n, t); if (n.chat) overlayGesture(n, t, 0.34, turn); break;
      case 'meal': poseSit(n, t); overlayHandToMouth(n, t); break;
      case 'lean': poseLean(n, t); if (n.chat) overlayGesture(n, t, 0.4, turn); break;
      case 'lie': poseLie(n, t); break;
      case 'gaze': poseStand(n, t); P.headYaw = Math.sin(t * 0.16 + n.seed) * 0.62; break;
      case 'work': poseStand(n, t); overlayGesture(n, t, 1.0); break;
      case 'browse':
        poseStand(n, t);
        overlayGesture(n, t, n.chat ? 0.42 : 0.55, turn);
        if (!n.chat) P.headPitch += 0.14;   // eyes on the goods, or on the seller
        break;
      default:
        poseStand(n, t);
        overlayGesture(n, t, 0.7, turn);
        // listening: a nod on the beat rather than an idle stare
        if (n.chat && ((t * 0.45 + turn) % 1) > 0.55) {
          P.headPitch += Math.sin(t * 2.1 + n.seed) * 0.055;
        }
        break;
    }
    if (n.anim !== 'meal') overlayCarry(n);
  }

  /**
   * The mimic, with the face partly off.  `morph` runs 0 (a clean copy of
   * whoever is being worn) to 1 (whatever this actually is), and every line
   * below is a lerp along it.
   *
   * It is a second copy of writeMatrices rather than a branch inside it on
   * purpose: ninety-six crew go through that function every frame and none
   * of them will ever grow a tail.  Making all of them pay for the one body
   * that might is the wrong trade.
   */
  function writeAlien(n, t) {
    const i = n.i, m = n.morph;
    bleedAvatar(m);
    const thin = 1 - 0.42 * m;
    // arms long enough that the hands hang past the knee with the elbow bent
    const uA = UARM * (1 + 1.05 * m), lA = LARM * (1 + 1.20 * m);
    const tG = THIGH * (1 + 0.34 * m), sG = SHIN * (1 + 0.40 * m);

    _e.set(P.pitch, n.yaw, 0);
    _root.makeRotationFromEuler(_e);
    _root.elements[12] = n.pos.x;
    _root.elements[13] = n.pos.y + P.lift + P.bob;
    _root.elements[14] = n.pos.z;

    joint(_pelvis, _root, 0, HIP_Y, 0, 0, 0, 0);
    joint(_torso, _root, 0, TORSO_Y, 0, P.torsoPitch, P.torsoYaw, P.torsoRoll);
    // the neck is the first thing to give: it comes out of the collar a
    // hand width further than a neck should, and forward
    joint(_head, _torso, 0, NECK_Y - TORSO_Y + 0.20 * m, 0.185 * m,
      P.headPitch, P.headYaw, 0);

    _sc.copy(_pelvis); mscale(_sc, 1 - 0.30 * m, 1 - 0.10 * m, 1 - 0.14 * m);
    parts.pelvis.setMatrixAt(i, _sc);
    // ribcage narrows and lengthens - a body built to fold, not to carry
    _sc.copy(_torso); mscale(_sc, 1 - 0.40 * m, 1 + 0.26 * m, 1 - 0.34 * m);
    parts.torso.setMatrixAt(i, _sc);
    // the skull is the tell: half the width, flattened, and drawn out into a
    // snout twice the length of the face it is pretending to be
    _sc.copy(_head); mscale(_sc, 1 - 0.50 * m, 1 - 0.28 * m, 1 + 1.30 * m);
    parts.head.setMatrixAt(i, _sc);
    _sc.copy(_head); mscale(_sc, 1, Math.max(0, 1 - m * 2.2), 1);
    parts.hair.setMatrixAt(i, _sc);      // hair does not survive the change

    for (let s = 0; s < 2; s++) {
      const sgn = s === 0 ? -1 : 1;
      const arm = P.arm[s];
      joint(_limbA, _torso, sgn * (SHOULDER_X + 0.028 * m), SHOULDER, 0, arm.p, 0, arm.r);
      joint(_limbB, _limbA, 0, -uA, 0, arm.e, 0, 0);
      _sc.copy(_limbA); mscale(_sc, thin, uA / UARM, thin);
      parts.upperArm.setMatrixAt(i * 2 + s, _sc);

      if (n.carry && s === n.carrySide) {
        const c = CARRY[n.carry];
        joint(_limbC, _limbB, 0, -lA - c[1] - 0.02, 0, 0, 0, 0);
        mscale(_limbC, c[0] * 2, c[1] * 2, c[2] * 2);
        parts.carry.setMatrixAt(i, _limbC);
      }

      _sc.copy(_limbB);
      if (n.blade > 1 && s === n.bladeSide) {
        const b = n.blade, w = 1 - (b - 1) * 0.21;
        mscale(_sc, w * thin, b * (lA / LARM), w * 0.8 * thin);
      } else {
        mscale(_sc, thin, lA / LARM, thin);
      }
      parts.lowerArm.setMatrixAt(i * 2 + s, _sc);

      // three fingers to a hand and not one of them folds
      for (let f = 0; f < 3; f++) {
        const cw = Math.sin(t * 1.9 + f * 1.1 + n.seed * 2) * 0.14 * m;
        joint(_limbC, _limbB, (f - 1) * 0.042, -lA, 0.012,
          0.20 + f * 0.06 + 0.55 * m + cw, 0, (f - 1) * 0.62 * m);
        mscale(_limbC, 1 + 0.40 * m, 0.30 + 1.55 * m, 1 + 0.40 * m);
        parts.claw.setMatrixAt(s * 3 + f, _limbC);
      }

      const l = P.leg[s];
      joint(_limbA, _pelvis, sgn * (HIP_X + 0.018 * m), 0, 0, l.p, 0, 0);
      joint(_limbB, _limbA, 0, -tG, 0, l.k, 0, 0);
      joint(_limbC, _limbB, 0, -sG, 0, l.a, 0, 0);
      _sc.copy(_limbA); mscale(_sc, thin, tG / THIGH, thin);
      parts.thigh.setMatrixAt(i * 2 + s, _sc);
      _sc.copy(_limbB); mscale(_sc, thin, sG / SHIN, thin);
      parts.shin.setMatrixAt(i * 2 + s, _sc);
      _sc.copy(_limbC); mscale(_sc, 1 - 0.34 * m, 1, 1 + 0.75 * m);
      parts.foot.setMatrixAt(i * 2 + s, _sc);
    }
    if (!n.carry) parts.carry.setMatrixAt(i, _zero);

    // ---- the jaw, which is four pieces and opens sideways
    const open = 0.26 + 0.62 * m + Math.sin(t * 2.4 + n.seed) * 0.05 * m;
    for (let k = 0; k < 4; k++) {
      const sgn = k < 2 ? -1 : 1, inner = (k % 2) === 0;
      joint(_sc, _head, sgn * (inner ? 0.050 : 0.094), 0.055, 0.098 + 0.185 * m,
        0.22 + (inner ? 0.12 : 0.38) * open, sgn * (inner ? 0.14 : 0.36) * open,
        sgn * open * (inner ? 0.45 : 0.95));
      mscale(_sc, m, m * (inner ? 0.95 : 1.45), m);
      parts.mandible.setMatrixAt(k, _sc);
    }

    // ---- two of the eyes are in roughly the right place
    for (let k = 0; k < 2; k++) {
      joint(_sc, _head, (k ? 1 : -1) * 0.052, 0.150, 0.055 - 0.02 * m,
        0, (k ? 1 : -1) * 0.30, (k ? 1 : -1) * 0.46);
      mscale(_sc, m * 1.25, m * 1.6, m);
      parts.eye.setMatrixAt(k, _sc);
    }

    // ---- the ridge down the back, tallest between the shoulders
    for (let k = 0; k < 8; k++) {
      const f = k / 7;
      joint(_sc, _torso, 0, 0.05 + f * 0.40, -0.105 - 0.02 * Math.sin(f * 3.1),
        -0.95 + f * 0.55, 0, Math.sin(t * 2.1 + k * 0.8) * 0.09 * m);
      mscale(_sc, m, m * (0.55 + 1.70 * Math.sin(0.35 + f * 2.4)), m);
      parts.spine.setMatrixAt(k, _sc);
    }

    // ---- and the thing it balances with, chained off the hips
    _sc.copy(_pelvis);
    for (let k = 0; k < 4; k++) {
      const sw = Math.sin(t * 1.85 - k * 0.75 + n.seed * 5) * 0.24 * m;
      joint(_sc2, _sc, 0, k === 0 ? 0.03 : 0, k === 0 ? -0.135 : -0.195,
        0.17 - k * 0.055, sw, 0);
      _sc.copy(_sc2);
      const tp = m * (1 - k * 0.16);
      mscale(_sc2, tp, tp, m);
      parts.tail.setMatrixAt(k, _sc2);
    }

    // borrowed armour does not stay on a body that is changing size
    zeroKit(AGI);
  }

  function hideAlien() {
    bleedAvatar(0);          // whatever is being worn goes back to its own colour
    for (const k of ALIEN_PARTS) {
      const mesh = parts[k];
      for (let q = 0; q < mesh.count; q++) mesh.setMatrixAt(q, _zero);
    }
  }

  function writeMatrices(n) {
    const i = n.i;
    // root: position, facing, and (for a sleeper) laid flat
    _e.set(P.pitch, n.yaw, 0);
    _root.makeRotationFromEuler(_e);
    _root.elements[12] = n.pos.x;
    _root.elements[13] = n.pos.y + P.lift + P.bob;
    _root.elements[14] = n.pos.z;

    joint(_pelvis, _root, 0, HIP_Y, 0, 0, 0, 0);
    joint(_torso, _root, 0, TORSO_Y, 0, P.torsoPitch, P.torsoYaw, P.torsoRoll);
    joint(_head, _torso, 0, NECK_Y - TORSO_Y, 0, P.headPitch, P.headYaw, 0);

    parts.pelvis.setMatrixAt(i, _pelvis);
    parts.torso.setMatrixAt(i, _torso);
    parts.head.setMatrixAt(i, _head);
    parts.hair.setMatrixAt(i, _head);

    for (let s = 0; s < 2; s++) {
      const sgn = s === 0 ? -1 : 1;
      const a = P.arm[s];
      joint(_limbA, _torso, sgn * SHOULDER_X, SHOULDER, 0, a.p, 0, a.r);
      joint(_limbB, _limbA, 0, -UARM, 0, a.e, 0, 0);
      parts.upperArm.setMatrixAt(i * 2 + s, _limbA);

      // anything being carried rides in the hand at the end of that forearm
      if (n.carry && s === n.carrySide) {
        const c = CARRY[n.carry];
        joint(_limbC, _limbB, 0, -LARM - c[1] - 0.02, 0, 0, 0, 0);
        _limbC.elements[0] *= c[0] * 2; _limbC.elements[1] *= c[0] * 2; _limbC.elements[2] *= c[0] * 2;
        _limbC.elements[4] *= c[1] * 2; _limbC.elements[5] *= c[1] * 2; _limbC.elements[6] *= c[1] * 2;
        _limbC.elements[8] *= c[2] * 2; _limbC.elements[9] *= c[2] * 2; _limbC.elements[10] *= c[2] * 2;
        parts.carry.setMatrixAt(i, _limbC);
      }

      // The forearm *is* the weapon.  A mimic strike runs the bone out past
      // the hand, and since that box is already anchored at the elbow and
      // grows along -Y, the whole transformation is one scale on the axis it
      // was built along, tapering the other two so it reads as an edge rather
      // than a plank.  Written after the carry joint on purpose: _limbB is the
      // parent of the hand and must not be stretched along with it.
      if (n.blade > 1 && s === n.bladeSide) {
        const b = n.blade, w = 1 - (b - 1) * 0.21;
        _limbB.elements[4] *= b; _limbB.elements[5] *= b; _limbB.elements[6] *= b;
        _limbB.elements[0] *= w; _limbB.elements[1] *= w; _limbB.elements[2] *= w;
        _limbB.elements[8] *= w * 0.8; _limbB.elements[9] *= w * 0.8; _limbB.elements[10] *= w * 0.8;
      }
      parts.lowerArm.setMatrixAt(i * 2 + s, _limbB);

      const l = P.leg[s];
      joint(_limbA, _pelvis, sgn * HIP_X, 0, 0, l.p, 0, 0);
      joint(_limbB, _limbA, 0, -THIGH, 0, l.k, 0, 0);
      joint(_limbC, _limbB, 0, -SHIN, 0, l.a, 0, 0);
      parts.thigh.setMatrixAt(i * 2 + s, _limbA);
      parts.shin.setMatrixAt(i * 2 + s, _limbB);
      parts.foot.setMatrixAt(i * 2 + s, _limbC);
    }
    if (!n.carry) parts.carry.setMatrixAt(i, _zero);

    // ---- Station Security kit, indexed by guard number
    if (n.gi === undefined) return;
    const g = n.gi;
    parts.helm.setMatrixAt(g, _head);
    parts.visor.setMatrixAt(g, _head);
    parts.plate.setMatrixAt(g, _torso);
    for (let s = 0; s < 2; s++) {
      const sgn = s === 0 ? -1 : 1;
      const a = P.arm[s];
      joint(_limbA, _torso, sgn * SHOULDER_X, SHOULDER, 0, a.p, 0, a.r);
      parts.pauldron.setMatrixAt(g * 2 + s, _limbA);
      const l = P.leg[s];
      joint(_limbA, _pelvis, sgn * HIP_X, 0, 0, l.p, 0, 0);
      joint(_limbB, _limbA, 0, -THIGH, 0, l.k, 0, 0);
      parts.greave.setMatrixAt(g * 2 + s, _limbB);
    }
    // the carbine hangs off the chest rather than the forearm, so it does not
    // inherit the swing the arms are procedurally given
    joint(_limbC, _torso, P.gun.x, P.gun.y, P.gun.z, P.gun.p, P.gun.w, P.gun.r);
    parts.gun.setMatrixAt(g, _limbC);
    parts.gunGlow.setMatrixAt(g, _limbC);
  }

  function hide(n) {
    const i = n.i;
    parts.pelvis.setMatrixAt(i, _zero);
    parts.torso.setMatrixAt(i, _zero);
    parts.head.setMatrixAt(i, _zero);
    parts.hair.setMatrixAt(i, _zero);
    parts.carry.setMatrixAt(i, _zero);
    for (let s = 0; s < 2; s++) {
      parts.upperArm.setMatrixAt(i * 2 + s, _zero);
      parts.lowerArm.setMatrixAt(i * 2 + s, _zero);
      parts.thigh.setMatrixAt(i * 2 + s, _zero);
      parts.shin.setMatrixAt(i * 2 + s, _zero);
      parts.foot.setMatrixAt(i * 2 + s, _zero);
    }
    if (n.gi !== undefined) {
      const g = n.gi;
      parts.helm.setMatrixAt(g, _zero);
      parts.visor.setMatrixAt(g, _zero);
      parts.plate.setMatrixAt(g, _zero);
      parts.gun.setMatrixAt(g, _zero);
      parts.gunGlow.setMatrixAt(g, _zero);
      for (let s = 0; s < 2; s++) {
        parts.pauldron.setMatrixAt(g * 2 + s, _zero);
        parts.greave.setMatrixAt(g * 2 + s, _zero);
      }
    }
    n.hidden = true;
  }

  /* ---------------------------------------------------------------- */
  /* the player's own body                                             */
  /* ---------------------------------------------------------------- */
  //
  // Everything above this line has been drawing ninety-six people and
  // carefully not drawing the one that matters.  The spare instance slot is
  // the mimic: same parts, same joints, same poseFor(), so anything the crew
  // can be seen doing you can be seen doing too — including standing behind
  // one of them with an arm across their throat.
  //
  // It is a plain object shaped like an NPC because that is all writeMatrices
  // has ever needed.  alien.js fills in pos/yaw/anim each frame and flips
  // `shown`; nothing else in the file knows or cares.
  //
  const avatar = {
    i: AVI, gi: undefined, seed: 0.5, name: 'you', role: 'alien',
    pos: new THREE.Vector3(), yaw: 0, targetYaw: 0,
    anim: 'stand', stride: 0, gait: 1, aimPitch: 0,
    handed: 1, lookAbout: 0.30, gest: 0,
    chat: null, greet: null, carry: null, carrySide: 1,
    blade: 0, bladeSide: 1, killKind: null, killU: 0, killPhase: 0,
    // 0 = a clean copy of whoever is being worn, 1 = the thing underneath.
    // alien.js drives this off cohesion; everything visual reads it here.
    morph: 0,
    shown: false, hidden: true,
  };

  // What you look like with nothing on: grey-green, hairless, wearing the
  // last thing it ate the shape of.  Deliberately wrong enough that anyone
  // who gets a clear look starts climbing the ladder in sense.js.
  const ALIEN_LOOK = {
    skin: '#5b6a72', hair: '#3a464e', coat: '#2b343b', pant: '#242c32',
    boot: '#1b2126', glove: '#6d7f86', bald: true,
  };

  const _ac = new THREE.Color();
  const _bc = new THREE.Color();

  // Under the borrowed skin: wet grey-green, darker at the extremities, the
  // colour of something that has never been in a lit room on purpose.
  const RAW_LOOK = {
    skin: '#47564f', hair: '#2a3431', coat: '#232e2c', pant: '#1c2523',
    boot: '#141a19', glove: '#6d7f74',
  };
  let _worn = null;          // the palette currently being copied, or null
  let _bled = -1;            // last morph step painted; this is not a per-frame job
  function paint(mesh, idx, hex) {
    _ac.set(hex);
    mesh.instanceColor.setXYZ(idx, _ac.r, _ac.g, _ac.b);
    mesh.instanceColor.needsUpdate = true;
  }

  function zeroKit(g) {
    parts.helm.setMatrixAt(g, _zero);
    parts.visor.setMatrixAt(g, _zero);
    parts.plate.setMatrixAt(g, _zero);
    parts.gun.setMatrixAt(g, _zero);
    parts.gunGlow.setMatrixAt(g, _zero);
    for (let s = 0; s < 2; s++) {
      parts.pauldron.setMatrixAt(g * 2 + s, _zero);
      parts.greave.setMatrixAt(g * 2 + s, _zero);
    }
  }

  /**
   * Repaint the spare body as whoever you are currently being.  Pass an NPC
   * (or a stored genome — same fields) to wear it, or nothing to go back to
   * yourself.  The armour only shows if the shape came with a uniform.
   */
  /**
   * Drain the avatar palette from the worn person toward the raw body.  Driven
   * off the draw path with the current morph, quantised to sixteenths so a
   * stable shape does not repaint sixteen instance colours every frame.
   */
  function bleedAvatar(m) {
    const q = Math.round(Math.max(0, Math.min(1, m)) * 16) / 16;
    if (q === _bled) return;
    _bled = q;
    const L = _worn || ALIEN_LOOK;
    const mix = (mesh, idx, from, to) => {
      _ac.set(from); _bc.set(to); _ac.lerp(_bc, q);
      mesh.instanceColor.setXYZ(idx, _ac.r, _ac.g, _ac.b);
      mesh.instanceColor.needsUpdate = true;
    };
    mix(parts.head, AVI, L.skin, RAW_LOOK.skin);
    mix(parts.hair, AVI, L.bald ? L.skin : L.hair, RAW_LOOK.hair);
    mix(parts.torso, AVI, L.coat, RAW_LOOK.coat);
    mix(parts.pelvis, AVI, L.pant, RAW_LOOK.pant);
    for (let s = 0; s < 2; s++) {
      mix(parts.upperArm, AVI * 2 + s, L.coat, RAW_LOOK.coat);
      mix(parts.lowerArm, AVI * 2 + s, L.glove || L.skin, RAW_LOOK.glove);
      mix(parts.thigh, AVI * 2 + s, L.pant, RAW_LOOK.pant);
      mix(parts.shin, AVI * 2 + s, L.pant, RAW_LOOK.pant);
      mix(parts.foot, AVI * 2 + s, L.boot, RAW_LOOK.boot);
    }
  }

  function setAvatarLook(src) {
    const L = src || ALIEN_LOOK;
    _worn = src || null;
    _bled = -1;              // a new face has to be painted before it can drain
    paint(parts.head, AVI, L.skin);
    paint(parts.hair, AVI, L.bald ? L.skin : L.hair);
    paint(parts.torso, AVI, L.coat);
    paint(parts.pelvis, AVI, L.pant);
    for (let s = 0; s < 2; s++) {
      paint(parts.upperArm, AVI * 2 + s, L.coat);
      paint(parts.lowerArm, AVI * 2 + s, L.glove || L.skin);
      paint(parts.thigh, AVI * 2 + s, L.pant);
      paint(parts.shin, AVI * 2 + s, L.pant);
      paint(parts.foot, AVI * 2 + s, L.boot);
    }
    if (L.role === 'guard') {
      avatar.gi = AGI;
      paint(parts.helm, AGI, L.armour || '#3b434b');
      paint(parts.plate, AGI, L.armour || '#3b434b');
      paint(parts.visor, AGI, L.visorC || '#7fd8ff');
      paint(parts.gun, AGI, '#23282f');
      paint(parts.gunGlow, AGI, L.visorC || '#7fd8ff');
      for (let s = 0; s < 2; s++) {
        paint(parts.pauldron, AGI * 2 + s, L.trimC || '#6d7a86');
        paint(parts.greave, AGI * 2 + s, L.armour || '#3b434b');
      }
    } else {
      avatar.gi = undefined;
      zeroKit(AGI);
    }
  }
  setAvatarLook(null);
  hide(avatar);
  zeroKit(AGI);

  // first frame: place everyone on their opening move
  const h0 = world.clock ? world.clock.h : 12;
  for (const n of pop) goal(n, decide(n, h0));

  world.onUpdate((dt, t) => {
    if (world.paused) return;
    frame++;
    const h = world.clock ? world.clock.h : 12;
    const now = t;
    ALARM = !!world.flags.alarm;
    const eye = world.rig.position;
    openers.length = 0;
    let dirty = false;

    separate(dt);

    for (let i = 0; i < pop.length; i++) {
      const n = pop[i];
      stepLogic(n, dt, h, now);

      if (n.away) { if (!n.hidden) { hide(n); dirty = true; } continue; }

      const dx = n.pos.x - eye.x, dy = n.pos.y - eye.y, dz = n.pos.z - eye.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      // beyond 80 m a 1.8 m body is a couple of pixels; drop it entirely
      if (d2 > 6400) { if (!n.hidden) { hide(n); dirty = true; } continue; }
      // 30..80 m: animate at a third of the rate, staggered so the cost is flat
      if (d2 > 900 && !n.hidden && (frame + i) % 3 !== 0) continue;

      n.hidden = false;
      n.anchor.position.set(n.pos.x, n.pos.y + 1.3, n.pos.z);
      poseFor(n, t);
      writeMatrices(n);
      dirty = true;
    }

    // and you, last, so the mimic is written after the crowd it is hiding in
    if (avatar.shown) {
      avatar.hidden = false;
      poseFor(avatar, t);
      if (avatar.morph > 0.002) {
        poseAlien(avatar, t);
        writeAlien(avatar, t);
      } else {
        writeMatrices(avatar);
        hideAlien();
        if (avatar.gi === undefined) zeroKit(AGI);
      }
      dirty = true;
    } else if (!avatar.hidden) {
      hide(avatar);
      zeroKit(AGI);
      hideAlien();
      dirty = true;
    }

    if (dirty) {
      for (const k of PARTS) parts[k].instanceMatrix.needsUpdate = true;
      for (const k of ALIEN_PARTS) parts[k].instanceMatrix.needsUpdate = true;
    }
  });

  /* ---------------------------------------------------------------- */
  /* 5b — the handle the mimic reaches the population through          */
  /* ---------------------------------------------------------------- */
  //
  // alien.js does the looking and the deciding; everything that actually
  // changes a person is done here, where the internals live.

  /** Closest waypoint to an arbitrary point on the deck. */
  function nearestNode(pos) {
    let best = NAV.nodes[0], bd = Infinity;
    for (const nd of NAV.nodes) {
      const dx = nd.pos.x - pos.x, dy = nd.pos.y - pos.y, dz = nd.pos.z - pos.z;
      const d = dx * dx + dz * dz + dy * dy * 4;      // decks count double
      if (d < bd) { bd = d; best = nd; }
    }
    return best;
  }

  const NPCAPI = {
    pop, parts, NAV, nearestNode,
    avatar, setAvatarLook, ALIEN_LOOK,

    /** Somebody has just died where they stood. */
    kill(n, opts) {
      if (!n || n.dead) return false;
      const o = opts || {};
      n.dead = true;
      n.deadAt = world.time;
      n.deadRoll = (rand() - 0.5) * 1.4;
      n.anim = 'dead';
      n.state = 'perform';
      n.until = Infinity;
      n.beats = null; n.chat = null; n.greet = null;
      n.alerted = false; n.sus = 0;
      n.carry = null;
      claim(n, null);                       // the stool is free again
      refreshCarry(n);
      n.found = false;                      // nobody has seen it yet
      world.emit('npc:killed', { npc: n, quiet: !!o.quiet });
      return true;
    },

    /** The body is gone — chute, container, airlock, whatever it was. */
    dispose(n) {
      if (!n) return false;
      n.dead = true; n.disposed = true;
      n.away = true; n.hidden = false;      // hide() runs on the next frame
      n.until = Infinity;
      world.emit('npc:disposed', n);
      return true;
    },

    /** Raise somebody's private suspicion, and point it at a place. */
    spook(n, pos, amount) {
      if (!n || n.dead || n.away) return;
      n.sus = Math.min(2.2, (n.sus || 0) + amount);
      if (pos) { n.lastSeen = n.lastSeen || new THREE.Vector3(); n.lastSeen.copy(pos); n.seenAt = world.time; }
      if (n.role === 'guard') n.alerted = n.sus > 0.7;
    },

    /** Send a guard to stand over a place and look at it. */
    divert(n, pos, hold) {
      if (!n || n.dead || n.away || n.role !== 'guard') return false;
      const nd = nearestNode(pos);
      const spot = {
        kind: 'investigate', tag: 'alarm', taken: null, node: nd.id,
        pos: new THREE.Vector3(pos.x, pos.y, pos.z),
        yaw: Math.atan2(pos.x - nd.pos.x, pos.z - nd.pos.z),
      };
      n.act = 'investigate';
      n.alerted = true;
      claim(n, spot);
      const path = pathTo(n, spot);
      if (path === null) { claim(n, null); return false; }
      n.path = path; n.pathIdx = 0;
      n.dest = spot.pos;
      n.state = 'travel'; n.travelAt = world.time;
      n.goingAway = false;
      n.beats = null; n.chat = null; n.greet = null;
      n.pauseUntil = 0;
      n.until = world.time + (hold || 25);
      n.checkAt = world.time + (hold || 25);   // do not re-plan out of it
      refreshCarry(n);
      return true;
    },

    /**
     * Send *anybody* over to stand in front of a place and look at it.
     *
     * divert() above is the guard version and refuses everyone else, which is
     * why a shopkeeper who thought you were wrong could only ever stand there
     * thinking it.  This is the same manoeuvre without the uniform: the one
     * behaviour that turns being noticed into something that happens *to* you
     * rather than something that quietly ticks up in a number you cannot see.
     *
     * They stop a couple of metres short rather than walking into you, and a
     * second call while they are already on their way just re-aims the walk
     * instead of re-planning it, so backing away drags them along behind you.
     */
    approach(n, pos, hold) {
      if (!n || n.dead || n.away || n.disposed) return false;
      const now = world.time;
      if (n.combatUntil && now < n.combatUntil) return false;   // security.js has the wheel

      const dx = pos.x - n.pos.x, dz = pos.z - n.pos.z;
      const d = Math.sqrt(dx * dx + dz * dz) || 0.001;
      const STOP = 2.3;
      const face = Math.atan2(dx, dz);

      // Close enough already: no walk, just square up.  Somebody crossing the
      // last two metres to stand nose to nose reads as an assault, not a
      // question.
      if (d < STOP + 1.0) {
        n.targetYaw = face;
        n.pauseUntil = now + Math.min(4.5, hold || 4.5);
        n.chat = null; n.greet = null; n.beats = null;
        if (n.state !== 'travel') n.anim = 'scan';
        return true;
      }

      const tx = pos.x - (dx / d) * STOP, tz = pos.z - (dz / d) * STOP;

      // Already walking it — re-aim, do not re-plan.
      if (n.act === 'confront' && n.dest && n.state === 'travel') {
        n.dest.set(tx, n.dest.y, tz);
        n.until = now + (hold || 15);
        n.checkAt = n.until;
        n.pauseUntil = 0;
        return true;
      }

      const nd = nearestNode({ x: tx, y: pos.y, z: tz });
      const spot = {
        kind: 'confront', tag: 'look', taken: null, node: nd.id,
        pos: new THREE.Vector3(tx, pos.y, tz),
        yaw: face,
      };
      const path = pathTo(n, spot);
      if (path === null) return false;          // no route: they stay put and stare

      n.act = 'confront';
      claim(n, spot);
      n.path = path; n.pathIdx = 0;
      n.dest = spot.pos;
      n.state = 'travel'; n.travelAt = now;
      n.goingAway = false;
      n.beats = null; n.chat = null; n.greet = null;
      n.pauseUntil = 0;
      n.until = now + (hold || 15);
      n.checkAt = n.until;                      // do not re-plan out of it mid-walk
      refreshCarry(n);
      return true;
    },

    /** Everyone within r metres, alive, on deck. */
    near(pos, r, out) {
      const a = out || [];
      a.length = 0;
      const r2 = r * r;
      for (const n of pop) {
        if (n.away || n.disposed) continue;
        const dx = n.pos.x - pos.x, dy = n.pos.y - pos.y, dz = n.pos.z - pos.z;
        if (dx * dx + dy * dy + dz * dz <= r2) a.push(n);
      }
      return a;
    },

    /** The nearest guards, for a converge. */
    guardsNear(pos, r) {
      const a = [];
      for (const n of pop) {
        if (n.role !== 'guard' || n.away || n.dead) continue;
        if (n.pos.distanceTo(pos) <= r) a.push(n);
      }
      a.sort((x, y) => x.pos.distanceToSquared(pos) - y.pos.distanceToSquared(pos));
      return a;
    },
  };

  world.npcs = pop;
  world.npcParts = parts;
  world.npcApi = NPCAPI;
  return pop;
}

/* ------------------------------------------------------------------ */
/* 6 — something to say                                                */
/* ------------------------------------------------------------------ */

const SAY = {
  work: [
    'Take your time. I have been here since the second watch.',
    'If it is not on the shelf I can have it up from stores by tomorrow.',
    'Mind the step. Everybody forgets the step.',
    'You are the third person to ask me that today.',
  ],
  browse: [
    'I am only looking. I am always only looking.',
    'Do you think this is worth what they are asking?',
    'I came in for one thing. That was forty minutes ago.',
  ],
  sit: [
    'Best bench on the deck. Do not tell anybody.',
    'I sit here and I let the day go past. That is the whole trick.',
    'Quiet, isn’t it. Give it an hour.',
  ],
  meal: [
    'The soup is the same soup it has always been. That is a compliment.',
    'Vetla will not tell anyone what is in it. I have stopped asking.',
    'Sit if you like. Nobody owns the table.',
  ],
  lean: [
    'You can watch the whole Concourse from here.',
    'I know every face down there. Most of them I even like.',
    'Somebody dropped a crate off this rail once. Only once.',
  ],
  gaze: [
    'That thing out there does not move and it never will. Still get up to look.',
    'The light off the ring at this hour — worth the walk.',
    'You can see the belt turning if you hold still long enough.',
  ],
  lie: ['…', 'Mm. Later.'],
  talk: [
    'You are new. Everyone is new for about a month.',
    'Ceiling comes down at eighteen. Best hour on the station.',
    'We keep our own clock up here. The star out there is no use to anybody.',
    'They say Deck Three is quieter. They are lying.',
  ],
  walk: [
    'Can’t stop — I am already late.',
    'Second bell already? Right.',
  ],
};

const SAY_NIGHT = [
  'Quiet hours. Keep it down through the gallery, would you.',
  'Third watch. Half the deck is asleep and the other half wishes it were.',
  'Signs are the only thing lit now. I prefer it.',
];

function lineFor(n, world) {
  const h = world.clock ? world.clock.h : 12;
  if ((h >= 22 || h < 6) && Math.random() < 0.5) {
    return SAY_NIGHT[Math.floor(Math.random() * SAY_NIGHT.length)];
  }
  const pool = SAY[n.anim] || SAY.talk;
  return pool[Math.floor(Math.random() * pool.length)];
}
