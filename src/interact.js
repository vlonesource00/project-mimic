// interact.js — look-at targeting, use, carry and throw.
//
// Targeting is angle-based rather than a strict raycast: interactables are
// registered as logical volumes (a console, a bunk, a locker) whose visual mesh
// may be a merged blob, so "what am I pointing at" is answered with a cone test
// weighted by distance.  It feels better than a pixel-perfect ray and never
// misses a thin handle.
//
import * as THREE from 'three';
import { makeContactResult } from './collider.js';

const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _c = new THREE.Vector3();

export class Interact {
  constructor(world, player) {
    this.world = world;
    this.player = player;
    this.target = null;
    this.carried = null;
    this.thrown = [];
    this.res = makeContactResult();

    world.on('carry', mesh => this.pickUp(mesh));

    window.addEventListener('keydown', e => {
      if (e.repeat) return;
      if (e.code === 'KeyE') this.use();
    });
    window.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      if (!player.locked || !player.enabled) return;
      if (this.carried) this.throwIt();
    });
  }

  /* ---------------- targeting ---------------- */

  update(dt) {
    const w = this.world;
    if (!this.player.enabled || w.paused) {
      if (this.target) { this.target = null; w.emit('prompt', null); }
      this._stepThrown(dt);
      this._holdCarried();
      return;
    }

    const cam = w.camNear;
    cam.getWorldDirection(_fwd);
    const eye = w.rig.position;

    let best = null, bestScore = -1;
    for (let i = 0; i < w.interactables.length; i++) {
      const o = w.interactables[i];
      if (o.enabled && !o.enabled(w)) continue;
      if (o.object === this.carried) continue;
      o.object.getWorldPosition(_p);
      _d.subVectors(_p, eye);
      const dist = _d.length();
      const reach = o.radius ?? 2.6;
      if (dist > reach || dist < 1e-4) continue;
      _d.multiplyScalar(1 / dist);
      const dot = _d.dot(_fwd);
      if (dot < 0.72) continue;
      const score = dot * 2 + (1 - dist / reach);
      if (score > bestScore) { bestScore = score; best = o; }
    }

    if (best !== this.target) {
      this.target = best;
      let text = null;
      if (best) text = typeof best.label === 'function' ? best.label(w) : best.label;
      w.emit('prompt', text);
    } else if (best && typeof best.label === 'function') {
      w.emit('prompt', best.label(w));    // live labels (door open/closed, power on/off)
    }

    this._stepThrown(dt);
    this._holdCarried();
  }

  /* ---------------- use ---------------- */

  use() {
    const w = this.world;
    if (w.paused) return;
    if (!this.player.enabled) return;

    if (this.player.scoped) { this.player.scope(); return; }
    if (this.player.seated) { this.player.stand(); return; }
    if (this.carried) { this.drop(); return; }

    const t = this.target;
    if (!t) return;
    if (t.enabled && !t.enabled(w)) return;
    t.onUse?.(w, this);
    if (typeof t.label === 'function') w.emit('prompt', t.label(w));
  }

  /* ---------------- carry ---------------- */

  pickUp(mesh) {
    if (this.carried) this.drop();
    mesh.getWorldPosition(_p);
    mesh.updateWorldMatrix(true, false);
    this.world.rig.add(mesh);
    mesh.position.set(0.42, -0.34, -0.85);
    mesh.rotation.set(0.2, 0.5, 0.1);
    mesh.userData._carriedScale = mesh.scale.clone();
    this.carried = mesh;
    this.world.emit('hand', mesh.userData.itemName || 'item');
  }

  _holdCarried() {
    if (!this.carried) return;
    const t = this.world.time;
    this.carried.position.set(
      0.42 + Math.sin(t * 1.7) * 0.006,
      -0.34 + Math.sin(t * 2.3) * 0.008,
      -0.85);
    this.carried.rotation.y += 0.004;
  }

  _release() {
    const m = this.carried;
    this.carried = null;
    m.updateWorldMatrix(true, false);
    m.getWorldPosition(_p);
    const q = new THREE.Quaternion();
    m.getWorldQuaternion(q);
    this.world.station.add(m);
    m.position.copy(_p);
    m.quaternion.copy(q);
    this.world.emit('hand', null);
    return m;
  }

  drop() {
    const m = this._release();
    this.thrown.push({ m, v: new THREE.Vector3(0, 0, 0), spin: new THREE.Vector3(), rest: 0 });
    this.world.emit('toast', { text: 'Dropped', kind: 'amber' });
  }

  throwIt() {
    const m = this._release();
    this.world.camNear.getWorldDirection(_fwd);
    const v = _fwd.clone().multiplyScalar(9.5);
    v.y += 1.2;
    this.thrown.push({
      m, v,
      spin: new THREE.Vector3((Math.random() - .5) * 8, (Math.random() - .5) * 8, (Math.random() - .5) * 8),
      rest: 0,
    });
    if (this.thrown.length > 40) {
      const old = this.thrown.shift();
      old.m.parent?.remove(old.m);
    }
  }

  /* ---------------- loose-object physics ---------------- */

  _stepThrown(dt) {
    if (!this.thrown.length) return;
    const g = this.world.flags.gravity ? 19 : 0;
    const step = Math.min(dt, 1 / 30);
    for (let i = this.thrown.length - 1; i >= 0; i--) {
      const o = this.thrown[i];
      if (o.rest > 1.2) continue;
      o.v.y -= g * step;
      _c.copy(o.m.position).addScaledVector(o.v, step);
      _c.y += 0.16;
      this.world.collider.resolveSphere(_c, 0.16, this.res);
      _c.y -= 0.16;
      if (this.res.hit) {
        const n = this.res.normal;
        const d = o.v.dot(n);
        if (d < 0) o.v.addScaledVector(n, -d * 1.35);   // bounce
        o.v.multiplyScalar(0.62);
        o.spin.multiplyScalar(0.5);
      }
      o.m.position.copy(_c);
      o.m.rotation.x += o.spin.x * step;
      o.m.rotation.y += o.spin.y * step;
      o.m.rotation.z += o.spin.z * step;
      o.v.multiplyScalar(Math.pow(this.world.flags.gravity ? 0.7 : 0.35, step));
      if (o.v.lengthSq() < 0.02 && this.res.grounded) o.rest += step; else o.rest = 0;
      if (o.m.position.y < -50) { o.m.parent?.remove(o.m); this.thrown.splice(i, 1); }
    }
  }
}
