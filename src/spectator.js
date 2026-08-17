// spectator.js — the debug free-fly camera on the V key.
//
// It takes the rig away from the Player, flies with no collision at all, and can
// pop the baked collider wireframe on B so you can see exactly what the capsule
// is standing on.
//
import * as THREE from 'three';

const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _w = new THREE.Vector3();

export class Spectator {
  constructor(world, player) {
    this.world = world;
    this.player = player;
    this.active = false;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.speed = 14;
    this.keys = player.keys;          // share the key map — one source of truth
    this.debugMesh = null;
    this.debugOn = false;

    window.addEventListener('keydown', e => {
      if (e.repeat) return;
      if (e.code === 'KeyV') this.toggle();
      else if (e.code === 'KeyB') this.toggleDebug();
      else if (this.active && e.code === 'KeyR') this.resetToPlayer();
    });

    window.addEventListener('wheel', e => {
      if (!this.active) return;
      this.speed = Math.max(0.6, Math.min(2200, this.speed * (e.deltaY < 0 ? 1.16 : 0.86)));
      world.emit('specSpeed', this.speed);
    }, { passive: true });

    document.addEventListener('mousemove', e => {
      if (!this.active || document.pointerLockElement === null) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch -= e.movementY * 0.0022;
      this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch));
    });

    world.spectator = this;
  }

  toggle() {
    this.active = !this.active;
    if (this.active) {
      this.resetToPlayer();
      this.player.enabled = false;
      this.world.setFov(76);
    } else {
      this.player.enabled = true;
      this.world.setFov(this.player.fov);
    }
    this.world.emit('mode', this.active ? 'spectator' : 'crew');
    this.world.emit('toast', {
      text: this.active
        ? 'Spectator camera — WASD/QE fly · wheel speed · R recentre · B colliders · V exit'
        : 'Crew view restored',
      kind: this.active ? 'amber' : 'green',
    });
  }

  resetToPlayer() {
    this.pos.copy(this.world.rig.position);
    this.yaw = this.player.yaw;
    this.pitch = this.player.pitch;
    this.vel.set(0, 0, 0);
  }

  toggleDebug() {
    if (!this.debugMesh) {
      this.debugMesh = this.world.collider.buildDebugMesh();
      this.world.sceneNear.add(this.debugMesh);
      this.debugMesh.visible = false;
    }
    this.debugOn = !this.debugOn;
    this.debugMesh.visible = this.debugOn;
    this.world.emit('toast', {
      text: this.debugOn
        ? `Collider wireframe on — ${this.world.collider.triCount.toLocaleString()} triangles`
        : 'Collider wireframe off',
      kind: 'amber',
    });
  }

  update(dt) {
    if (!this.active) return;
    const k = this.keys;
    _e.set(this.pitch, this.yaw, 0);
    _q.setFromEuler(_e);
    _f.set(0, 0, -1).applyQuaternion(_q);
    _r.set(1, 0, 0).applyQuaternion(_q);
    _w.set(0, 0, 0);
    if (k.KeyW || k.ArrowUp) _w.add(_f);
    if (k.KeyS || k.ArrowDown) _w.sub(_f);
    if (k.KeyD || k.ArrowRight) _w.add(_r);
    if (k.KeyA || k.ArrowLeft) _w.sub(_r);
    if (k.KeyE || k.Space) _w.y += 1;
    if (k.KeyQ || k.ControlLeft) _w.y -= 1;

    const boost = (k.ShiftLeft || k.ShiftRight) ? 6 : ((k.AltLeft) ? 0.15 : 1);
    if (_w.lengthSq() > 0) _w.normalize().multiplyScalar(this.speed * boost);

    // critically-damped-ish easing so the debug cam is pleasant to fly
    this.vel.lerp(_w, Math.min(1, dt * 9));
    this.pos.addScaledVector(this.vel, dt);

    this.world.rig.position.copy(this.pos);
    this.world.rig.quaternion.copy(_q);
  }
}
