// sense.js — what a person on this station can actually see, and what they
// make of it.
//
// Everything that decides "have I been spotted" used to live in two places
// that disagreed with each other: alien.js ran a cone test and a single
// line of sight from one pair of ankles to another, and security.js ran a
// second, different one for bodies.  Feet-to-feet is why a waist-high rail
// hid you completely and a crate you were crouched behind hid you not at all.
//
// This module is the one answer to that question.  Three ideas in it:
//
//   LIGHT     the deck is not uniformly bright.  A room either has windows
//             (and so tracks the day) or it has lamps (and so tracks the
//             reactor), and a dozen hand-placed pockets — the back of the
//             cargo stacks, the server aisles, the engine gantries — are
//             darker than the room they are in.  That is where you go.
//
//   ACUITY    eyes are not a cone with a boolean at the edge.  Inside about
//             thirty degrees a person reads your face; out to eighty they
//             have movement and a silhouette and nothing else.  So the same
//             glance is worth five times as much head-on as it is sideways.
//
//   COVER     a body is not a point.  Four samples — head, chest and a
//             shoulder either side — are traced separately, and what comes
//             back is the fraction of you that is showing.  Half a metre of
//             crate is now worth exactly what half a metre of crate is worth.
//
// On top of that sits the awareness ladder, which is the part the player
// actually reads off other people's behaviour: CALM, CURIOUS, SUSPECT,
// ALARM, HOSTILE.  It has hysteresis on purpose — coming back down takes
// more than dipping under the line you came up through.
//
import * as THREE from 'three';
import { ROOMS } from './interior.js';

/* ------------------------------------------------------------------ */
/* the awareness ladder                                                */
/* ------------------------------------------------------------------ */

export const AW = { CALM: 0, CURIOUS: 1, SUSPECT: 2, ALARM: 3, HOSTILE: 4 };
export const AW_NAME = ['calm', 'curious', 'suspect', 'alarm', 'hostile'];

// Suspicion needed to climb into each rung, and the lower figure you have to
// fall back through to leave it.  The gap is what stops somebody flickering
// between "hm" and "hey" while you stand still at the threshold.
const RISE = [0, 0.35, 0.70, 1.00, 1.55];
const FALL = [0, 0.22, 0.52, 0.80, 1.30];

/* ------------------------------------------------------------------ */
/* the light                                                           */
/* ------------------------------------------------------------------ */

// Which rooms have enough hull glass that the day cycle reaches the floor.
// Everywhere else is lit by fixtures, and fixtures are on the reactor.
const WINDOWED = {
  HUB: 0.55, LOUNGE: 0.85, BRIDGE: 0.70, N_HALL: 0.35, S_HALL: 0.35,
  HYDRO: 0.60, QUARTERS: 0.30,
};

// Baseline brightness of each room with the power on and the sun out.
const ROOM_LIGHT = {
  HUB: 1.00, LOUNGE: 0.92, BRIDGE: 0.86, MED: 0.95, SERVER: 0.62,
  AIRLOCK: 0.70, WORKSHOP: 0.74, N_HALL: 0.82, S_HALL: 0.82,
  HYDRO: 0.88, QUARTERS: 0.72, ENGINE: 0.58, CARGO: 0.60,
  W_COR: 0.76, E_COR: 0.76, N_COR: 0.76, S_COR: 0.76,
};

// Pockets that are darker than the room they sit in.  These are the places
// worth learning: behind the container stacks, down the cold aisles of the
// server farm, under the engine gantries, the alcove by the outer hatch.
// `cut` is what is left of the room's light inside the box.
const SHADOWS = [
  { x0: 20, x1: 36, z0: -76, z1: -61, y0: -2, y1: 9, cut: 0.42 },   // cargo, behind the stacks
  { x0: -2, x1: 10, z0: -76, z1: -68, y0: -2, y1: 9, cut: 0.50 },   // cargo, the far corner
  { x0: -36, x1: -25, z0: -76, z1: -57, y0: -2, y1: 11, cut: 0.40 }, // engine, under the gantries
  { x0: -12, x1: -2, z0: -76, z1: -68, y0: -2, y1: 11, cut: 0.48 },  // engine, the coolant walk
  { x0: 3, x1: 32, z0: 27, z1: 34, y0: -2, y1: 5, cut: 0.44 },       // server, the cold aisle
  { x0: 20, x1: 32, z0: -34, z1: -25, y0: -2, y1: 5, cut: 0.46 },    // workshop, the back bench
  { x0: -32, x1: -21, z0: -34, z1: -26, y0: -2, y1: 5, cut: 0.50 },  // airlock, the suit alcove
  { x0: -78, x1: -68, z0: -22, z1: -9, y0: -2, y1: 8, cut: 0.55 },   // lounge, the far gallery end
];

/* ------------------------------------------------------------------ */
/* acuity                                                              */
/* ------------------------------------------------------------------ */

const FOCAL = 0.87;    // cos 30 deg — close enough to read a face
const PERIPH = 0.17;   // cos 80 deg — a shape moving, and no more than that
const PERIPH_FLOOR = 0.18;

/**
 * How much of an eye is on a bearing.  Full value straight ahead, falling to
 * almost nothing at the edge of vision, zero behind.  Anything that wants
 * "they caught it out of the corner of their eye" adds it on top of this.
 */
function acuity(dot) {
  if (dot >= FOCAL) return 1;
  if (dot <= PERIPH) return 0;
  return PERIPH_FLOOR + (1 - PERIPH_FLOOR) * ((dot - PERIPH) / (FOCAL - PERIPH));
}

const _e = new THREE.Vector3();
const _t = new THREE.Vector3();

export function buildSense(world, player) {
  const col = world.collider;

  /* ---------------------------------------------------------------- */
  /* 1 — light                                                         */
  /* ---------------------------------------------------------------- */

  /** Which room a point is inside, or '' out in the structure. */
  function roomAt(p) {
    for (const k in ROOMS) {
      const R = ROOMS[k];
      if (p.x > R.x0 && p.x < R.x1 && p.z > R.z0 && p.z < R.z1 && p.y > -2 && p.y < R.h + 6) return k;
    }
    return '';
  }

  /**
   * How lit a point on the deck is, 0..1.
   *
   * Two supplies feed it and they fail differently.  Daylight comes through
   * the hull glass and only reaches the rooms that have any, so cutting the
   * reactor at noon leaves the Lounge usable and the server farm black.
   * That difference is the whole point of having the model at all.
   */
  function light(p) {
    const room = roomAt(p);
    const base = ROOM_LIGHT[room] ?? 0.66;
    const day = world.clock ? world.clock.level : 1;
    const pwr = world.powerFactor ?? 1;

    const win = WINDOWED[room] || 0;
    // the windowed share follows the sun; the rest is fixtures on the reactor
    let l = base * (win * (0.18 + 0.82 * day) + (1 - win) * (0.10 + 0.90 * pwr));

    for (let i = 0; i < SHADOWS.length; i++) {
      const s = SHADOWS[i];
      if (p.x > s.x0 && p.x < s.x1 && p.z > s.z0 && p.z < s.z1 && p.y > s.y0 && p.y < s.y1) {
        l *= s.cut;
        break;
      }
    }
    return Math.max(0.04, Math.min(1, l));
  }

  /* ---------------------------------------------------------------- */
  /* 2 — eyes                                                          */
  /* ---------------------------------------------------------------- */

  /** Where somebody's eyes are, which depends on what they are doing. */
  function eyeY(n) {
    const a = n.anim;
    if (a === 'lie' || a === 'dead' || a === 'falling' || a === 'grabbed') return 0.22;
    if (a === 'sit' || a === 'meal') return 1.16;
    if (a === 'work' || a === 'lean') return 1.50;
    return 1.62;
  }

  /** Whether those eyes are open and pointed at anything at all. */
  function awake(n) {
    const a = n.anim;
    return !(a === 'lie' || a === 'dead' || a === 'falling' || a === 'grabbed');
  }

  // Sample heights and lateral offsets, as fractions of a standing body.
  // Head carries the most weight: a head showing over a crate is what gets
  // somebody looked at twice, and it is also what a player can learn to keep
  // down.  The shoulders are what make partial cover partial.
  const SAMPLE = [
    { h: 1.62, s: 0, w: 0.42 },      // head
    { h: 1.14, s: 0, w: 0.28 },      // chest
    { h: 1.06, s: -0.30, w: 0.15 },  // left shoulder
    { h: 1.06, s: 0.30, w: 0.15 },   // right shoulder
  ];

  /**
   * How much of a target one observer can see, 0..1.
   *
   * The return is a fraction, not a flag.  A head over a rail comes back at
   * about 0.4; standing in the open at close range comes back at 1; a body
   * flat on the deck behind a crate comes back at 0 and stays there until
   * somebody walks round it.  Everything downstream multiplies by this, so
   * cover is worth exactly as much as it physically is.
   *
   * @param o     the observer (anything with pos, yaw, anim)
   * @param pos   where the target is standing
   * @param opt   { crouch, prone, range, lift }
   */
  function view(o, pos, opt) {
    const q = opt || {};
    const range = q.range || 30;

    const dx = pos.x - o.pos.x, dy = pos.y - o.pos.y, dz = pos.z - o.pos.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > range * range || Math.abs(dy) > 4.5) return 0;
    if (!awake(o)) return 0;

    const d = Math.sqrt(d2) || 0.001;
    const bx = dx / d, bz = dz / d;
    const dot = bx * Math.sin(o.yaw) + bz * Math.cos(o.yaw);

    let acu = acuity(dot);
    // Somebody standing right beside you does not have to be looking at you
    // to know you are there.  This is the only thing that survives behind
    // the shoulder line, and it is deliberately weak.
    if (d < 3.0) acu = Math.max(acu, 0.55 * (1 - d / 3.0) + 0.18);
    if (acu <= 0) return 0;

    // fold posture into the sample set: crouching drops the head under the
    // top of a crate, which is the entire reason to crouch
    const squash = q.prone ? 0.16 : (q.crouch ? 0.64 : 1);
    const lift = q.lift || 0;

    _e.set(o.pos.x, o.pos.y + eyeY(o), o.pos.z);

    let shown = 0;
    for (let i = 0; i < SAMPLE.length; i++) {
      const s = SAMPLE[i];
      // shoulders sit across the line of sight, not along it, or they would
      // both hide behind the same pillar
      _t.set(pos.x + (-bz) * s.s, pos.y + lift + s.h * squash, pos.z + bx * s.s);
      if (!col.losBlocked(_e, _t)) shown += s.w;
      // once the head and chest are both clear there is nothing a shoulder
      // can add that changes anyone's mind
      if (shown >= 0.70) { shown = 1; break; }
    }
    if (shown <= 0) return 0;

    const prox = 1 - d / range;
    return acu * shown * prox;
  }

  /**
   * A body on the deck, which is a different shape of problem: it is low, so
   * almost anything hides it, and it does not move, so peripheral vision is
   * close to useless on it.  Both of those are what makes stowing one worth
   * the walk.
   */
  function viewBody(o, pos) {
    const dx = pos.x - o.pos.x, dz = pos.z - o.pos.z;
    const d = Math.sqrt(dx * dx + dz * dz) || 0.001;
    if (d > 16 || !awake(o)) return 0;
    const dot = (dx / d) * Math.sin(o.yaw) + (dz / d) * Math.cos(o.yaw);
    // a shape on the floor at the edge of vision reads as a bag of laundry
    const acu = dot >= FOCAL ? 1 : dot <= 0.40 ? 0 : (dot - 0.40) / (FOCAL - 0.40);
    if (acu <= 0) return 0;

    _e.set(o.pos.x, o.pos.y + eyeY(o), o.pos.z);
    let shown = 0;
    _t.set(pos.x, pos.y + 0.42, pos.z);
    if (!col.losBlocked(_e, _t)) shown += 0.6;
    _t.set(pos.x + (-dz / d) * 0.55, pos.y + 0.22, pos.z + (dx / d) * 0.55);
    if (!col.losBlocked(_e, _t)) shown += 0.4;
    if (shown <= 0) return 0;

    return acu * shown * (1 - d / 16);
  }

  /* ---------------------------------------------------------------- */
  /* 3 — the ladder                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * Read one person's suspicion off as a rung, with hysteresis, and announce
   * it when it moves.  Nothing in here decides what they do about it — that
   * is npc.js and security.js listening for the signal.
   */
  function grade(n) {
    const s = n.sus || 0;
    const was = n.aw || 0;
    let now = was;

    // climb as far as the suspicion reaches
    while (now < AW.HOSTILE && s >= RISE[now + 1]) now++;
    // and fall only back through the lower figure, not the one we came up
    while (now > AW.CALM && s < FALL[now]) now--;

    if (now !== was) {
      n.aw = now;
      n.awAt = world.time;
      world.emit('aw', { npc: n, from: was, to: now });
    }
    return now;
  }

  /* ---------------------------------------------------------------- */
  /* stash points                                                      */
  /* ---------------------------------------------------------------- */

  //
  // Throwing a body over a rail only works where there is a rail.  Every
  // locker aboard is tagged in props.js and collected here the first time
  // anybody asks, which is late enough that the interior has finished
  // building.  A body folded into one stops being evidence: nobody walks
  // past a shut cabinet and starts screaming.
  //
  let stashes = null;
  const _wp = new THREE.Vector3();

  function allStashes() {
    if (stashes) return stashes;
    stashes = [];
    const root = world.station || world.sceneNear;
    if (!root) return stashes;
    root.updateWorldMatrix(true, true);
    root.traverse(o => {
      if (!o.userData || !o.userData.stash) return;
      o.getWorldPosition(_wp);
      stashes.push({ pos: _wp.clone(), obj: o, body: null, room: roomAt(_wp) });
    });
    return stashes;
  }

  /** The nearest empty locker within r metres, or null. */
  function nearestStash(p, r) {
    const list = allStashes();
    const R = r || 3.2;
    let best = null, bd = R * R;
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (st.body) continue;
      const dx = st.pos.x - p.x, dy = st.pos.y - p.y, dz = st.pos.z - p.z;
      if (Math.abs(dy) > 2.4) continue;
      const d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = st; }
    }
    return best;
  }

  const SENSE = {
    AW, AW_NAME,
    light, roomAt, eyeY, awake, acuity, view, viewBody, grade,
    /** The thresholds, so the HUD and the tuning stay in step. */
    RISE, FALL,
    /** Somewhere dark enough to mend in, for the objective markers. */
    shadows: SHADOWS,
    allStashes, nearestStash,
    /** How lit the player is right now — read by the HUD. */
    playerLight() { return light(player.pos); },
  };

  world.sense = SENSE;
  return SENSE;
}
