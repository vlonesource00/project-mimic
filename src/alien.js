// alien.js — the thing wearing the crew.
//
// You are not a person aboard Kestrel Station.  You came in on a hull crawler
// eleven hours ago and you have been a maintenance coverall, a florist and a
// security corporal since, none of which you were born as.  This module is the
// whole of that: what you can wear, what the crew notice, what you can do to
// them when they do not, and what it costs you.
//
// Three resources, and they pull against each other on purpose:
//
//   BIOMASS   the raw stuff of you.  Wearing somebody else burns it.  The only
//             way to get it back is to absorb a body, and bodies are exactly
//             what the station notices.
//   COHESION  how well the borrowed shape is holding.  Being stared at frays
//             it.  Standing in a dark stairwell with nobody looking mends it.
//             At zero the form sloughs off wherever you happen to be standing.
//   CREDITS   economy.js keeps this one.  A face gets you through a door; a
//             wallet gets you the pass that opens it without a body afterwards.
//
// Detection is a per-observer accumulator, not a cone test with a boolean at
// the end.  Every NPC carries its own private suspicion, raised each tick by
//
//     gain = threat x visibility x facing x proximity
//
// where threat is what you are doing (a coverall walking is nothing; a coverall
// sprinting with a corpse on its shoulder is a great deal), visibility comes off
// the deck lighting daynight.js is already driving, facing is how squarely the
// observer is looking at you, and proximity is the falloff.  Sight lines run
// through the same triangle collider the bodies walk on, so a crate really does
// hide you.  Suspicion decays when the reason for it stops.
//
import * as THREE from 'three';
import { ROOMS } from './interior.js';
import { AW } from './sense.js';

/* ------------------------------------------------------------------ */
/* tuning                                                              */
/* ------------------------------------------------------------------ */

const SEE_R = 30;              // how far a civilian can pick you out
const SEE_R_GUARD = 36;        // security look further, and for longer
const TICK = 0.11;             // seconds between perception passes
const SLICE = 4;               // population is checked a quarter at a time

const SUS_GLANCE = 0.35;       // "hm"
const SUS_ALERT = 0.70;        // a guard walks over
const SUS_CALL = 1.00;         // it goes out over the net
const SUS_DECAY = 0.28;        // per second, once the reason stops
// Being looked at is not the same as being doubted.  A body that reads as
// ordinary burns off more doubt than the glance creates, so a good face left
// standing still gets quieter; only the excess over SUS_TOL ever accrues.
const SUS_TOL = 0.26;
const SUS_RATE = 1.3;          // suspicion per second per unit of excess
// Below this much threat there is nothing a witness could actually put into
// words - a face they half know, in a room it belongs in, walking.  They can
// look twice.  They cannot call it in, and no amount of standing there being
// looked at will turn a look into a report.
const SUS_NAMEABLE = 0.72;
// How much of the current threat is something about *you* - the shape going,
// a body on your shoulder, a sprint, the wrong badge for the room - as
// opposed to how jumpy the station happens to be already.  Only the first
// kind can turn a look into a report; otherwise one alarm anywhere makes
// everybody nameable, which makes more alarm, and the deck never comes down.
let TELL = 0;

const REACH = 2.05;            // how close a take-down needs
const CONE = 0.62;             // and how squarely you have to be looking

const BIO_IDLE = 0.11;         // biomass per second, holding a form
const BIO_MOVE = 0.09;         // extra while actually moving in one
const BIO_KILL = 8;            // a take-down costs you as well
const BIO_ABSORB = 38;         // and a body pays it back

// A worn shape is a held breath, not a coat.  HOLD_MAX is how many seconds a
// clean copy survives if nobody looks at you and you do nothing strenuous;
// everything else on this list is a multiplier on top of that.  There is no
// passive recovery anywhere in the system, on purpose - you cannot wait in a
// cupboard until you look like a person again.  Cohesion comes back from
// fresh material and from nothing else, which is what turns the disguise
// into a hunger instead of an inventory slot.
const HOLD_MAX = 300;                  // seconds, a clean shape at rest
const HOLD_RATE = 100 / HOLD_MAX;
const HOLD_SPRINT = 2.10;              // running tears it
const HOLD_MOVE = 1.25;
const HOLD_CARRY = 1.55;               // so does a second body
const HOLD_WATCH = 1.60;               // and so does being looked at
const SLIP = 58;                       // cohesion below which it starts to show

// Who belongs where, at a glance.  A room that is not on this list takes all
// comers - the concourse, the market, the corridors between them.  A room
// that is on it does not, and a maintenance tag is not the same thing as a
// reason to be standing in it.
const ROOM_WHO = {
  BRIDGE: ['crew', 'guard'],
  SERVER: ['crew', 'guard'],
  ENGINE: ['crew', 'guard'],
  AIRLOCK: ['crew', 'guard'],
  MED: ['crew', 'guard', 'resident', 'visitor'],
  WORKSHOP: ['crew', 'guard', 'shopkeep'],
  CARGO: ['crew', 'guard', 'shopkeep'],
  QUARTERS: ['resident', 'guard', 'crew'],
};

/**
 * What each room asks of whoever is standing in it.  Zero is the public
 * station: concourse, arcade, galleries, the lounge.  Everything above that
 * wants either the right face or the right paperwork.
 */
const CLEARANCE = {
  BRIDGE: 3, SERVER: 2, ENGINE: 2, AIRLOCK: 2,
  MED: 1, WORKSHOP: 1, CARGO: 1, QUARTERS: 1,
};

/** What a stolen face is worth at a checkpoint. */
const ROLE_CLEARANCE = { guard: 3, crew: 2, shopkeep: 1, resident: 1, visitor: 0 };

/** How hard a given pair of eyes looks at anything. */
const ROLE_THREAT = { guard: 1.55, crew: 1.0, shopkeep: 0.85, resident: 0.8, visitor: 0.7 };

const TAKEDOWNS = {
  silent: { dur: 2.3, noise: 5, heat: 0.5, label: 'sleeper hold' },
  snap:   { dur: 2.0, noise: 7, heat: 0.7, label: 'neck break' },
  strike: { dur: 1.7, noise: 15, heat: 1.5, label: 'mimic strike' },
  toss:   { dur: 2.4, noise: 9, heat: 0.9, label: 'over the rail' },
  absorb: { dur: 3.4, noise: 4, heat: 0.4, label: 'absorbed' },
};

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);

let _s = 771103;
const rnd = () => (_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296;

/** Which room a point is in, by the same plan ui.js reads. */
function roomAt(p) {
  for (const k in ROOMS) {
    const R = ROOMS[k];
    if (p.x > R.x0 && p.x < R.x1 && p.z > R.z0 && p.z < R.z1 && p.y > -2 && p.y < R.h + 6) return k;
  }
  return '';
}

/* ------------------------------------------------------------------ */

export function buildAlien(world, player, interact) {
  const NPC = world.npcApi;
  const ECO = world.eco;
  const col = world.collider;
  const SENSE = world.sense;                 // shared sensing core; see sense.js
  const pop = NPC ? NPC.pop : (world.npcs || []);

  const AL = {
    biomass: 100, cohesion: 100,
    // 0 while the copy is clean, up to 0.9 as it comes apart, 1 with no
    // shape on at all.  npc.js reads this off the avatar to decide which
    // skeleton to draw and threatLevel reads it to decide how obvious you
    // are: one number doing both jobs, so what people can see and what
    // gets you called in are incapable of disagreeing.
    morph: 0,
    holdLeft: HOLD_MAX,          // seconds of shape left at the current rate
    warnSlip: false, warnGo: false,
    form: null,                  // the genome currently worn, or null for true shape
    genomes: [],                 // everyone whose shape you have taken a copy of
    gi: -1,
    alert: 0, heat: 0,           // station alert 0..3 and the pool it is read off
    carrying: null,              // a body over the shoulder
    busy: null,                  // a take-down in progress
    target: null,                // whoever is under the crosshair
    exposure: 0,                 // the loudest suspicion pointed at you right now
    kills: 0, absorbed: 0, unseen: true,
    objective: 0,
    falling: [],
  };

  /* ---------------------------------------------------------------- */
  /* 1 — forms                                                         */
  /* ---------------------------------------------------------------- */

  /** Copy somebody's shape, either off a live touch or off a body. */
  function genomeOf(n) {
    return {
      name: n.name, title: n.title, role: n.role,
      clearance: ROLE_CLEARANCE[n.role] ?? 0,
      firm: n.job && n.job.tag ? n.job.tag : null,
      from: n.i,
      // the shape is only half of it — a pattern is no use if it comes out
      // in your own colours, so the skin goes in the store with the rest
      skin: n.skin, hair: n.hair, coat: n.coat, pant: n.pant,
      boot: n.boot, glove: n.glove, bald: n.bald,
      armour: n.armour, trimC: n.trimC, visorC: n.visorC,
    };
  }

  function haveGenome(n) { return AL.genomes.some(g => g.from === n.i); }

  function addGenome(n, how) {
    if (haveGenome(n)) { toast(`${n.name} is already in the pattern store.`, 'amber'); return false; }
    AL.genomes.push(genomeOf(n));
    toast(`${how}: ${n.name}, ${n.title}. Pattern held.`, 'green');
    return true;
  }

  /** Put a shape on.  Costs a slug of biomass up front. */
  function wear(g) {
    if (!g) return revert('You let the borrowed shape go.');
    if (AL.biomass < 12) { toast('Not enough of you left to hold a shape.', 'red'); return; }
    AL.biomass -= 6;
    AL.form = g; AL.cohesion = 100; AL.morph = 0;
    AL.holdLeft = HOLD_MAX; AL.warnSlip = false; AL.warnGo = false;
    AL.gi = AL.genomes.indexOf(g);
    toast(`You are ${g.name}, ${g.title}.`, 'green');
    world.emit('mimic:form', g);
  }

  function revert(msg, loud) {
    if (!AL.form) return;
    const p = player.pos;
    AL.form = null; AL.gi = -1;
    AL.cohesion = 0; AL.morph = 1;
    world.emit('mimic:form', null);
    toast(msg || 'The shape comes apart.', loud ? 'red' : 'amber');
    if (loud) {
      // a body folding into something with the wrong number of joints is not
      // a quiet event, and everyone in the room gets a good look at it
      noise(p, 14, 1.4);
      for (const n of NPC.near(p, 12, [])) NPC.spook(n, p, 1.6);
      bump(1.2);
    }
  }

  function cycleForm(dir) {
    if (!AL.genomes.length) { toast('You have taken nobody yet.', 'amber'); return; }
    let i = AL.gi + (dir || 1);
    if (i >= AL.genomes.length || i < -1) i = -1;
    if (i < 0) { revert('Back to your own shape.'); AL.gi = -1; return; }
    wear(AL.genomes[i]);
  }

  /* ---------------------------------------------------------------- */
  /* 1b — you, on screen                                               */
  /* ---------------------------------------------------------------- */
  //
  // npc.js keeps one spare instance in every pool for us.  Driving it is a
  // translation between two opposite conventions and nothing else: the player
  // faces -Z at yaw 0, an NPC body faces +Z, so the avatar always wears
  // player.yaw + PI.  Both store feet, so the position copies straight over.
  //
  // It is drawn whenever the camera is behind you, and *always* during a
  // take-down — the point of the animation is that there is somebody doing it.
  //
  const AV = NPC && NPC.avatar ? NPC.avatar : null;

  if (AV) {
    // one hook for both ends of it: wear() and revert() already announce
    world.on('mimic:form', g => NPC.setAvatarLook(g || null));
  }

  function stepAvatar(dt) {
    if (!AV) return;
    // set before the early returns: a take-down is exactly the moment you
    // most want to see how far gone the shape already is
    AV.morph = AL.morph;
    if (AL.busy) { AV.shown = true; return; }   // stepKill owns the body

    AV.shown = !!player.thirdPerson;
    if (!AV.shown) return;

    AV.pos.copy(player.pos);
    AV.yaw = AV.targetYaw = player.yaw + Math.PI;
    AV.aimPitch = -player.pitch;
    AV.blade = 0;
    AV.killKind = null;
    AV.killU = 0;

    const sp = Math.hypot(player.vel.x, player.vel.z);
    AV.gait = player.sprinting ? 1.5 : 1;

    // `grounded` is not a reliable question to ask here.  The controller
    // clears it every frame and only sets it back when the collider hands
    // back a floor-ish normal, so brushing a wall or a prop drops it for a
    // frame at a time while you are plainly still walking.  Real flight has
    // vertical speed to go with it; everything else is decided by how fast
    // the feet are moving, which is the thing the legs are showing anyway.
    const air = !player.grounded && Math.abs(player.vel.y) > 1.2;

    if (player.seated) {
      AV.anim = 'sit';
    } else if (air) {
      // legs hold whatever phase they were caught at.  A jump is far too
      // short to want a cycle out of, and *assigning* the accumulator here
      // would make every landing restart the walk from the same foot.
      AV.anim = 'walk';
    } else if (sp > 0.15) {
      AV.anim = 'walk';
      // same stride integration the crew use: phase advances with distance,
      // not with time, so the feet stay planted at any speed
      AV.stride += (sp * dt) * 4.4 / AV.gait;
    } else {
      AV.anim = AL.carrying ? 'work' : 'stand';
    }
  }

  /* ---------------------------------------------------------------- */
  /* 2 — perception                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * How wrong you look, right now, to anyone at all.  This is the single
   * number every observer scales their own suspicion by, and it is where all
   * the systems meet: the form you are wearing, the room you are standing in,
   * whether there is a dead florist on your shoulder.
   */
  function threatLevel(room) {
    const p = player.pos;
    let t = 0.20;                                   // even a local gets glanced at

    if (!AL.form) {
      t += 1.85;                                    // a naked mimic is not a person
    } else {
      // The shape coming off is the loudest thing about you and it is on a
      // clock, which is the whole point of the clock: a face buys time, not
      // safety, and standing still does not stop it running out.
      t += AL.morph * 2.60;
      if (AL.morph > 0.55) t += 1.10;               // past here it is not subtle
    }

    if (AL.carrying) t += 1.80;

    // ---- a face is only the costume.  This is the acting, and it is where
    // most of it goes wrong: nobody sprints down a shopping deck, and nobody
    // crouches in the middle of a lit one.
    if (player.sprinting) t += 0.55;
    if (Math.abs(player.vel.y) > 2.2) t += 0.60;
    if (player.crouch) t += SENSE.light(p) > 0.42 ? 0.42 : -0.10;
    if (player.lampOn) t += 0.25;

    // ---- being the wrong person in the right room
    const need = CLEARANCE[room] || 0;
    if (need > 0) {
      const have = Math.max(AL.form ? AL.form.clearance : 0, ECO ? ECO.player.clearance : 0);
      if (have < need) t += 0.75 + (need - have) * 0.55;
    }
    t += contextPenalty(room);

    TELL = t;                                       // everything above is about you

    if (AL.alert >= 2) t += 0.55;                   // the station is looking harder
    t += Math.min(0.45, AL.heat * 0.15);
    return Math.max(0, t);
  }

  /**
   * Clearance is paperwork.  This is the room disagreeing with you in front
   * of witnesses: a fitter on the bridge at four in the morning is a fitter
   * somebody asks about, whatever the tag says.
   */
  function contextPenalty(room) {
    const who = ROOM_WHO[room];
    if (!who) return 0;                             // a concourse takes anybody
    const role = AL.form ? AL.form.role : null;
    let t = who.indexOf(role) >= 0 ? 0 : 0.70;
    const h = world.clock ? world.clock.h : 12;
    if ((h < 6 || h >= 23) && role !== 'guard') t += 0.30;
    return t;
  }

  /**
   * How hard this particular person looks at the face you are wearing.  A
   * stranger takes it as read.  Somebody on the same shift knows how that
   * face walks and what it sounds like tired, and security are paid to look
   * at everybody twice.
   */
  function familiarity(n) {
    const g = AL.form;
    if (!g) return 1.45;
    let f = 1.0;
    if (n.role === g.role) f += 0.40;
    if (g.firm && n.job && n.job.tag === g.firm) f += 0.90;
    if (n.role === 'guard') f += 0.30;
    return f;
  }

  /**
   * The clock on the shape.  Run once a frame rather than once a perception
   * tick, so the bar moves smoothly and the decay is something you feel
   * rather than something you read.
   */
  function stepForm(dt) {
    if (!AL.form) { AL.morph = 1; AL.holdLeft = 0; return; }

    let rate = HOLD_RATE;
    if (player.sprinting) rate *= HOLD_SPRINT;
    else if (player.vel.lengthSq() > 1) rate *= HOLD_MOVE;
    if (AL.carrying) rate *= HOLD_CARRY;
    if (AL.exposure > SUS_GLANCE) rate *= HOLD_WATCH;   // holding a face still, for an audience
    if (AL.alert >= 2) rate *= 1.20;

    AL.cohesion = Math.max(0, AL.cohesion - rate * dt);
    AL.holdLeft = AL.cohesion / rate;

    // flat while the copy is clean, then a straight climb once it gives
    AL.morph = AL.cohesion >= SLIP ? 0
      : Math.min(0.9, (SLIP - AL.cohesion) * 0.9 / SLIP);

    if (AL.cohesion <= 0) { revert('The shape lets go of you.', true); return; }

    if (AL.cohesion < SLIP && !AL.warnSlip) {
      AL.warnSlip = true;
      toast('It is starting to come off you. Find a body.', 'amber');
    }
    if (AL.cohesion < 18 && !AL.warnGo) {
      AL.warnGo = true;
      toast('You cannot hold this shape much longer.', 'red');
    }
  }

  /** Deck light plus your own posture: how easy you are to pick out. */
  function visibility() {
    // sense.js owns the deck lighting now - windows tracking the day cycle,
    // fixtures tracking the reactor, and a dozen pockets darker than the room
    // they sit in.  Standing behind the container stacks is finally worth
    // something measurable instead of being worth exactly what the Hub is.
    let v = 0.28 + 0.88 * SENSE.light(player.pos);
    if (player.crouch) v *= 0.62;
    if (player.lampOn) v = Math.min(1.35, v + 0.45);   // your own lamp gives you away
    return v;
  }

  let slice = 0, acc = 0;

  const ASK = [
    'Sorry - do I know you?', 'You alright there?', 'That your deck?',
    'Have we met?', 'You look a bit off.',
  ];
  const CHAL = [
    'Hold it. Where are you posted?', 'Stop there. Show me your tag.',
    'You. Stand still.', 'Not so fast - name and section.',
  ];
  let li = 0;

  /** Coming back down the ladder: undo whatever the rung above put in. */
  function settle(n, lvl) {
    if (lvl < AW.ALARM) n.alerted = false;
    if (lvl < AW.SUSPECT) { n.checking = false; n.challenged = 0; }
    if (lvl < AW.CURIOUS) { n.staring = false; n.fled = false; }
  }

  /**
   * Walk one observer's doubt back down.  `scale` multiplies the base fade: 1
   * when you are simply out of their sight, and rather more than that when
   * they are looking straight at you and finding nothing to hold on to.
   */
  function cool(n, scale) {
    if (n.sus) n.sus = Math.max(0, n.sus - SUS_DECAY * TICK * SLICE * scale);
    const was = n.aw || 0;
    const now = SENSE.grade(n);
    if (now < was) settle(n, now);
    if (n.sus < 0.05 && n.act === 'investigate') n.checkAt = 0;      // give up, re-plan
    // divert() raises this flag directly and settle() only lowers it on the
    // way down a ladder the guard may never have climbed, so it stuck on and
    // left half the watch permanently on edge over nothing.
    if (n.sus < 0.05 && n.alerted && !n.fight && !n.call) n.alerted = false;
  }

  function perceive(dt) {
    const p = player.pos;
    const room = SENSE.roomAt(p);
    const threat = threatLevel(room);
    // The person you are being, if they are still walking around being them.
    // Two of somebody is not a suspicion problem, it is an arithmetic one, so
    // anybody stood near the original gets a very large thumb on the scale.
    let twin = AL.form && AL.form.from >= 0 ? pop[AL.form.from] : null;
    if (twin && (twin.i !== AL.form.from || twin.dead || twin.away || twin === AL.carrying)) twin = null;
    const vis = visibility();
    let worst = 0, seenBy = null;

    slice = (slice + 1) % SLICE;

    for (let i = slice; i < pop.length; i += SLICE) {
      const n = pop[i];
      if (n.away || n.dead || n === AL.carrying) continue;

      const R = n.role === 'guard' ? SEE_R_GUARD : SEE_R;
      // One number, and sense.js has folded everything into it: how squarely
      // they are looking at you, how much of you is clear of cover at head,
      // chest and both shoulders, and how far off they are standing.  A rail
      // across your knees now costs them a quarter of you instead of all of
      // you, and a crate you are actually behind costs them the rest.
      const shown = SENSE.view(n, p, { crouch: player.crouch, range: R });

      if (shown > 0) {
        let mul = familiarity(n);
        if (twin && n !== twin && n.pos.distanceToSquared(twin.pos) < 240) mul += 2.4;
        const gain = threat * vis * shown * (ROLE_THREAT[n.role] || 1) * mul;
        const net = gain - SUS_TOL;
        if (net > 0) {
          // A clean copy in the open used to climb to certainty in thirteen
          // seconds purely on the standing-there term, which pinned the zone
          // at maximum alert for ever and had the whole watch chasing a man
          // doing nothing.  A tell has to exist before doubt can grow past a
          // second look: the shape slipping, a body over your shoulder, a
          // sprint, the wrong badge for the room, two of somebody.  Without
          // one of those the ceiling is a glance.
          const cap = TELL < SUS_NAMEABLE ? SUS_GLANCE * 0.9 : 2.4;
          n.sus = Math.min(cap, (n.sus || 0) + net * TICK * SLICE * SUS_RATE);
          n.lastSeen = n.lastSeen || new THREE.Vector3();
          n.lastSeen.copy(p);
          n.seenAt = world.time;
          const was = n.aw || 0;
          const now = SENSE.grade(n);
          if (now > was) climb(n, now);
          else if (now >= AW.SUSPECT) hold(n, now);
          if (n.sus > worst) { worst = n.sus; seenBy = n; }
          continue;
        }
        // looked straight at you and saw nothing worth a second thought
        cool(n, 1 + (-net) * 3);
        if (n.sus > worst) { worst = n.sus; seenBy = n; }
        continue;
      }
      cool(n, 1);                                  // nothing to see; the memory fades
    }

    AL.exposure = Math.max(AL.exposure * 0.9, worst);
    AL.unseen = worst < SUS_GLANCE;

    // The shape used to grow back whenever nobody was watching, which meant
    // a quiet corner was a cure and a face was permanent.  stepForm owns the
    // decay now and it only ever runs one way; all that happens here is that
    // exposure is recorded, so a crowded deck costs you the shape faster than
    // an empty corridor does.
    if (seenBy && worst > SUS_CALL) callIn(seenBy);
  }

  /**
   * Somebody has moved up a rung.  This is the half of the system the player
   * actually reads, because it is the half that happens in front of them.
   * Nobody on this station used to do anything at all about you; now every
   * step up has a body language of its own, and the one in the middle costs
   * you your distance.
   */
  function climb(n, lvl) {
    const SEC = world.security;
    const guard = n.role === 'guard';

    if (lvl === AW.CURIOUS) {
      // Stop what you are doing and look.  This used to be a one-in-four dice
      // roll, which is exactly why nothing ever seemed to register: three
      // times out of four the station simply did not care.  If you are odd
      // enough to be noticed, you are noticed.
      n.staring = true;
      n.pauseUntil = world.time + 2.6;
      n.targetYaw = Math.atan2(player.pos.x - n.pos.x, player.pos.z - n.pos.z);
      return;
    }

    if (lvl === AW.SUSPECT) {
      // A look from across the concourse does not settle it, so they come
      // over.  This is the single biggest thing that was missing: somebody
      // unsure about you now closes the distance and makes you deal with
      // them, so walking away is a decision with a price on it rather than a
      // free win.
      n.staring = false;
      n.checking = true;
      n.checkPointed = world.time;
      if (guard) n.alerted = true;
      if (NPC.approach(n, player.pos, guard ? 24 : 15) && world.time - (n.challenged || -99) > 12) {
        n.challenged = world.time;
        toast(`${n.name}: ${guard ? CHAL[(li++) % CHAL.length] : ASK[(li++) % ASK.length]}`,
              guard ? 'amber' : '');
      }
      return;
    }

    if (lvl === AW.ALARM) {
      n.checking = false;
      if (!SEC) { bump(1.0); return; }
      if (guard) {
        n.alerted = true;
        const z = SEC.zoneOf(player.pos);
        // a deck that is already being searched does not need telling twice;
        // the carbine comes up instead
        if (z && z.level >= 2) { SEC.engage(n, player.pos); return; }
        if (!n.call && !n.fight) { SEC.beginCall(n, player.pos); bump(0.2); }
      } else {
        n.fled = true;
        NPC.spook(n, player.pos, 0.3);
        SEC.report(SEC.zoneAt(player.pos), player.pos, 0.5, `${n.name} is backing away`, n);
        for (const o of NPC.guardsNear(n.pos, 26)) NPC.spook(o, player.pos, 0.8);
      }
      return;
    }

    if (lvl === AW.HOSTILE && SEC) {
      if (guard) SEC.engage(n, player.pos);
      else { n.fled = true; NPC.spook(n, player.pos, 1.2); }
    }
  }

  /**
   * Still on the same rung and still looking at you.  Keep whatever they are
   * doing pointed at where you are now rather than where you were when they
   * set off, so backing away slowly does not shake somebody off.
   */
  function hold(n, lvl) {
    if (n.checking && world.time - (n.checkPointed || 0) > 1.4) {
      n.checkPointed = world.time;
      NPC.approach(n, player.pos, n.role === 'guard' ? 24 : 15);
    }
  }

  let lastCall = -99;
  /** Certainty, not suspicion. Whatever they have, they act on it now. */
  function callIn(n) {
    const SEC = world.security;
    if (world.time - lastCall < 8) return;
    lastCall = world.time;
    if (!SEC) { bump(1.0); return; }
    if (n.role === 'guard') {
      if (!n.call && !n.fight) SEC.beginCall(n, player.pos);
      return;
    }
    SEC.report(SEC.zoneAt(player.pos), player.pos, 0.9, `${n.name} is shouting for security`, n);
  }

  function bump(x) { AL.heat = Math.min(4.2, AL.heat + x); }

  function stepAlert(dt) {
    AL.heat = Math.max(0, AL.heat - dt * (AL.heat > 2 ? 0.035 : 0.055));
    const lvl = AL.heat >= 3 ? 3 : AL.heat >= 1.7 ? 2 : AL.heat >= 0.75 ? 1 : 0;
    if (lvl !== AL.alert) {
      const up = lvl > AL.alert;
      AL.alert = lvl;
      world.flags.alarm = lvl >= 2;
      world.applyLighting && world.applyLighting();
      if (up && lvl === 1) toast('Security net: chatter. Somebody is uneasy.', 'amber');
      if (up && lvl === 2) toast('STATION ALERT — security sweeping the decks.', 'red');
      if (up && lvl === 3) toast('LOCKDOWN — every post is looking for you.', 'red');
      if (!up && lvl === 0) toast('The net goes quiet again.', 'green');
      world.emit('mimic:alert', lvl);
    }
  }

  /** Sound, which does not care about walls. */
  function noise(pos, r, amount) {
    for (const n of NPC.near(pos, r, [])) {
      const d = n.pos.distanceTo(pos);
      NPC.spook(n, pos, amount * (1 - d / r));
    }
  }

  /* ---------------------------------------------------------------- */
  /* 4 — bodies                                                        */
  /* ---------------------------------------------------------------- */

  //
  // A body left on the deck is a clock.  The first person to walk past one
  // with a clear line to it starts screaming, and from there it is the guards'
  // problem, and then yours.
  //
  // The finder itself lives in security.js now.  There were two of them,
  // reaching different conclusions from different geometry, and the one that
  // used to live here was the cruder of the pair: a clear line between two
  // pairs of feet, which meant a body tucked behind a crate was found and one
  // lying in the open behind a low rail sometimes was not.  This end just
  // reacts to the verdict.
  world.on('sec:bodyFound', ({ body, by }) => {
    body.foundBy = by;
    toast(`${by.name} has found ${body.name}.`, 'red');
    noise(body.pos, 20, 1.5);
    bump(1.35);
    for (const g of NPC.guardsNear(body.pos, 45).slice(0, 3)) NPC.divert(g, body.pos, 40);
  });

  /** Pick a body up.  Slow, loud if seen, and the only way to hide one. */
  function shoulder(v) {
    if (AL.carrying) { dropBody(); return; }
    if (!v || !v.dead || v.disposed) return;
    AL.carrying = v;
    v.anim = 'lie';
    player.moveScale = 0.6;
    toast(`${v.name} is over your shoulder. Find somewhere for them.`, 'amber');
  }

  function dropBody() {
    const v = AL.carrying;
    if (!v) return;
    AL.carrying = null;
    player.moveScale = 1;
    v.pos.copy(player.pos);
    v.pos.y = player.pos.y;
    v.anim = 'dead';
    v.found = false;
    toast(`You set ${v.name} down.`, '');
  }

  /**
   * Somewhere for them.  Anywhere the deck drops away more than four metres
   * behind you does the job — the arcade rails, the cargo well, the reactor
   * gantries — and the collider is what decides whether it does.
   */
  function dropsAway(from, yaw, dist) {
    _a.set(from.x + Math.sin(yaw) * dist, from.y + 1.0, from.z + Math.cos(yaw) * dist);
    _b.copy(_a); _b.y -= 4.5;
    return !col.losBlocked(_a, _b);
  }

  /**
   * The other kind of somewhere.  Every locker aboard will take a body, and
   * the station has a great many lockers — which turns the whole question
   * from `is there a rail near this corpse` into `can you get it as far as
   * the nearest cabinet before somebody walks round the corner`.
   */
  function stowCarried() {
    const v = AL.carrying;
    const SN = world.sense;
    if (!v || !SN) return false;
    const st = SN.nearestStash(player.pos, 3.0);
    if (!st) return false;
    AL.carrying = null;
    player.moveScale = 1;
    st.body = v;
    v.stashed = true;
    v.found = false;
    v.pos.copy(st.pos);
    NPC.dispose(v);                       // off the deck; the locker keeps it
    toast(`${v.name} folds into the locker. It shuts.`, 'green');
    noise(player.pos, 6, 0.4);
    return true;
  }

  function disposeCarried() {
    const v = AL.carrying;
    if (!v) return false;
    if (stowCarried()) return true;       // a cabinet at arm's length wins
    if (!dropsAway(player.pos, player.yaw, 1.4)) {
      toast('Nowhere for them here. Find a rail, a well, or a locker.', 'amber');
      return false;
    }
    AL.carrying = null;
    player.moveScale = 1;
    v.pos.set(player.pos.x + Math.sin(player.yaw) * 1.4, player.pos.y + 0.4,
      player.pos.z + Math.cos(player.yaw) * 1.4);
    v.anim = 'falling';
    AL.falling.push({ n: v, vy: -1.2, t: 0 });
    toast(`${v.name} goes over. Nobody saw where.`, 'green');
    noise(player.pos, 8, 0.5);
    return true;
  }

  function stepFalling(dt) {
    for (let i = AL.falling.length - 1; i >= 0; i--) {
      const f = AL.falling[i];
      f.t += dt; f.vy -= 19 * dt;
      f.n.pos.y += f.vy * dt;
      if (f.t > 2.2 || f.n.pos.y < -30) {
        NPC.dispose(f.n);
        AL.falling.splice(i, 1);
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* 5 — take-downs                                                    */
  /* ---------------------------------------------------------------- */

  /** Whoever the crosshair is on, if they are close enough to touch. */
  function pickTarget() {
    const p = player.pos;
    const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
    let best = null, bs = -1;
    for (const n of pop) {
      if (n.away || n.hidden || n === AL.carrying) continue;
      const dx = n.pos.x - p.x, dz = n.pos.z - p.z, dy = n.pos.y - p.y;
      const d = Math.hypot(dx, dz);
      if (d > REACH + 0.9 || Math.abs(dy) > 2.2) continue;
      const dot = (dx / (d || 1)) * fx + (dz / (d || 1)) * fz;
      if (dot < CONE) continue;
      const s = dot * 2 + (1 - d / (REACH + 0.9));
      if (s > bs) { bs = s; best = n; }
    }
    return best;
  }

  /** Are you behind them?  Everything quiet depends on the answer. */
  function fromBehind(n) {
    const dx = player.pos.x - n.pos.x, dz = player.pos.z - n.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    return ((dx / d) * Math.sin(n.yaw) + (dz / d) * Math.cos(n.yaw)) < -0.10;
  }

  /**
   * Which take-down the geometry gives you.  You do not choose it; where you
   * are standing chooses it, which is the whole reason to bother approaching
   * from the right side.
   */
  function chooseKind(n) {
    const behind = fromBehind(n);
    if (behind && dropsAway(n.pos, player.yaw, 2.0)) return 'toss';
    if (behind) return n.role === 'guard' ? 'snap' : 'silent';
    return 'strike';
  }

  function assassinate(n) {
    if (!n || n.dead || AL.busy || AL.carrying) return false;
    if (AL.biomass < BIO_KILL + 4) { toast('Not enough of you left for that.', 'red'); return false; }
    const kind = chooseKind(n);
    const T = TAKEDOWNS[kind];

    AL.biomass -= BIO_KILL;
    AL.kills++;
    NPC.kill(n, { quiet: kind !== 'strike' });
    n.anim = 'grabbed';
    n.killPhase = 0;
    n.killKind = kind;                    // both halves read the same track
    n.killU = 0;

    // hold them where the camera can see it happen
    const yaw = player.yaw + Math.PI;
    n.yaw = n.targetYaw = kind === 'strike' ? yaw + Math.PI : yaw;
    n.pos.set(player.pos.x - Math.sin(player.yaw) * 0.95, n.pos.y,
      player.pos.z - Math.cos(player.yaw) * 0.95);

    AL.busy = {
      kind, victim: n, t: 0, dur: T.dur,
      home: player.pos.clone(), yaw: player.yaw, pitch: player.pitch,
      side: rnd() < 0.5 ? -1 : 1,
    };
    player.enabled = false;
    world.emit('mimic:kill', { npc: n, kind });
    toast(T.label.toUpperCase(), kind === 'strike' ? 'red' : 'amber');
    return true;
  }

  /**
   * The camera for it.  player.enabled is off, so the rig is ours: swing out
   * to the victim's shoulder, hold, then walk it back to the eye position the
   * player left off at, so control comes back exactly where it went away.
   */
  function stepKill(dt) {
    const K = AL.busy;
    K.t += dt;
    const u = Math.min(1, K.t / K.dur);
    const v = K.victim;
    const T = TAKEDOWNS[K.kind];
    v.killPhase = Math.min(1, Math.max(0, (u - 0.45) / 0.5));
    v.killKind = K.kind;
    v.killU = u;

    // and you.  One shared u drives both poses, so the arm that closes on the
    // throat and the throat it closes on are reading the same clock.  The
    // victim is pinned 0.95 m out, which is a body's length too far for a
    // hand, so the mimic steps into it over the opening beat and stays there.
    if (AV) {
      AV.shown = true;
      AV.anim = 'killer';
      AV.killKind = K.kind;
      AV.killU = u;
      AV.bladeSide = K.side > 0 ? 1 : 0;
      const lunge = 0.35 * Math.min(1, u / 0.22);
      AV.pos.set(K.home.x - Math.sin(K.yaw) * lunge, K.home.y,
        K.home.z - Math.cos(K.yaw) * lunge);
      AV.yaw = AV.targetYaw = K.yaw + Math.PI;
    }

    // keep the body pinned in front of you for the length of it
    if (K.kind !== 'toss' || u < 0.75) {
      v.pos.x = K.home.x - Math.sin(K.yaw) * 0.95;
      v.pos.z = K.home.z - Math.cos(K.yaw) * 0.95;
    }

    const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    const orbit = K.yaw + Math.PI + K.side * (0.9 - 0.5 * ease);
    const r = 2.35 - 0.55 * ease;
    _a.set(v.pos.x + Math.sin(orbit) * r, v.pos.y + 1.85 - 0.25 * ease, v.pos.z + Math.cos(orbit) * r);
    _b.set(v.pos.x, v.pos.y + 1.15, v.pos.z);

    // ease out of the shot rather than cutting, over the last fifth
    const back = u > 0.8 ? (u - 0.8) / 0.2 : 0;
    if (back > 0) {
      _c.set(K.home.x, K.home.y + 1.64, K.home.z);
      _a.lerp(_c, back * back);
      _c.set(K.home.x - Math.sin(K.yaw) * 2, K.home.y + 1.3, K.home.z - Math.cos(K.yaw) * 2);
      _b.lerp(_c, back * back);
    }

    world.rig.position.copy(_a);
    _m.lookAt(_a, _b, _up);
    _q.setFromRotationMatrix(_m);
    world.rig.quaternion.slerp(_q, Math.min(1, dt * 16));

    if (u >= 1) {
      v.anim = K.kind === 'toss' ? 'falling' : 'dead';
      v.killPhase = 1;
      if (K.kind === 'toss') {
        v.pos.x = K.home.x - Math.sin(K.yaw) * 2.0;
        v.pos.z = K.home.z - Math.cos(K.yaw) * 2.0;
        AL.falling.push({ n: v, vy: -0.6, t: 0 });
      }
      noise(v.pos, T.noise, T.heat);
      bump(T.heat * 0.5);
      player.pos.copy(K.home);
      player.enabled = true;
      AL.busy = null;
      if (AV) {
        AV.anim = 'stand';
        AV.killKind = null; AV.killU = 0; AV.blade = 0;
        AV.shown = !!player.thirdPerson;
      }
    }
  }

  /** Take a body apart and put it where it belongs, which is inside you. */
  function absorb(v) {
    if (!v || !v.dead || v.disposed) return false;
    if (!haveGenome(v)) AL.genomes.push(genomeOf(v));
    AL.biomass = Math.min(140, AL.biomass + BIO_ABSORB);
    AL.absorbed++;
    // fresh material is the only thing in the game that puts a shape back
    // together, which is why the hunger and the disguise are one meter
    if (AL.form) {
      AL.cohesion = 100; AL.morph = 0; AL.holdLeft = HOLD_MAX;
      AL.warnSlip = false; AL.warnGo = false;
    }
    if (AL.carrying === v) { AL.carrying = null; player.moveScale = 1; }
    NPC.dispose(v);
    noise(v.pos, 5, 0.35);
    toast(`${v.name} is gone. Pattern held, ${Math.round(AL.biomass)} biomass.`, 'green');
    world.emit('mimic:absorb', v);
    return true;
  }

  /* ---------------------------------------------------------------- */
  /* 6 — hands: the contextual key                                     */
  /* ---------------------------------------------------------------- */

  //
  // R is the whole close-quarters verb set, resolved off what is in front of
  // you: a body absorbs, a live back gets its pockets gone through or its
  // pattern copied, a shop till gets emptied if nobody is watching.
  //

  let scanN = null, scanT = 0;

  function nearestFirmCounter() {
    if (!ECO) return null;
    let best = null, bd = 3.4;
    for (const f of ECO.list) {
      if (!f.counter) continue;
      const d = f.counter.pos.distanceTo(player.pos);
      if (d < bd) { bd = d; best = f; }
    }
    return best;
  }

  function handAction() {
    const t = AL.target;
    if (t && t.dead && !t.disposed) return { kind: 'absorb', n: t };
    if (t && !t.dead) {
      if (!haveGenome(t)) return { kind: 'scan', n: t };
      if (fromBehind(t) && ECO && (t.wallet || 0) > 0) return { kind: 'pick', n: t };
      return { kind: 'scan', n: t };
    }
    const f = nearestFirmCounter();
    if (f && f.till > 0) return { kind: 'till', f };
    return null;
  }

  function beginHand() {
    const a = handAction();
    if (!a) { toast('Nothing within reach.', ''); return; }
    if (a.kind === 'absorb') { absorb(a.n); return; }
    if (a.kind === 'till') { robTill(a.f); return; }
    if (a.kind === 'pick') { pickpocket(a.n); return; }
    scanN = a.n; scanT = 0;                       // scanning is the only held one
  }

  function stepScan(dt) {
    if (!scanN) return;
    if (scanN.dead || scanN.away || scanN.pos.distanceTo(player.pos) > REACH + 0.9) { scanN = null; return; }
    scanT += dt;
    // touching a living person is a risk in itself: they feel it
    NPC.spook(scanN, player.pos, dt * 0.28);
    world.emit('prompt', `reading ${scanN.name} — ${Math.round(scanT / 1.3 * 100)}%`);
    if (scanT >= 1.3) {
      addGenome(scanN, 'Touch-read');
      NPC.spook(scanN, player.pos, 0.5);
      scanN = null;
    }
  }

  function pickpocket(n) {
    if (!ECO) return;
    const r = ECO.pickpocket(n);
    if (!r.ok) { toast(r.why, ''); return; }
    toast('Lifted ' + r.text + '.', 'green');
    // if anyone else has a line on it, that is a problem
    for (const o of NPC.near(n.pos, 8, [])) {
      if (o === n) continue;
      if (!col.losBlocked(o.pos, player.pos)) NPC.spook(o, player.pos, 0.55);
    }
    NPC.spook(n, player.pos, 0.35);
  }

  function robTill(f) {
    if (!ECO) return;
    const r = ECO.robTill(f);
    if (!r.ok) { toast(r.why, ''); return; }
    toast(r.text + '. They will notice by the hour.', 'green');
    bump(0.4);
    noise(player.pos, 9, 0.7);
  }

  /* ---------------------------------------------------------------- */
  /* 7 — buying, and the ledger                                        */
  /* ---------------------------------------------------------------- */

  function shopScreen() {
    if (!ECO) return;
    const f = nearestFirmCounter();
    if (!f) { toast('Stand at a counter first.', ''); return; }
    const goods = ECO.goodsAt(f.tag);
    const price = ECO.priceOf(f);
    const lines = [];
    lines.push(`${f.shuttered ? 'SHUTTERED — nobody is serving.' : f.keeper ? f.keeper.name + ' is behind the counter.' : 'Nobody is behind the counter.'}`);
    lines.push('');
    lines.push(`1 . ${f.goods} — C${price}   (stock ${Math.round(f.stock)}/${f.cap})`);
    goods.forEach((g, i) => lines.push(`${i + 2} . ${g.name} — C${g.price}`));
    lines.push('');
    lines.push(`You are carrying C${ECO.player.credits}. Press the number to buy, E to walk away.`);
    shopFirm = f; shopGoods = goods;
    world.emit('screen', { title: f.name, sub: 'counter', body: lines.join('\n') });
  }

  let shopFirm = null, shopGoods = [];

  function buyIndex(i) {
    if (!shopFirm || !ECO) return;
    if (i === 0) {
      const r = ECO.buy(shopFirm);
      toast(r.ok ? r.text : r.why, r.ok ? 'green' : 'amber');
    } else {
      const g = shopGoods[i - 1];
      if (!g) return;
      const r = ECO.buyGood(g);
      toast(r.ok ? r.text : r.why, r.ok ? 'green' : 'amber');
    }
    shopScreen();
  }

  function ledgerScreen() {
    if (!ECO) return;
    const L = ECO.ledger;
    const body = [
      `credits C${ECO.player.credits}   clearance ${Math.max(ECO.player.clearance, AL.form ? AL.form.clearance : 0)}`,
      `earned C${ECO.player.earned}   spent C${ECO.player.spent}   lifted C${ECO.player.stolen}`,
      '',
      ...(L.length ? L.slice().reverse().map(e => `${e.t}  ${e.text}  ${e.delta > 0 ? '+' : ''}${e.delta}`)
        : ['Nothing on the books yet.']),
    ].join('\n');
    world.emit('screen', { title: 'LEDGER', sub: 'station account, personal side', body });
  }

  /* ---------------------------------------------------------------- */
  /* 8 — objectives                                                    */
  /* ---------------------------------------------------------------- */

  //
  // Not a quest log.  Five things worth doing in order, each of which is only
  // reachable through the systems above: a face, then money, then paper, then
  // the two rooms the station does not let strangers into.
  //
  const OBJECTIVES = [
    { text: 'Take a second face before this one goes. Get behind somebody and hold R.', done: () => AL.genomes.length > 1 },
    { text: 'Raise C300. Pockets, tills, or an honest shift.', done: () => ECO && ECO.player.credits >= 300 },
    { text: 'Buy a maintenance pass at Salvage Row.', done: () => ECO && ECO.player.clearance >= 2 },
    { text: 'Get inside the data centre without being called in.', done: () => roomAt(player.pos) === 'SERVER' && AL.alert < 2 },
    { text: 'Buy a security codekey, then walk onto the bridge.', done: () => roomAt(player.pos) === 'BRIDGE' && AL.alert < 3 },
    { text: 'You have the run of the station. See how long you keep it.', done: () => false },
  ];

  let objT = 0;
  function stepObjectives(dt) {
    objT += dt;
    if (objT < 1) return;
    objT = 0;
    const o = OBJECTIVES[AL.objective];
    if (o && o.done()) {
      AL.objective = Math.min(OBJECTIVES.length - 1, AL.objective + 1);
      toast('— ' + OBJECTIVES[AL.objective].text, 'green');
    }
  }

  /* ---------------------------------------------------------------- */
  /* 9 — input                                                         */
  /* ---------------------------------------------------------------- */

  const toast = (text, kind) => world.emit('toast', { text, kind: kind || '' });

  let qDown = 0;

  window.addEventListener('keydown', e => {
    if (e.repeat) return;
    if (world.paused) {
      // number keys are live while a counter is open
      if (shopFirm && e.code.startsWith('Digit')) {
        const i = +e.code.slice(5) - 1;
        if (i >= 0) { buyIndex(i); e.preventDefault(); }
      }
      return;
    }
    if (world.spectator && world.spectator.active) return;
    switch (e.code) {
      case 'KeyR': beginHand(); break;
      case 'KeyC': player.crouch = !player.crouch; break;
      case 'KeyQ': qDown = world.time; break;
      case 'KeyX':
        if (AL.carrying) { if (!disposeCarried()) dropBody(); }
        else if (AL.target && AL.target.dead && !AL.target.disposed) shoulder(AL.target);
        else toast('Nothing to carry.', '');
        break;
      case 'KeyT': shopScreen(); break;
      case 'KeyJ': ledgerScreen(); break;
      case 'KeyK':
        if (ECO && AL.form && AL.form.role !== 'visitor') {
          const r = ECO.workShift(AL.form.role);
          toast(r.ok ? 'Four hours as ' + AL.form.title + '. ' + r.text + '.' : r.why, r.ok ? 'green' : 'amber');
        } else toast('You would need somebody else’s job for that.', '');
        break;
    }
  });

  window.addEventListener('keyup', e => {
    if (e.code === 'KeyR') { scanN = null; world.emit('prompt', ''); }
    if (e.code === 'KeyQ') {
      if (world.time - qDown > 0.55) revert('Back to your own shape.');
      else cycleForm(1);
      qDown = 0;
    }
  });

  window.addEventListener('mousedown', e => {
    if (e.button !== 0 || world.paused || !player.locked) return;
    if (world.spectator && world.spectator.active) return;
    if (interact && interact.carried) return;       // that click is a throw
    if (AL.busy) return;
    const t = AL.target;
    if (t && !t.dead) assassinate(t);
  });

  world.on('screenClosed', () => { shopFirm = null; });

  /* ---------------------------------------------------------------- */
  /* 10 — the frame                                                    */
  /* ---------------------------------------------------------------- */

  let hudT = 0;

  world.onUpdate(dt => {
    if (world.paused) return;

    stepAvatar(dt);

    if (AL.busy) { stepKill(dt); stepFalling(dt); return; }

    AL.target = pickTarget();

    // biomass burns while you are wearing somebody
    if (AL.form) {
      const moving = player.vel.lengthSq() > 1;
      AL.biomass -= (BIO_IDLE + (moving ? BIO_MOVE : 0)) * dt;
      if (AL.biomass <= 0) { AL.biomass = 0; revert('You have run out of yourself.', true); }
    } else if (AL.biomass < 100) {
      AL.biomass = Math.min(100, AL.biomass + dt * 0.6);   // your own shape is cheap
    }

    if (AL.carrying) {
      const v = AL.carrying;
      v.pos.set(player.pos.x + Math.sin(player.yaw) * 0.35, player.pos.y + 1.05,
        player.pos.z + Math.cos(player.yaw) * 0.35);
      v.yaw = player.yaw;
      v.found = false;
    }

    stepForm(dt);
    stepScan(dt);
    stepFalling(dt);
    stepAlert(dt);
    stepObjectives(dt);

    acc += dt;
    if (acc >= TICK) { acc = 0; perceive(TICK); }


    // the reach prompt, so R and F are never a guess
    if (!scanN) {
      const a = handAction();
      const t = AL.target;
      if (t && t.dead && !t.disposed) {
        world.emit('prompt', AL.carrying === t ? 'X drop them' : 'R absorb · X carry');
      } else if (a && a.kind === 'scan') world.emit('prompt', `hold R to read ${a.n.name}`);
      else if (a && a.kind === 'pick') world.emit('prompt', `R pick ${a.n.name}’s pocket`);
      else if (a && a.kind === 'till') world.emit('prompt', `T buy · R empty the ${a.f.name} till`);
      else if (AL.carrying) world.emit('prompt', 'X drop them over a rail');
    }

    hudT += dt;
    if (hudT >= 0.2) {
      hudT = 0;
      world.emit('mimic', {
        biomass: AL.biomass, cohesion: AL.cohesion, alert: AL.alert,
        morph: AL.morph, hold: AL.holdLeft, holdMax: HOLD_MAX,
        exposure: AL.exposure, form: AL.form, genomes: AL.genomes.length,
        credits: ECO ? ECO.player.credits : 0,
        clearance: Math.max(ECO ? ECO.player.clearance : 0, AL.form ? AL.form.clearance : 0),
        carrying: AL.carrying ? AL.carrying.name : null,
        objective: OBJECTIVES[AL.objective].text,
        kills: AL.kills,
      });
    }
  });

  /* ---------------------------------------------------------------- */
  /* 10 — how you came aboard                                          */
  /* ---------------------------------------------------------------- */
  //
  // Nobody walks onto a station like this in their own shape and gets past
  // the first checkpoint, so the first face was taken before the game starts:
  // on the shuttle, off a contract hire whose ticket said fitter and who
  // nobody aboard has ever met.  There is no original to run into because
  // there is not enough of them left to be anywhere.  What matters is that
  // the clock is already running when the player takes their first step -
  // the opening move of the game is finding the second face, not the first.
  function seedForm() {
    const g = {
      name: 'Ivo Sarn', title: 'contract fitter', role: 'crew',
      clearance: ROLE_CLEARANCE.crew, firm: null,
      from: -1,
      skin: '#c2a184', hair: '#2b201a', coat: '#3c4a58', pant: '#39404a',
      boot: '#21201f', glove: '#59616b', bald: false,
      armour: null, trimC: null, visorC: null,
    };
    AL.genomes.push(g);
    AL.form = g; AL.gi = 0;
    AL.cohesion = 100; AL.morph = 0; AL.holdLeft = HOLD_MAX;
    world.emit('mimic:form', g);
  }
  seedForm();

  // API, for main.js, the console, and anything that wants to poke it
  Object.assign(AL, {
    wear, revert, cycleForm, absorb, assassinate, shoulder, dropBody,
    disposeCarried, stowCarried, addGenome, shopScreen, ledgerScreen, roomAt, noise, bump,
    OBJECTIVES,
  });
  world.alien = AL;
  return AL;
}
