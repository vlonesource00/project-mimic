// security.js — Station Security as an institution rather than a set of people.
//
// The old model gave every NPC a private suspicion float and stopped there.  A
// guard who was certain you were wrong walked over and stood next to you, and
// nothing else in the station ever found out.  That is the thing this module
// replaces.
//
// Three layers, and they only talk downwards:
//
//   THE ZONE      The station is cut into sixteen security zones along the
//                 rooms that already exist.  A zone owns an alert level, a
//                 roster of guards who call it home, and a memory of where it
//                 last had contact.  Escalation happens to a *place*, not to
//                 the station, so running two decks away actually works.
//
//   THE RADIO     A guard who is sure about you does not act — they transmit,
//                 and transmitting takes RADIO_TIME seconds of standing there
//                 with a hand up to the collar.  Finish the call and the zone
//                 escalates and pulls in everyone nearby.  Put them down first,
//                 or break contact and make them lose the thread, and the
//                 station never learns anything.  This is the whole stealth
//                 game in one number.
//
//   THE GUN       At zone level 3 the carbines come up and they are shooting to
//                 kill.  Bolts are real projectiles: they travel, they are
//                 stopped by geometry, and they hit a capsule around you.  You
//                 have a health pool and it does not come back quickly.
//
// Everything above the zone — the station-wide heat that drives the lighting
// and the HUD banner — still lives in alien.js.  Zones feed it; it does not
// feed them.
//
import * as THREE from 'three';
import { ROOMS } from './interior.js';

/* ------------------------------------------------------------------ */
/* tuning                                                              */
/* ------------------------------------------------------------------ */

const RADIO_TIME = 1.65;      // seconds of transmission before a zone learns
const RADIO_GRACE = 1.4;      // how long a call survives after losing sight
const RADIO_RANGE = 34;       // a report reaches this far even through decks

const ZONE_DECAY = 0.055;     // alert bleed per second with nothing to see
const ZONE_HOLD = 14;         // seconds a fresh contact pins a zone at its level

const REINFORCE_2 = 3;        // guards pulled in from next door at SEARCH
const REINFORCE_3 = 5;        // and at HOSTILE, from two hops out
const DISPATCH_GAP = 7;       // seconds between dispatch waves for one zone

const CHALLENGE_T = 2.1;      // shouted warning before the first shot
const FIRE_RANGE = 26;        // a guard will not bother beyond this
const HOLD_RANGE = 7.5;       // and will not close nearer than this
const SHOT_GAP = 0.62;        // seconds between bolts from one carbine
const BURST = 3;              // bolts per burst, then a longer pause
const BURST_REST = 1.5;

const BOLT_SPEED = 78;
const BOLT_LIFE = 1.6;
const BOLT_DMG = 14;
const BOLT_R = 0.5;           // how near the eye line a bolt has to pass

const HP_MAX = 100;
const HP_REGEN = 4.2;         // per second, once nothing has hit you
const HP_CALM = 7.0;          // seconds of quiet before that starts

const BODY_SEE = 11;          // how far a corpse reads as a corpse
const BODY_GUARD_W = 2.2;     // a dead guard is worth this much more

const LEVEL_NAME = ['clear', 'uneasy', 'SEARCH', 'HOSTILE'];

/* ------------------------------------------------------------------ */
/* the map                                                             */
/* ------------------------------------------------------------------ */
//
// Zones are groups of rooms plus who they touch.  Adjacency is hand-drawn off
// the deck plan rather than derived: the nav graph knows about doors, but a
// dispatcher thinks in "who is next door", which is not the same question.

const ZONES = {
  CORE:     { rooms: ['HUB', 'W_COR', 'E_COR', 'N_COR', 'S_COR'], adj: ['BRIDGE', 'LOUNGE', 'MED', 'SERVER', 'DOCK', 'WORKS', 'NORTH', 'SOUTH'], name: 'the hub' },
  BRIDGE:   { rooms: ['BRIDGE'],    adj: ['CORE'],                          name: 'the bridge', watch: 2 },
  LOUNGE:   { rooms: ['LOUNGE'],    adj: ['CORE'],                          name: 'the observation lounge' },
  MED:      { rooms: ['MED'],       adj: ['CORE', 'NORTH'],                 name: 'medical' },
  SERVER:   { rooms: ['SERVER'],    adj: ['CORE', 'NORTH'],                 name: 'the data centre', watch: 1 },
  DOCK:     { rooms: ['AIRLOCK'],   adj: ['CORE', 'SOUTH'],                 name: 'the airlock' },
  WORKS:    { rooms: ['WORKSHOP'],  adj: ['CORE', 'SOUTH'],                 name: 'the workshop' },
  NORTH:    { rooms: ['N_HALL'],    adj: ['CORE', 'MED', 'SERVER', 'HYDRO', 'QUARTERS', 'PROM'], name: 'the north hall' },
  SOUTH:    { rooms: ['S_HALL'],    adj: ['CORE', 'DOCK', 'WORKS', 'ENGINE', 'CARGO'], name: 'the south hall' },
  HYDRO:    { rooms: ['HYDRO'],     adj: ['NORTH'],                         name: 'hydroponics' },
  QUARTERS: { rooms: ['QUARTERS'],  adj: ['NORTH'],                         name: 'crew quarters' },
  ENGINE:   { rooms: ['ENGINE'],    adj: ['SOUTH'],                         name: 'the reactor deck', watch: 1 },
  CARGO:    { rooms: ['CARGO'],     adj: ['SOUTH'],                         name: 'cargo' },
  PROM:     { rooms: ['E_LINK', 'PROM'], adj: ['NORTH', 'MARKET'],          name: 'the promenade' },
  MARKET:   { rooms: ['MARKET'],    adj: ['PROM', 'HAB'],                   name: 'the market' },
  HAB:      { rooms: ['HAB'],       adj: ['MARKET'],                        name: 'the habitat' },
};

// room key -> zone key, built once
const ROOM_ZONE = {};
for (const z in ZONES) for (const r of ZONES[z].rooms) ROOM_ZONE[r] = z;

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _mz = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);

/** Which room a point is inside, or null out in the structure. */
function roomAt(p) {
  for (const k in ROOMS) {
    const R = ROOMS[k];
    if (p.x >= R.x0 && p.x <= R.x1 && p.z >= R.z0 && p.z <= R.z1) return k;
  }
  return null;
}

/** Which security zone a point belongs to. Falls back to the nearest one. */
function zoneAt(p) {
  const r = roomAt(p);
  if (r && ROOM_ZONE[r]) return ROOM_ZONE[r];
  // out in a stairwell or a gap between slabs: take the nearest room centre
  let best = 'CORE', bd = Infinity;
  for (const k in ROOMS) {
    if (!ROOM_ZONE[k]) continue;
    const R = ROOMS[k];
    const cx = (R.x0 + R.x1) / 2, cz = (R.z0 + R.z1) / 2;
    const d = (cx - p.x) * (cx - p.x) + (cz - p.z) * (cz - p.z);
    if (d < bd) { bd = d; best = ROOM_ZONE[k]; }
  }
  return best;
}

/* ------------------------------------------------------------------ */

export function buildSecurity(world, player) {
  const NPC = world.npcApi;
  const col = world.collider;
  const SENSE = world.sense;                 // shared sensing core; see sense.js
  const pop = NPC.pop;

  const toast = (text, kind) => world.emit('toast', { text, kind });
  const AL = () => world.alien;

  /* ---------------- zone state ---------------- */

  const Z = {};
  for (const k in ZONES) {
    Z[k] = {
      key: k,
      level: 0,
      heat: 0,               // 0..3.4, the level is read off this
      lastPos: new THREE.Vector3(),
      lastAt: -999,
      holdUntil: 0,
      dispatchAt: -999,
      roster: 0,             // guards who call this zone home
      present: 0,            // guards standing in it right now
      thin: false,           // roster has been drained to cover somewhere else
    };
  }

  // every guard belongs to the zone they woke up in
  for (const n of pop) {
    if (n.role !== 'guard') continue;
    n.homeZone = zoneAt(n.pos);
    Z[n.homeZone].roster++;
  }

  const SEC = {
    zones: Z,
    ZONES,
    health: HP_MAX,
    maxHealth: HP_MAX,
    down: false,
    lastHurt: -999,
    hitFlash: 0,
    calling: 0,              // how many radios are open on you right now
    callProgress: 0,         // 0..1, the worst of them
    engaged: 0,              // guards actively shooting
    zoneAt, roomAt,
  };

  /* ---------------------------------------------------------------- */
  /* 1 — the radio                                                     */
  /* ---------------------------------------------------------------- */
  //
  // A guard who is certain does not fight and does not chase.  They stop, put a
  // hand to the collar, and talk.  Everything you can do about it happens in
  // the second and a half that takes.

  /**
   * Push one guard's radio call along.  `live` is whether they can still see
   * what they are calling about this instant.
   */
  function beginCall(n, pos) {
    if (!n || n.call || n.fight || n.dead || n.away) return false;
    n.call = { t: 0, lost: 0, pos: new THREE.Vector3().copy(pos || player.pos) };
    n.anim = 'scan';
    toast(`${n.name} reaches for the collar mic.`, 'amber');
    world.emit('sec:calling', n);
    return true;
  }

  function stepCall(n, dt, live, pos) {
    if (!n.call) return;
    const c = n.call;
    if (live) {
      c.lost = 0;
      c.pos.copy(pos);
    } else {
      c.lost += dt;
      if (c.lost > RADIO_GRACE) { abortCall(n, 'lost'); return; }
    }
    // The sentence only advances while they can still see what they are
    // describing. Break the sightline and the report stalls and starts to come
    // apart; stay out of view for RADIO_GRACE and it is gone. This is the
    // difference between ducking behind a planter and having to actually leave.
    c.t = live ? c.t + dt : Math.max(0, c.t - dt * 0.6);
    // hold still and face it while transmitting — this is the tell
    n.combatUntil = world.time + 0.25;
    n.combatAnim = 'scan';
    n.targetYaw = n.yaw = faceTo(n, c.pos);
    if (c.t >= RADIO_TIME) {
      const at = c.pos;
      n.call = null;
      report(zoneAt(at), at, 1.35, `${n.name} has it on the net`, n);
    }
  }

  /** The call did not land. Nothing was learned. */
  function abortCall(n, why) {
    if (!n.call) return;
    n.call = null;
    n.combatUntil = 0;
    world.emit('sec:callAborted', { npc: n, why });
    if (why === 'killed') toast('The call cuts out mid-word.', 'green');
  }

  function faceTo(n, p) {
    return Math.atan2(p.x - n.pos.x, p.z - n.pos.z);
  }

  /* ---------------------------------------------------------------- */
  /* 2 — escalation and reinforcement                                  */
  /* ---------------------------------------------------------------- */

  /**
   * Something got through to a zone. `weight` is how badly: a nervous civilian
   * is 0.5, a completed guard call is 1.35, a dead guard on the deck is 3.
   */
  function report(zk, pos, weight, why, from) {
    const z = Z[zk];
    if (!z) return;
    const was = z.level;
    z.heat = Math.min(3.4, z.heat + weight);
    z.lastPos.copy(pos);
    z.lastAt = world.time;
    z.holdUntil = world.time + ZONE_HOLD;
    levelOf(z);

    // the station-wide number still lives in alien.js; feed it, do not own it
    const A = AL();
    if (A) A.bump(weight * 0.55);

    if (z.level > was) {
      announce(z, why);
      dispatch(z);
    } else if (z.level >= 2) {
      // already hot: refresh the search rather than re-announcing it
      research(z);
    }
    world.emit('sec:report', { zone: zk, level: z.level, pos, from });
  }

  function levelOf(z) {
    z.level = z.heat >= 2.7 ? 3 : z.heat >= 1.5 ? 2 : z.heat >= 0.6 ? 1 : 0;
    return z.level;
  }

  function announce(z, why) {
    const nm = ZONES[z.key].name;
    if (z.level === 1) toast(`${why || 'A report'} — ${nm}.`, 'amber');
    if (z.level === 2) toast(`SECURITY SWEEP — ${nm} is being searched.`, 'red');
    if (z.level === 3) toast(`WEAPONS FREE — ${nm}. They are shooting.`, 'red');
    world.emit('sec:zone', { zone: z.key, level: z.level });
  }

  /**
   * Pull bodies in from next door.  This is the "by area" half of it: a zone in
   * trouble drains its neighbours, and a drained neighbour is a hole you can
   * walk through — which is the whole reason to make noise somewhere else.
   */
  function dispatch(z) {
    if (world.time - z.dispatchAt < DISPATCH_GAP) return;
    z.dispatchAt = world.time;
    if (z.level < 2) {
      // level 1 is handled locally: whoever is already in the room goes to look
      let sent = 0;
      for (const g of NPC.guardsNear(z.lastPos, 30)) {
        if (g.call || g.fight) continue;
        if (NPC.divert(g, z.lastPos, 26)) { g.searchZone = z.key; if (++sent >= 2) break; }
      }
      return;
    }

    const want = z.level >= 3 ? REINFORCE_3 : REINFORCE_2;
    const hops = z.level >= 3 ? 2 : 1;
    const pool = neighbours(z.key, hops);
    let sent = 0;

    // nearest first, and never strip a watch post bare
    const cand = [];
    for (const n of pop) {
      if (n.role !== 'guard' || n.dead || n.away || n.fight) continue;
      if (n.searchZone === z.key) { sent++; continue; }
      const hz = n.homeZone;
      if (hz !== z.key && !pool.has(hz)) continue;
      cand.push(n);
    }
    cand.sort((a, b) => a.pos.distanceToSquared(z.lastPos) - b.pos.distanceToSquared(z.lastPos));

    for (const n of cand) {
      if (sent >= want) break;
      const home = Z[n.homeZone];
      // a restricted post keeps a skeleton on it no matter what
      const keep = ZONES[n.homeZone].watch || 0;
      if (n.homeZone !== z.key && home.present <= keep) continue;
      if (NPC.divert(n, spread(z.lastPos, sent), 40)) {
        n.searchZone = z.key;
        sent++;
      }
    }
    if (sent) world.emit('sec:dispatch', { zone: z.key, count: sent });
  }

  /** Re-point everyone already searching a zone at the newest contact. */
  function research(z) {
    let i = 0;
    for (const n of pop) {
      if (n.role !== 'guard' || n.dead || n.away) continue;
      if (n.searchZone !== z.key || n.fight) continue;
      NPC.divert(n, spread(z.lastPos, i++), 30);
    }
  }

  /** Fan search points out so five guards do not stand on one tile. */
  function spread(p, i) {
    if (!i) return p;
    const a = i * 2.399963;                      // golden angle, deterministic
    const r = 2.2 + i * 1.1;
    _w.set(p.x + Math.sin(a) * r, p.y, p.z + Math.cos(a) * r);
    return _w;
  }

  function neighbours(k, hops) {
    const out = new Set([k]);
    let front = [k];
    for (let h = 0; h < hops; h++) {
      const next = [];
      for (const f of front) for (const a of ZONES[f].adj) if (!out.has(a)) { out.add(a); next.push(a); }
      front = next;
    }
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* 3 — bodies on the deck                                            */
  /* ---------------------------------------------------------------- */
  //
  // A corpse is evidence with a position and an owner.  Finding one is a
  // report, and finding a guard is a much louder one.  Disposing of a body
  // removes the evidence; hiding behind the fact that nobody has walked past
  // yet is a timer, not a plan.

  const bodies = [];

  world.on('npc:killed', ({ npc, quiet }) => {
    // whoever was mid-call about you does not finish it
    abortCall(npc, 'killed');
    npc.fight = null;
    bodies.push({ n: npc, at: world.time, found: false, zone: zoneAt(npc.pos) });
    if (!quiet) {
      // a scream carries; it does not need line of sight
      report(zoneAt(npc.pos), npc.pos, npc.role === 'guard' ? 1.5 : 0.9,
        'Somebody heard that', npc);
    }
  });

  world.on('npc:disposed', (n) => {
    const i = bodies.findIndex(b => b.n === n);
    if (i >= 0) bodies.splice(i, 1);
  });

  //
  // There used to be two of these — one here and a second, differently
  // wrong one in alien.js — and they disagreed about who had seen what.
  // This is the only one now, and it asks sense.js the same question the
  // crew ask about *you*: not `is there a clear line between our feet`, but
  // how much of that shape on the deck is actually showing, from an eye at
  // the height their pose puts it, inside the arc they can resolve detail in.
  //
  // The practical difference: a body dropped behind the container stacks or
  // folded into a locker is genuinely out of sight now, and one left in the
  // middle of the Hub concourse is found within a pass or two.
  //
  let bodySlice = 0;
  function checkBodies(dt) {
    if (!bodies.length) return;
    // one body per pass; with a handful on the deck this is a few LOS rays
    bodySlice = (bodySlice + 1) % bodies.length;
    const b = bodies[bodySlice];
    if (!b || b.found || b.n.disposed || b.n.stashed) return;
    if (world.alien && world.alien.carrying === b.n) return;

    for (const o of NPC.near(b.n.pos, BODY_SEE, [])) {
      if (o === b.n || o.dead || o.away) continue;
      const shown = SENSE ? SENSE.viewBody(o, b.n.pos) : 1;
      // a glimpse of a boot at forty degrees is not a positive identification;
      // it takes a real look to be sure enough to scream
      if (shown < 0.18) continue;

      b.found = true;
      b.foundBy = o;
      const w = (b.n.role === 'guard' ? BODY_GUARD_W : 1) * (o.role === 'guard' ? 1.5 : 1.0);
      if (o.role === 'guard') {
        // a guard does not scream, they transmit — but from a body it is instant
        report(b.zone, b.n.pos, 1.2 * w, `${o.name} has found ${b.n.name}`, o);
      } else {
        NPC.spook(o, b.n.pos, 1.6);
        o.fled = true;
        report(b.zone, b.n.pos, 0.75 * w, `${o.name} is screaming`, o);
      }
      world.emit('sec:bodyFound', { body: b.n, by: o });
      return;
    }
  }

  /* ---------------------------------------------------------------- */
  /* 4 — the gun                                                       */
  /* ---------------------------------------------------------------- */

  const MAXB = 64;
  const boltGeo = new THREE.BoxGeometry(0.06, 0.06, 1.05);
  const boltMat = new THREE.MeshBasicMaterial({ color: 0xff5a3c, toneMapped: false });
  const boltMesh = new THREE.InstancedMesh(boltGeo, boltMat, MAXB);
  boltMesh.frustumCulled = false;
  boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  for (let i = 0; i < MAXB; i++) boltMesh.setMatrixAt(i, _zero);
  world.sceneNear.add(boltMesh);

  const bolts = [];
  for (let i = 0; i < MAXB; i++) bolts.push({ live: false, p: new THREE.Vector3(), d: new THREE.Vector3(), t: 0 });

  function fire(from, to) {
    const b = bolts.find(x => !x.live);
    if (!b) return;
    b.live = true; b.t = 0;
    b.p.copy(from);
    b.d.copy(to).sub(from).normalize();
    world.emit('sec:shot', from);
  }

  function stepBolts(dt) {
    let dirty = false;
    const eye = _eye.set(player.pos.x, player.pos.y + 1.15, player.pos.z);
    for (let i = 0; i < MAXB; i++) {
      const b = bolts[i];
      if (!b.live) continue;
      dirty = true;
      const step = BOLT_SPEED * dt;
      _v.copy(b.p);
      _w.copy(b.d).multiplyScalar(step).add(b.p);

      // did it pass close enough to the eye line to count as a hit?
      if (!SEC.down && nearSegment(_v, _w, eye) < BOLT_R) {
        hurt(BOLT_DMG, _w);
        b.live = false;
        boltMesh.setMatrixAt(i, _zero);
        continue;
      }
      // and did it hit the station on the way?
      if (col.losBlocked(_v, _w)) {
        b.live = false;
        boltMesh.setMatrixAt(i, _zero);
        continue;
      }

      b.p.copy(_w);
      b.t += dt;
      if (b.t > BOLT_LIFE) { b.live = false; boltMesh.setMatrixAt(i, _zero); continue; }

      _mz.lookAt(_v.set(0, 0, 0), b.d, new THREE.Vector3(0, 1, 0));
      _q.setFromRotationMatrix(_mz);
      _mz.compose(b.p, _q, _s);
      boltMesh.setMatrixAt(i, _mz);
    }
    if (dirty) boltMesh.instanceMatrix.needsUpdate = true;
  }

  /** Shortest distance from point c to segment ab. */
  function nearSegment(a, b, c) {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
    const ab2 = abx * abx + aby * aby + abz * abz;
    let t = ab2 > 1e-9 ? (acx * abx + acy * aby + acz * abz) / ab2 : 0;
    t = Math.max(0, Math.min(1, t));
    const dx = acx - abx * t, dy = acy - aby * t, dz = acz - abz * t;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function hurt(amount, from) {
    if (SEC.down) return;
    SEC.health = Math.max(0, SEC.health - amount);
    SEC.lastHurt = world.time;
    SEC.hitFlash = 1;
    player.landShake = Math.max(player.landShake || 0, 0.35);
    world.emit('player:hurt', { health: SEC.health, from });
    if (SEC.health <= 0) godown();
  }

  function godown() {
    SEC.down = true;
    player.enabled = false;
    const A = AL();
    if (A && A.busy) A.busy = null;
    toast('You are hit and the shape lets go.', 'red');
    if (A && A.form) A.revert('The pattern comes apart under fire.', true);
    world.emit('player:down');
    // they close in, confirm it, and the run is over
    setTimeout(() => world.emit('game:over', { reason: 'shot' }), 900);
  }

  function revive() {
    SEC.health = HP_MAX;
    SEC.down = false;
    SEC.hitFlash = 0;
    player.enabled = true;
  }

  /* ---------------------------------------------------------------- */
  /* 5 — what one guard does about it                                  */
  /* ---------------------------------------------------------------- */
  //
  // Guards only enter combat off a zone that is already at SEARCH or above.  A
  // lone guard who is merely suspicious talks first; that is the point.

  function canSee(n, p) {
    _v.set(n.pos.x, n.pos.y + 1.55, n.pos.z);
    _w.set(p.x, p.y + 1.2, p.z);
    if (col.losBlocked(_v, _w)) return false;
    const dx = p.x - n.pos.x, dz = p.z - n.pos.z;
    const d = Math.hypot(dx, dz) || 1e-4;
    const dot = (dx / d) * Math.sin(n.yaw) + (dz / d) * Math.cos(n.yaw);
    return dot > 0.1 || d < 4;
  }

  function stepFight(n, dt) {
    const f = n.fight;
    const p = player.pos;
    const d = n.pos.distanceTo(p);
    const see = !SEC.down && canSee(n, p);

    if (see) { f.lost = 0; f.at.copy(p); } else { f.lost += dt; }
    if (f.lost > 4.5 || SEC.down || d > FIRE_RANGE * 1.6) {
      // lost them: hand the guard back to the search
      n.fight = null;
      n.combatUntil = 0;
      const z = Z[zoneAt(f.at)];
      if (z) { z.lastPos.copy(f.at); z.lastAt = world.time; }
      NPC.divert(n, f.at, 24);
      n.searchZone = zoneAt(f.at);
      return;
    }

    // hold the guard out of the walking brain for as long as this lasts
    n.combatUntil = world.time + 0.25;
    n.combatAnim = 'aim';
    n.targetYaw = n.yaw = faceTo(n, f.at);
    n.aimPitch = Math.atan2((f.at.y + 1.2) - (n.pos.y + 1.45), Math.max(1, d));

    // close the distance, but not into arm's reach — that is how you lose a
    // carbine to something that eats people
    if (see && d > HOLD_RANGE) advance(n, f.at, dt, d > FIRE_RANGE ? 2.9 : 1.5);
    else if (see && d < HOLD_RANGE * 0.7) advance(n, f.at, dt, -1.6);

    f.warn -= dt;
    if (f.warn > 0) {
      if (!f.shouted) {
        f.shouted = true;
        toast(`"${pickChallenge()}"`, 'amber');
      }
      return;
    }

    if (!see || d > FIRE_RANGE) return;
    f.gap -= dt;
    if (f.gap > 0) return;
    f.burst++;
    f.gap = f.burst >= BURST ? BURST_REST : SHOT_GAP;
    if (f.burst >= BURST) f.burst = 0;

    // muzzle sits off the right shoulder; spread grows with range and with
    // whatever you are doing to be hard to hit
    _v.set(n.pos.x + Math.sin(n.yaw + 0.4) * 0.32, n.pos.y + 1.42, n.pos.z + Math.cos(n.yaw + 0.4) * 0.32);
    let sp = 0.035 + d * 0.0075;
    if (player.crouch) sp += 0.03;
    if (Math.hypot(player.vel.x, player.vel.z) > 4) sp += 0.045;
    _w.set(p.x + (Math.random() - 0.5) * sp * d,
           p.y + 1.15 + (Math.random() - 0.5) * sp * d * 0.7,
           p.z + (Math.random() - 0.5) * sp * d);
    fire(_v, _w);
  }

  /** Walk a guard toward (or away from) a point, respecting the collider. */
  function advance(n, to, dt, speed) {
    const dx = to.x - n.pos.x, dz = to.z - n.pos.z;
    const d = Math.hypot(dx, dz) || 1e-4;
    const s = speed * dt;
    _v.set(n.pos.x + (dx / d) * s, n.pos.y + 1.02, n.pos.z + (dz / d) * s);
    col.resolveSphere(_v, 0.3, res);
    n.pos.x = _v.x; n.pos.z = _v.z;
  }
  const res = { hit: false, normal: new THREE.Vector3(), grounded: false, depth: 0 };

  const CHALLENGE = [
    'STATION SECURITY. Hands where I can see them.',
    'STOP. On the deck, now.',
    'Do not move. I will fire.',
    'Last warning — get down.',
  ];
  let ci = 0;
  const pickChallenge = () => CHALLENGE[(ci++) % CHALLENGE.length];

  /**
   * Open fire on the player. Called by the zone when it is hot enough, and by
   * alien.js when a guard has certainty of their own.
   */
  function engage(n, at) {
    if (!n || n.dead || n.away || n.role !== 'guard' || n.fight) return false;
    abortCall(n, 'engaged');
    n.fight = {
      at: new THREE.Vector3().copy(at || player.pos),
      lost: 0, gap: 0.3, burst: 0,
      warn: Z[zoneAt(n.pos)].level >= 3 ? 0 : CHALLENGE_T,
      shouted: false,
    };
    n.searchZone = zoneAt(n.pos);
    world.emit('sec:engage', n);
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* 6 — the pass                                                      */
  /* ---------------------------------------------------------------- */

  let acc = 0;
  const RATE = 0.1;

  world.onUpdate((dt) => {
    if (world.paused) return;

    stepBolts(dt);
    SEC.hitFlash = Math.max(0, SEC.hitFlash - dt * 2.2);

    if (!SEC.down && world.time - SEC.lastHurt > HP_CALM && SEC.health < HP_MAX) {
      SEC.health = Math.min(HP_MAX, SEC.health + HP_REGEN * dt);
    }

    // guards in a fight run every frame; they are shooting at a moving target
    let fighting = 0, open = 0, worst = 0;
    for (const n of pop) {
      if (n.fight) { stepFight(n, dt); if (n.fight) fighting++; continue; }
      if (n.call) {
        // liveness is checked every frame: the second you break the sightline
        // the grace clock starts, and RADIO_GRACE later the call dies
        stepCall(n, dt, !SEC.down && canSee(n, player.pos), player.pos);
        if (n.call) { open++; worst = Math.max(worst, n.call.t / RADIO_TIME); }
      }
    }
    SEC.engaged = fighting;
    SEC.calling = open;
    SEC.callProgress = worst;

    acc += dt;
    if (acc < RATE) return;
    const step = acc;
    acc = 0;

    checkBodies(step);

    // zone bookkeeping: who is standing where, and does anybody still care.
    // 'thin' is derived, not latched: a zone is thin exactly while one of its
    // own guards is off answering somewhere else. Latching it on dispatch went
    // wrong because the drained zone has no heat of its own, so the decay pass
    // below cleared the flag on the very next tick.
    for (const k in Z) { Z[k].present = 0; Z[k].lent = 0; }
    for (const n of pop) {
      if (n.role !== 'guard' || n.dead || n.away) continue;
      const z = Z[zoneAt(n.pos)];
      if (z) z.present++;
      const h = Z[n.homeZone];
      if (h && n.searchZone && n.searchZone !== n.homeZone) h.lent++;
    }
    for (const k in Z) Z[k].thin = Z[k].lent > 0 && Z[k].present < Z[k].roster;

    for (const k in Z) {
      const z = Z[k];
      if (z.heat <= 0) continue;
      if (world.time < z.holdUntil) continue;
      const was = z.level;
      z.heat = Math.max(0, z.heat - ZONE_DECAY * step * (z.level >= 3 ? 0.55 : 1));
      if (levelOf(z) < was) {
        if (z.level === 0) {
          for (const n of pop) if (n.searchZone === k) n.searchZone = null;
          world.emit('sec:zone', { zone: k, level: 0 });
        }
      }
    }

    // a hot zone with the player standing in it turns lookers into shooters
    const pz = Z[zoneAt(player.pos)];
    if (pz && pz.level >= 2 && !SEC.down) {
      for (const n of NPC.guardsNear(player.pos, FIRE_RANGE)) {
        if (n.fight || n.call) continue;
        if (!canSee(n, player.pos)) continue;
        // at SEARCH they challenge first; at HOSTILE they simply shoot
        engage(n, player.pos);
      }
    }

  });

  /* ---------------------------------------------------------------- */

  Object.assign(SEC, {
    report, engage, beginCall, stepCall, abortCall, hurt, revive, dispatch,
    zoneOf: (p) => Z[zoneAt(p)],
    level: (p) => Z[zoneAt(p)].level,
    levelName: (l) => LEVEL_NAME[l],
    bodies,
    /** Highest alert anywhere, for the station banner. */
    peak() { let m = 0; for (const k in Z) m = Math.max(m, Z[k].level); return m; },
    /** Zones that have been drained to cover somewhere else. */
    thinZones() { const a = []; for (const k in Z) if (Z[k].thin) a.push(k); return a; },
  });

  world.security = SEC;
  return SEC;
}
