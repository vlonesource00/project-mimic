// collider.js — real triangle-mesh collision.
//
// Any mesh flagged with `mesh.userData.collider = true` has its triangles baked into
// world space and inserted into a uniform spatial hash.  Queries pull only the handful
// of triangles near the query AABB, so a capsule sweep touches ~20-200 triangles instead
// of the ~90k in the station.  Dynamic axis-aligned boxes (doors, lifts) are handled
// separately because they move.
import * as THREE from 'three';

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _closest = new THREE.Vector3(), _n = new THREE.Vector3();
const _tri = new THREE.Triangle();

/** Möller–Trumbore against the flat triangle array, double sided. */
function rayTri(P, p, ox, oy, oz, dx, dy, dz, maxT) {
  const e1x = P[p + 3] - P[p], e1y = P[p + 4] - P[p + 1], e1z = P[p + 5] - P[p + 2];
  const e2x = P[p + 6] - P[p], e2y = P[p + 7] - P[p + 1], e2z = P[p + 8] - P[p + 2];
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (det > -1e-9 && det < 1e-9) return false;       // parallel
  const f = 1 / det;
  const sx = ox - P[p], sy = oy - P[p + 1], sz = oz - P[p + 2];
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = f * (dx * qx + dy * qy + dz * qz);
  if (v < 0 || u + v > 1) return false;
  const t = f * (e2x * qx + e2y * qy + e2z * qz);
  // the small margins stop a viewer standing flush against a wall blinding itself
  return t > 0.06 && t < maxT - 0.06;
}

export class Collider {
  constructor(cellSize = 3) {
    this.cell = cellSize;
    this.pos = [];          // flat [ax,ay,az, bx,by,bz, cx,cy,cz] * n
    this.nrm = [];          // flat face normals
    this.map = new Map();   // "i,j,k" -> int[]
    this.dynamic = [];      // { box:Box3, active:()=>bool, obj }
    this._built = false;
    this.triCount = 0;
    this.meshCount = 0;
  }

  /** Bake one mesh (or every collider-flagged mesh under a root) into the grid. */
  addMesh(mesh) {
    mesh.updateWorldMatrix(true, false);
    const g = mesh.geometry;
    if (!g || !g.attributes.position) return;
    const posAttr = g.attributes.position;
    const idx = g.index;
    const m = mesh.matrixWorld;
    const count = idx ? idx.count : posAttr.count;
    for (let i = 0; i < count; i += 3) {
      const i0 = idx ? idx.getX(i) : i;
      const i1 = idx ? idx.getX(i + 1) : i + 1;
      const i2 = idx ? idx.getX(i + 2) : i + 2;
      _a.fromBufferAttribute(posAttr, i0).applyMatrix4(m);
      _b.fromBufferAttribute(posAttr, i1).applyMatrix4(m);
      _c.fromBufferAttribute(posAttr, i2).applyMatrix4(m);
      // face normal
      _v.subVectors(_c, _b); _v2.subVectors(_a, _b);
      _n.crossVectors(_v, _v2);
      const len = _n.length();
      if (len < 1e-9) continue;             // degenerate
      _n.multiplyScalar(1 / len);
      this.pos.push(_a.x, _a.y, _a.z, _b.x, _b.y, _b.z, _c.x, _c.y, _c.z);
      this.nrm.push(_n.x, _n.y, _n.z);
      this.triCount++;
    }
    this.meshCount++;
    this._built = false;
  }

  addRoot(root) {
    root.updateWorldMatrix(true, true);
    root.traverse(o => { if (o.isMesh && o.userData.collider) this.addMesh(o); });
  }

  /** A moving box collider (doors etc). `active()` returns false when it should be ignored. */
  addDynamic(obj, size, active = () => true) {
    this.dynamic.push({ obj, size: size.clone(), active, box: new THREE.Box3() });
  }

  build() {
    this.map.clear();
    const cs = this.cell;
    for (let t = 0; t < this.triCount; t++) {
      const p = t * 9;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let k = 0; k < 3; k++) {
        const x = this.pos[p + k * 3], y = this.pos[p + k * 3 + 1], z = this.pos[p + k * 3 + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const i0 = Math.floor(minX / cs), i1 = Math.floor(maxX / cs);
      const j0 = Math.floor(minY / cs), j1 = Math.floor(maxY / cs);
      const k0 = Math.floor(minZ / cs), k1 = Math.floor(maxZ / cs);
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++)
          for (let k = k0; k <= k1; k++) {
            const key = i + ',' + j + ',' + k;
            let arr = this.map.get(key);
            if (!arr) this.map.set(key, arr = []);
            arr.push(t);
          }
    }
    this.posF = new Float32Array(this.pos);
    this.nrmF = new Float32Array(this.nrm);
    this._built = true;
    return this;
  }

  /** Collect triangle indices whose cells overlap the sphere. */
  query(cx, cy, cz, r, out) {
    out.length = 0;
    if (!this._built) return out;
    const cs = this.cell;
    const i0 = Math.floor((cx - r) / cs), i1 = Math.floor((cx + r) / cs);
    const j0 = Math.floor((cy - r) / cs), j1 = Math.floor((cy + r) / cs);
    const k0 = Math.floor((cz - r) / cs), k1 = Math.floor((cz + r) / cs);
    const seen = this._seen || (this._seen = new Set());
    seen.clear();
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (let k = k0; k <= k1; k++) {
          const arr = this.map.get(i + ',' + j + ',' + k);
          if (!arr) continue;
          for (let n = 0; n < arr.length; n++) {
            const t = arr[n];
            if (!seen.has(t)) { seen.add(t); out.push(t); }
          }
        }
    return out;
  }

  /**
   * Line of sight.  True when anything solid stands between the two points.
   *
   * Walks the spatial hash cell by cell along the segment (Amanatides & Woo) and
   * ray-tests only the triangles in the cells the segment actually crosses, so a
   * 20 m sight line touches ~8 cells instead of the ~500 a sphere sweep of the
   * same length would.  The stealth system runs a handful of these every frame,
   * so it has to stay cheap.
   */
  segmentBlocked(ax, ay, az, bx, by, bz) {
    if (!this._built) return false;
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-4) return false;
    dx /= len; dy /= len; dz /= len;

    const cs = this.cell;
    let i = Math.floor(ax / cs), j = Math.floor(ay / cs), k = Math.floor(az / cs);
    const si = dx > 0 ? 1 : -1, sj = dy > 0 ? 1 : -1, sk = dz > 0 ? 1 : -1;
    const INF = Infinity;
    const tdx = dx !== 0 ? Math.abs(cs / dx) : INF;
    const tdy = dy !== 0 ? Math.abs(cs / dy) : INF;
    const tdz = dz !== 0 ? Math.abs(cs / dz) : INF;
    // ray distance to the first cell boundary on each axis
    let tx = dx !== 0 ? ((dx > 0 ? i + 1 : i) * cs - ax) / dx : INF;
    let ty = dy !== 0 ? ((dy > 0 ? j + 1 : j) * cs - ay) / dy : INF;
    let tz = dz !== 0 ? ((dz > 0 ? k + 1 : k) * cs - az) / dz : INF;

    const seen = this._losSeen || (this._losSeen = new Set());
    seen.clear();
    const P = this.posF;

    for (let step = 0; step < 512; step++) {
      const arr = this.map.get(i + ',' + j + ',' + k);
      if (arr) {
        for (let n = 0; n < arr.length; n++) {
          const t = arr[n];
          if (seen.has(t)) continue;
          seen.add(t);
          if (rayTri(P, t * 9, ax, ay, az, dx, dy, dz, len)) return true;
        }
      }
      const tNext = tx < ty ? (tx < tz ? tx : tz) : (ty < tz ? ty : tz);
      if (tNext > len) break;
      if (tNext === tx) { i += si; tx += tdx; }
      else if (tNext === ty) { j += sj; ty += tdy; }
      else { k += sk; tz += tdz; }
    }
    return false;
  }

  /** Convenience wrapper for the vector-holding callers. */
  losBlocked(a, b) { return this.segmentBlocked(a.x, a.y, a.z, b.x, b.y, b.z); }

  /**
   * Push a sphere out of every triangle it intersects.
   * Returns an object describing the contact set (used for grounding / sliding).
   */
  resolveSphere(center, radius, result) {
    result.hit = false; result.groundY = -Infinity; result.grounded = false;
    result.normal.set(0, 0, 0);
    const list = this._list || (this._list = []);
    this.query(center.x, center.y, center.z, radius, list);
    const P = this.posF;

    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let n = 0; n < list.length; n++) {
        const p = list[n] * 9;
        _a.set(P[p], P[p + 1], P[p + 2]);
        _b.set(P[p + 3], P[p + 4], P[p + 5]);
        _c.set(P[p + 6], P[p + 7], P[p + 8]);
        _tri.set(_a, _b, _c);
        _tri.closestPointToPoint(center, _closest);
        _v.subVectors(center, _closest);
        const d2 = _v.lengthSq();
        if (d2 >= radius * radius || d2 < 1e-12) continue;
        const d = Math.sqrt(d2);
        _v.multiplyScalar(1 / d);
        const depth = radius - d;
        center.addScaledVector(_v, depth);
        result.hit = true; moved = true;
        result.normal.add(_v);
        if (_v.y > 0.45) { result.grounded = true; result.groundY = Math.max(result.groundY, _closest.y); }
      }
      // dynamic boxes (doors) — treated as AABBs in world space
      for (let n = 0; n < this.dynamic.length; n++) {
        const d = this.dynamic[n];
        if (!d.active()) continue;
        d.obj.getWorldPosition(_v3);
        const hx = d.size.x * .5, hy = d.size.y * .5, hz = d.size.z * .5;
        _closest.set(
          Math.max(_v3.x - hx, Math.min(center.x, _v3.x + hx)),
          Math.max(_v3.y - hy, Math.min(center.y, _v3.y + hy)),
          Math.max(_v3.z - hz, Math.min(center.z, _v3.z + hz)),
        );
        _v.subVectors(center, _closest);
        let dist = _v.length();
        if (dist >= radius) continue;
        if (dist < 1e-6) {                    // deep inside — eject along smallest axis
          _v.set(center.x - _v3.x, 0, center.z - _v3.z);
          if (_v.lengthSq() < 1e-9) _v.set(1, 0, 0);
          _v.normalize(); dist = 0;
        } else _v.multiplyScalar(1 / dist);
        center.addScaledVector(_v, radius - dist);
        result.hit = true; moved = true;
        result.normal.add(_v);
        if (_v.y > .45) result.grounded = true;
      }
      if (!moved) break;
    }
    if (result.normal.lengthSq() > 0) result.normal.normalize();
    return result;
  }

  /** Debug wireframe of every baked triangle. Built lazily — it is big. */
  buildDebugMesh() {
    const n = this.triCount;
    const arr = new Float32Array(n * 18);
    const P = this.posF;
    for (let t = 0; t < n; t++) {
      const p = t * 9, o = t * 18;
      const q = [0, 1, 1, 2, 2, 0];
      for (let e = 0; e < 6; e++) {
        arr[o + e * 3] = P[p + q[e] * 3];
        arr[o + e * 3 + 1] = P[p + q[e] * 3 + 1];
        arr[o + e * 3 + 2] = P[p + q[e] * 3 + 2];
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const m = new THREE.LineBasicMaterial({ color: 0x39ff88, transparent: true, opacity: .28, toneMapped: false });
    const mesh = new THREE.LineSegments(g, m);
    mesh.frustumCulled = false;
    return mesh;
  }
}

export function makeContactResult() {
  return { hit: false, grounded: false, groundY: -Infinity, normal: new THREE.Vector3() };
}
