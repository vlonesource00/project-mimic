// player.js — first-person capsule controller.
//
// The capsule is two spheres (feet + head) pushed out of the baked triangle
// collider every frame.  Two spheres rather than a swept capsule keeps the maths
// trivial and, because the station is built from axis-aligned slabs, is
// indistinguishable in practice.
//
import * as THREE from 'three';
import { makeContactResult } from './collider.js';

const R = 0.38;          // capsule radius
const FEET = 0.42;       // feet sphere centre above the floor
const HEAD = 1.32;       // head sphere centre above the floor
const EYE = 1.64;
const GRAV = 19.0;
const JUMP = 6.6;

const _f = new THREE.Vector3();
const _h = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _rgt = new THREE.Vector3();
const _wish = new THREE.Vector3();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _ca = new THREE.Vector3();
const _cb = new THREE.Vector3();

export class Player {
  constructor(world, dom) {
    this.world = world;
    this.dom = dom;
    this.pos = new THREE.Vector3(0, 1, -6);
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.enabled = true;          // spectator mode switches this off
    this.grounded = false;
    this.res = makeContactResult();
    this.keys = Object.create(null);
    this.bob = 0;
    this.bobAmt = 0;
    this.locked = false;
    // Third person.  Not a debug view — a mimic that can be anybody has an
    // obvious reason to want to look at what it currently is, and the kill
    // animations are only worth having if there is something to watch them
    // from.  camDist is eased separately from camWant so walking into a
    // corridor pulls the camera in fast and leaving it lets go slowly.
    this.thirdPerson = false;
    this.camWant = 3.1;
    this.camDist = 0;
    this.seated = null;
    this.scoped = null;
    this.fov = 72;
    this.targetFov = 72;
    this.sensitivity = 0.0022;
    this.landShake = 0;
    // Two dials the mimic turns: crouching drops the eye and halves the pace,
    // and moveScale is whatever else is slowing you down — a body over your
    // shoulder, a form that does not fit, a leg you have not finished growing.
    this.crouch = false;
    this.crouchAmt = 0;
    this.moveScale = 1;
    this.sprintAllowed = true;

    world.playerPos = this.pos.clone();
    world.player = this;

    this._buildLamp();
    this._bind();

    world.on('sit', s => this.sit(s));
    world.on('scope', s => this.scope(s));
    world.on('teleport', p => { this.pos.copy(p); this.vel.set(0, 0, 0); });
  }

  /* ---------------- setup ---------------- */

  _buildLamp() {
    const l = new THREE.SpotLight(0xfff4e0, 0, 26, 0.55, 0.45, 1.2);
    l.position.set(0.18, -0.12, 0.1);
    const t = new THREE.Object3D();
    t.position.set(0.18, -0.12, -8);
    this.world.rig.add(l, t);
    l.target = t;
    this.lamp = l;
    this.lampOn = false;
  }

  toggleView() {
    this.thirdPerson = !this.thirdPerson;
    this.world.emit('view', this.thirdPerson);
    this.world.emit('toast', { text: this.thirdPerson ? 'Third person' : 'First person', kind: 'amber' });
  }

  _bind() {
    const dn = e => {
      if (e.repeat) return;
      this.keys[e.code] = true;
      if (e.code === 'KeyF') this.toggleLamp();
      if (e.code === 'KeyZ') this.toggleView();
      if (e.code === 'Space' && this.locked) e.preventDefault();
    };
    const up = e => { this.keys[e.code] = false; };
    window.addEventListener('keydown', dn);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', () => { for (const k in this.keys) this.keys[k] = false; });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
      this.world.emit('pointerlock', this.locked);
    });
    document.addEventListener('mousemove', e => {
      if (!this.locked || !this.enabled) return;
      const s = this.sensitivity * (this.scoped ? 0.35 : 1);
      this.yaw -= e.movementX * s;
      this.pitch -= e.movementY * s;
      this.pitch = Math.max(-1.53, Math.min(1.53, this.pitch));
    });
  }

  requestLock() { this.dom.requestPointerLock?.(); }

  /* ---------------- states ---------------- */

  toggleLamp() {
    if (!this.enabled) return;
    this.lampOn = !this.lampOn;
    this.lamp.intensity = this.lampOn ? 26 : 0;
    this.world.emit('toast', { text: this.lampOn ? 'Helmet lamp on' : 'Helmet lamp off', kind: 'amber' });
  }

  sit(s) {
    if (this.seated) return this.stand();
    this.seated = { pos: s.pos.clone(), yaw: s.yaw ?? this.yaw, from: this.pos.clone() };
    this.pos.copy(s.pos);
    this.vel.set(0, 0, 0);
    this.yaw = this.seated.yaw;
    this.world.emit('toast', { text: 'Seated — press E to stand', kind: 'green' });
  }

  stand() {
    if (!this.seated) return;
    this.pos.copy(this.seated.from);
    this.seated = null;
    this.vel.set(0, 0, 0);
  }

  scope(tel) {
    if (this.scoped) { this.scoped = null; this.targetFov = 72; this.world.emit('scopeState', false); return; }
    this.scoped = tel;
    this.targetFov = 13;
    this.world.emit('scopeState', true);
    this.world.emit('toast', { text: 'Optical assembly engaged — press E to release', kind: 'green' });
  }

  /* ---------------- per frame ---------------- */

  update(dt) {
    const w = this.world;

    // camera orientation is always live so the view keeps tracking the mouse
    _e.set(this.pitch, this.yaw, 0);

    if (this.enabled && !w.paused) {
      if (this.seated) this._seatedMove(dt);
      else if (w.flags.gravity) this._walk(dt);
      else this._float(dt);
    } else {
      this.bobAmt *= 0.85;
    }

    // field of view easing (scope)
    if (Math.abs(this.fov - this.targetFov) > 0.01) {
      this.fov += (this.targetFov - this.fov) * Math.min(1, dt * 7);
      if (this.enabled) w.setFov(this.fov);
    }

    if (this.enabled) {
      this.crouchAmt += ((this.crouch ? 1 : 0) - this.crouchAmt) * Math.min(1, dt * 11);
      const bobY = Math.sin(this.bob * 2) * 0.035 * this.bobAmt;
      const bobX = Math.sin(this.bob) * 0.03 * this.bobAmt;
      const shake = this.landShake;
      this.landShake *= 0.86;
      let ex = this.pos.x + bobX * Math.cos(this.yaw);
      let ey = this.pos.y + EYE - this.crouchAmt * 0.62 + bobY - shake;
      let ez = this.pos.z - bobX * Math.sin(this.yaw);

      if (this.thirdPerson) {
        // Straight back along the look vector, over the right shoulder, and
        // no further than the first wall.  The collider already answers this
        // exact question for line of sight, so the camera asks it the same way
        // the crew ask it about you — walk into a service crawl and the view
        // closes up on your own back instead of ending up outside the hull.
        const cp = Math.cos(this.pitch);
        const bx = Math.sin(this.yaw) * cp;
        // the boom runs *backwards* along the look vector, so its rise is the
        // negation of the look's — look up and the camera drops behind you
        const by = -Math.sin(this.pitch);
        const bz = Math.cos(this.yaw) * cp;
        const sx = Math.cos(this.yaw) * 0.34, sz = -Math.sin(this.yaw) * 0.34;
        ex += sx; ez += sz;

        const col = w.collider;
        let want = this.camWant;
        if (col && col.losBlocked) {
          _ca.set(ex, ey, ez);
          let d = want;
          for (; d > 0.45; d -= 0.28) {
            _cb.set(ex + bx * d, ey + by * d + 0.10, ez + bz * d);
            if (!col.losBlocked(_ca, _cb)) break;
          }
          want = Math.max(0.45, d);
        }
        // snap in when something intrudes, drift out when it clears
        const k = want < this.camDist ? 24 : 7;
        this.camDist += (want - this.camDist) * Math.min(1, dt * k);
        ex += bx * this.camDist;
        ey += by * this.camDist + 0.24 * Math.min(1, this.camDist);
        ez += bz * this.camDist;
      } else {
        this.camDist = 0;
      }

      w.rig.position.set(ex, ey, ez);
      _e.z = bobX * 0.25;
      w.rig.quaternion.setFromEuler(_e);
    }

    w.playerPos.copy(this.pos);
  }

  _wishDir() {
    _fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _rgt.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    _wish.set(0, 0, 0);
    const k = this.keys;
    if (k.KeyW || k.ArrowUp) _wish.add(_fwd);
    if (k.KeyS || k.ArrowDown) _wish.sub(_fwd);
    if (k.KeyD || k.ArrowRight) _wish.add(_rgt);
    if (k.KeyA || k.ArrowLeft) _wish.sub(_rgt);
    if (_wish.lengthSq() > 0) _wish.normalize();
    return _wish;
  }

  _seatedMove() {
    this.bobAmt *= 0.8;
    if (this.keys.KeyW || this.keys.KeyS || this.keys.KeyA || this.keys.KeyD) this.stand();
  }

  _walk(dt) {
    const k = this.keys;
    const sprint = ((k.ShiftLeft || k.ShiftRight) && this.sprintAllowed && !this.crouch) ? 1.85 : 1;
    this.sprinting = sprint > 1 && this.vel.lengthSq() > 4;
    const speed = 4.2 * sprint * this.moveScale * (this.crouch ? 0.48 : 1);
    const dir = this._wishDir();

    const accel = this.grounded ? 46 : 8;
    this.vel.x += (dir.x * speed - this.vel.x) * Math.min(1, accel * dt);
    this.vel.z += (dir.z * speed - this.vel.z) * Math.min(1, accel * dt);

    this.vel.y -= GRAV * dt;
    if (k.Space && this.grounded) { this.vel.y = JUMP; this.grounded = false; }

    const wasAir = !this.grounded;
    const fall = this.vel.y;
    this._move(dt);
    if (wasAir && this.grounded && fall < -7) this.landShake = Math.min(0.28, -fall * 0.014);

    const horiz = Math.hypot(this.vel.x, this.vel.z);
    if (this.grounded && horiz > 0.4) {
      this.bob += dt * horiz * 1.5;
      this.bobAmt += (Math.min(1, horiz / 5) - this.bobAmt) * Math.min(1, dt * 6);
    } else this.bobAmt *= 0.9;
  }

  _float(dt) {
    // zero-g: full 6-dof drift, thrust along the view axis
    const k = this.keys;
    const sprint = (k.ShiftLeft || k.ShiftRight) ? 2.6 : 1;
    _e.set(this.pitch, this.yaw, 0);
    const q = new THREE.Quaternion().setFromEuler(_e);
    _fwd.set(0, 0, -1).applyQuaternion(q);
    _rgt.set(1, 0, 0).applyQuaternion(q);
    _wish.set(0, 0, 0);
    if (k.KeyW) _wish.add(_fwd);
    if (k.KeyS) _wish.sub(_fwd);
    if (k.KeyD) _wish.add(_rgt);
    if (k.KeyA) _wish.sub(_rgt);
    if (k.Space) _wish.y += 1;
    if (k.ControlLeft || k.KeyC) _wish.y -= 1;
    if (_wish.lengthSq() > 0) _wish.normalize().multiplyScalar(9 * sprint * dt);
    this.vel.add(_wish);
    this.vel.multiplyScalar(Math.pow(0.12, dt));   // thin-atmosphere drag, generous on purpose
    this._move(dt);
    this.bobAmt *= 0.9;
  }

  _move(dt) {
    const col = this.world.collider;
    const step = Math.min(dt, 1 / 30);
    this.pos.addScaledVector(this.vel, step);

    let grounded = false;

    // feet
    _f.set(this.pos.x, this.pos.y + FEET, this.pos.z);
    col.resolveSphere(_f, R, this.res);
    if (this.res.hit) {
      this.pos.set(_f.x, _f.y - FEET, _f.z);
      grounded = grounded || this.res.grounded;
      const n = this.res.normal;
      const d = this.vel.dot(n);
      if (d < 0) this.vel.addScaledVector(n, -d);
    }

    // head
    _h.set(this.pos.x, this.pos.y + HEAD, this.pos.z);
    col.resolveSphere(_h, R, this.res);
    if (this.res.hit) {
      this.pos.set(_h.x, _h.y - HEAD, _h.z);
      const n = this.res.normal;
      const d = this.vel.dot(n);
      if (d < 0) this.vel.addScaledVector(n, -d);
    }

    this.grounded = grounded;

    // last-ditch guard: if something goes badly wrong, put the crew back in the hub
    if (!Number.isFinite(this.pos.x) || this.pos.y < -60 || this.pos.y > 400) {
      this.pos.copy(this.world.playerSpawn || new THREE.Vector3(0, 1, -6));
      this.vel.set(0, 0, 0);
      this.world.emit('toast', { text: 'Safety recall — returned to hub', kind: 'red' });
    }
  }
}
