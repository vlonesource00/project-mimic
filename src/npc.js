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

function buildBody(count) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.03 });
  const mk = (geo, n) => {
    const m = new THREE.InstancedMesh(geo, mat, n);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    m.frustumCulled = false;      // instances are spread over 200 m; the
    m.castShadow = false;         // geometry bound would cull the lot
    m.userData.npcPart = true;
    return m;
  };
  return {
    mat,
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
  };
}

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
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);

function joint(out, parent, ox, oy, oz, rx, ry, rz) {
  _e.set(rx, ry, rz);
  _m.makeRotationFromEuler(_e);
  _m.elements[12] = ox; _m.elements[13] = oy; _m.elements[14] = oz;
  out.multiplyMatrices(parent, _m);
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
};

function clearPose() {
  P.lift = 0; P.pitch = 0; P.bob = 0;
  P.torsoPitch = 0; P.torsoYaw = 0; P.torsoRoll = 0;
  P.headYaw = 0; P.headPitch = 0;
  for (let s = 0; s < 2; s++) {
    P.arm[s].p = 0; P.arm[s].r = 0; P.arm[s].e = 0;
    P.leg[s].p = 0; P.leg[s].k = 0; P.leg[s].a = 0;
  }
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
  eat: ['eat', 'home_eat'],
  drink: ['drink', 'eat'],
  social: ['social', 'sit', 'home_sit'],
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
  // visitor
  if (h >= 8 && h < 11.5) return 'leisure';
  if (h >= 11.5 && h < 12.6) return 'eat';
  if (h >= 12.6 && h < 18) return 'leisure';
  if (h >= 18 && h < 20) return 'drink';
  if (h >= 20 && h < 22.5) return 'leisure';
  return 'rest';
}

/* ------------------------------------------------------------------ */
/* 5 — build                                                           */
/* ------------------------------------------------------------------ */

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export function buildNPCs(world, count = 44) {
  const civic = world.civic;
  if (!civic) return null;
  const SPOTS = civic.spots, NAV = civic.nav;

  const byKind = {};
  for (const s of SPOTS) (byKind[s.kind] || (byKind[s.kind] = [])).push(s);
  const kindOf = k => byKind[k] || [];

  const parts = buildBody(count);
  const group = new THREE.Group();
  group.name = 'npcs';
  for (const k of ['head', 'hair', 'torso', 'pelvis', 'upperArm', 'lowerArm', 'thigh', 'shin', 'foot', 'carry']) {
    group.add(parts[k]);
  }
  world.station.add(group);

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

  const doors = civic.doors || [];
  const pop = [];
  let wi = 0, pi = 0, si = 0;

  const makeName = () => `${pick(FIRST)} ${pick(LAST)}`;

  const roles = [];
  for (let i = 0; i < 12; i++) roles.push('resident');
  for (let i = 0; i < 14; i++) roles.push('shopkeep');
  for (let i = 0; i < 14; i++) roles.push('crew');
  while (roles.length < count) roles.push('visitor');
  roles.length = count;

  for (let i = 0; i < count; i++) {
    const role = roles[i];
    const crew = role === 'crew';
    const n = {
      i, role,
      name: makeName(),
      seed: rand() * 6.283,
      gait: rnd(0.86, 1.14),
      speed: rnd(1.05, 1.5),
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
      chat: null, chatAt: 0, pauseUntil: 0, greet: null, greetUntil: 0,
      // wall contact: the last push-out direction, how long we have been
      // getting nowhere, and the grace window that frees a pinned body
      wallX: 0, wallZ: 0, jam: 0, ghost: false,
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
    } else if (crew) {
      n.job = postSpots[pi++ % postSpots.length];
      if (n.job) n.job.taken = n;
      n.shiftStart = [7, 7, 7, 7, 7, 7, 15, 15, 15, 15, 23, 23, 23, 23][pi % 14];
      n.offNode = 'quarters';
    } else {
      n.offNode = 'link_e';
    }
    n.title = n.job ? (JOB_TITLE[n.job.tag] || (n.job.tag.startsWith('stall') ? 'stallholder' : 'trader'))
      : (role === 'crew' ? 'crew' : role === 'visitor' ? 'passing through' : 'resident');

    // start everyone parked on a plausible node so the first path is short
    const seedSpot = n.job || n.home || pick(kindOf('idle').concat(kindOf('sit')));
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
      setC(parts.lowerArm, i * 2 + s, n.skin);
      setC(parts.thigh, i * 2 + s, n.pant);
      setC(parts.shin, i * 2 + s, n.pant);
      setC(parts.foot, i * 2 + s, n.boot);
    }
  }
  for (const k of ['head', 'hair', 'torso', 'pelvis', 'upperArm', 'lowerArm', 'thigh', 'shin', 'foot', 'carry']) {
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
    let likedN = 0, anyN = 0, nearN = 0;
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
        // reservoir sample, so we do not always send everyone to the same bench
        if (liked) { likedN++; if (rand() < 1 / likedN) bestLiked = s; }
        anyN++; if (rand() < 1 / anyN) bestAny = s;
        if (near) {
          for (let q = 0; q < near.length; q++) {
            const p = near[q];
            if (Math.abs(p.y - s.pos.y) > 1.2) continue;
            const dx = p.x - s.pos.x, dz = p.z - s.pos.z;
            if (dx * dx + dz * dz > 9) continue;          // within 3 m of somebody
            nearN++; if (rand() < 1 / nearN) bestNear = s;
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
      n.wallX = n.wallZ = 0; n.jam = 0; n.ghost = false;
      refreshCarry(n);
      return;
    }
    n.goingAway = false;
    claim(n, s);
    if (!s) {
      n.state = 'perform'; n.until = world.time + rnd(8, 20);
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
  const CHATTY = { talk: 1, lean: 1, sit: 1, gaze: 1, browse: 1 };
  const CHAT_OTHER = { talk: 1, lean: 1, sit: 1, gaze: 1, work: 1, browse: 1, meal: 1 };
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
    if (n.finalLeg || n.ghost) { n.wallX = n.wallZ = 0; return; }
    _v.set(n.pos.x, n.pos.y + WALL_Y, n.pos.z);
    world.collider.resolveSphere(_v, WALL_R, res);
    const px = _v.x - n.pos.x, pz = _v.z - n.pos.z;
    const pl = Math.hypot(px, pz);
    if (pl < 1e-5) { n.wallX = n.wallZ = 0; return; }
    n.pos.x = _v.x;
    n.pos.z = _v.z;
    n.wallX = px / pl; n.wallZ = pz / pl;
  }

  function stepLogic(n, dt, h, now) {
    // shift changes and shop hours land here, within five seconds
    if (now > n.checkAt) {
      n.checkAt = now + rnd(3.5, 6.5);
      const want = planAct(n, h);
      if (want !== n.act) {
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
          // close enough now — stop, turn to them, and have the conversation
          n.pauseUntil = now + rnd(5, 11);
          n.anim = 'talk';
          n.greet = null;
          n.targetYaw = Math.atan2(dx, dz);
        } else if (!onLastLeg) {
          n.node = n.path[n.pathIdx];
          n.pathIdx++;
          n.ghost = false; n.jam = 0;   // back on the graph, back on the hook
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
          n.until = now + rnd(24, 74);
          n.chatAt = now + rnd(1, 4);
          if (n.spot && n.spot.kind === 'shop') n.hasBought = true;
          if (n.act === 'rest' || n.act === 'eat') n.hasBought = false;   // shopping put away
          startBeats(n, now);
          if (n.homeDoor && n.act === 'rest') n.homeDoor.target = 0;
        }
      } else if (gaveUp && !n.greet) {
        // stalled mid-route: skip to the end of the path rather than trudge
        n.pathIdx = n.path ? n.path.length : 0;
      } else {
        const inv = 1 / d;
        const step = Math.min(d, n.speed * dt);
        const wasX = n.pos.x, wasZ = n.pos.z;
        let mx = dx * inv, mz = dz * inv;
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
        n.targetYaw = Math.atan2(dx, dz);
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
          // Pinned.  Let the collider go until the next waypoint is reached —
          // the routes between waypoints were checked against the geometry at
          // boot, so getting back onto one is getting back onto clear deck.
          if (n.jam > 0.6) { n.ghost = true; n.jam = 0; n.wallX = n.wallZ = 0; }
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
      goal(n, planAct(n, h));
    } else if (n.state === 'perform') {
      // Standing somewhere, working through what people do in a place like
      // this: one beat of the activity at a time, with a look round for
      // somebody to talk to in between.
      if (n.beats && now > n.beatUntil) { n.beatI++; beatNow(n, now); }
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
      case 'walk': poseWalk(n, t); break;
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
      parts.lowerArm.setMatrixAt(i * 2 + s, _limbB);

      // anything being carried rides in the hand at the end of that forearm
      if (n.carry && s === n.carrySide) {
        const c = CARRY[n.carry];
        joint(_limbC, _limbB, 0, -LARM - c[1] - 0.02, 0, 0, 0, 0);
        _limbC.elements[0] *= c[0] * 2; _limbC.elements[1] *= c[0] * 2; _limbC.elements[2] *= c[0] * 2;
        _limbC.elements[4] *= c[1] * 2; _limbC.elements[5] *= c[1] * 2; _limbC.elements[6] *= c[1] * 2;
        _limbC.elements[8] *= c[2] * 2; _limbC.elements[9] *= c[2] * 2; _limbC.elements[10] *= c[2] * 2;
        parts.carry.setMatrixAt(i, _limbC);
      }

      const l = P.leg[s];
      joint(_limbA, _pelvis, sgn * HIP_X, 0, 0, l.p, 0, 0);
      joint(_limbB, _limbA, 0, -THIGH, 0, l.k, 0, 0);
      joint(_limbC, _limbB, 0, -SHIN, 0, l.a, 0, 0);
      parts.thigh.setMatrixAt(i * 2 + s, _limbA);
      parts.shin.setMatrixAt(i * 2 + s, _limbB);
      parts.foot.setMatrixAt(i * 2 + s, _limbC);
    }
    if (!n.carry) parts.carry.setMatrixAt(i, _zero);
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
    n.hidden = true;
  }

  // first frame: place everyone on their opening move
  const h0 = world.clock ? world.clock.h : 12;
  for (const n of pop) goal(n, planAct(n, h0));

  world.onUpdate((dt, t) => {
    if (world.paused) return;
    frame++;
    const h = world.clock ? world.clock.h : 12;
    const now = t;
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

    if (dirty) {
      parts.head.instanceMatrix.needsUpdate = true;
      parts.hair.instanceMatrix.needsUpdate = true;
      parts.torso.instanceMatrix.needsUpdate = true;
      parts.pelvis.instanceMatrix.needsUpdate = true;
      parts.upperArm.instanceMatrix.needsUpdate = true;
      parts.lowerArm.instanceMatrix.needsUpdate = true;
      parts.thigh.instanceMatrix.needsUpdate = true;
      parts.shin.instanceMatrix.needsUpdate = true;
      parts.foot.instanceMatrix.needsUpdate = true;
      parts.carry.instanceMatrix.needsUpdate = true;
    }
  });

  world.npcs = pop;
  world.npcParts = parts;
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
