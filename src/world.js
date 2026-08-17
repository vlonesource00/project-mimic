// world.js — the container everything else hangs off.
//
// Three scenes are rendered back-to-front with the depth buffer cleared between
// them.  That is the only sane way to have a 0.1 m door handle and a 300 km-wide
// star field in the same frame without z-fighting: each layer gets the full
// precision of the depth buffer over its own distance band.
//
//   sceneFar   500 m .. 900 km   sun, black hole, planet, stars, nebulae
//   sceneMid     2 m ..  60 km   asteroid belt, traffic, derelict
//   sceneNear  0.1 m ..   6 km   the station itself, inside and out
//
import * as THREE from 'three';
import { Collider } from './collider.js';

export class World {
  constructor() {
    this.sceneFar = new THREE.Scene();
    this.sceneMid = new THREE.Scene();
    this.sceneNear = new THREE.Scene();

    this.camFar = new THREE.PerspectiveCamera(72, 1, 400, 900000);
    this.camMid = new THREE.PerspectiveCamera(72, 1, 2, 60000);
    this.camNear = new THREE.PerspectiveCamera(72, 1, 0.1, 6000);
    this.cameras = [this.camFar, this.camMid, this.camNear];

    // the rig the player / spectator actually drives; the three cameras copy it
    this.rig = new THREE.Object3D();
    this.sceneNear.add(this.rig);

    this.collider = new Collider(3);
    this.updates = [];
    this.interactables = [];
    this.time = 0;
    this.paused = false;

    this.station = new THREE.Group();     // exterior + interior live here
    this.sceneNear.add(this.station);

    this.flags = {
      gravity: true,
      power: true,
      lightsOn: true,
      alarm: false,
      shutters: false,
      spinRing: true,
    };
    this.signals = {};                     // simple pub/sub for interactables
  }

  onUpdate(fn) { this.updates.push(fn); return fn; }
  offUpdate(fn) { const i = this.updates.indexOf(fn); if (i >= 0) this.updates.splice(i, 1); }

  /**
   * Register something the player can look at and use.
   * o = { object, label, radius, onUse(world), enabled() }
   */
  addInteractable(o) {
    o.radius = o.radius ?? 2.6;
    o.object.userData.interactable = o;
    this.interactables.push(o);
    return o;
  }

  emit(name, payload) {
    (this.signals[name] || []).forEach(f => f(payload));
  }
  on(name, fn) {
    (this.signals[name] || (this.signals[name] = [])).push(fn);
  }

  setViewport(w, h) {
    const a = w / h;
    this.cameras.forEach(c => { c.aspect = a; c.updateProjectionMatrix(); });
  }

  setFov(f) {
    this.cameras.forEach(c => { c.fov = f; c.updateProjectionMatrix(); });
  }

  /** Copy the rig's world transform onto all three cameras. */
  syncCameras() {
    this.rig.updateWorldMatrix(true, false);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    this.rig.matrixWorld.decompose(p, q, s);
    for (const c of this.cameras) {
      c.position.copy(p);
      c.quaternion.copy(q);
      c.updateMatrixWorld();
    }
  }

  update(dt) {
    this.time += dt;
    for (let i = 0; i < this.updates.length; i++) this.updates[i](dt, this.time);
  }
}
