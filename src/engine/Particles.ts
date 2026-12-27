import * as THREE from 'three';
import type { IParticleSystem, Vec3Like } from './types';

const SHARD_COUNT = 320;
const IMPACT_COUNT = 96;
const TRACER_COUNT = 40;
const TRACER_DURATION = 0.11;
const GRAVITY = -19.5;

const COLOR_CRIMSON = new THREE.Color('#e02438');
const COLOR_CRIMSON_BRIGHT = new THREE.Color('#ff3b4f');
const COLOR_CHARCOAL = new THREE.Color('#1d2026');
const COLOR_DUST_A = new THREE.Color('#cbc6bc');
const COLOR_DUST_B = new THREE.Color('#e4e0d8');
const COLOR_TRACER_PLAYER = new THREE.Color('#fff0cf');
const COLOR_TRACER_ENEMY = new THREE.Color('#ff2b40');

const UP_AXIS = new THREE.Vector3(0, 1, 0);

export class ParticleSystem implements IParticleSystem {
  public readonly group: THREE.Group;

  private readonly shardGeo: THREE.OctahedronGeometry;
  private readonly shardMat: THREE.MeshStandardMaterial;
  private readonly shardMesh: THREE.InstancedMesh;

  private readonly impactGeo: THREE.BoxGeometry;
  private readonly impactMat: THREE.MeshStandardMaterial;
  private readonly impactMesh: THREE.InstancedMesh;

  private readonly tracerGeo: THREE.CylinderGeometry;
  private readonly tracerMat: THREE.MeshBasicMaterial;
  private readonly tracerMesh: THREE.InstancedMesh;

  // Shatter shard SOA pool
  private readonly sActive = new Uint8Array(SHARD_COUNT);
  private readonly sAge = new Float32Array(SHARD_COUNT);
  private readonly sLife = new Float32Array(SHARD_COUNT);
  private readonly sPx = new Float32Array(SHARD_COUNT);
  private readonly sPy = new Float32Array(SHARD_COUNT);
  private readonly sPz = new Float32Array(SHARD_COUNT);
  private readonly sVx = new Float32Array(SHARD_COUNT);
  private readonly sVy = new Float32Array(SHARD_COUNT);
  private readonly sVz = new Float32Array(SHARD_COUNT);
  private readonly sRx = new Float32Array(SHARD_COUNT);
  private readonly sRy = new Float32Array(SHARD_COUNT);
  private readonly sRz = new Float32Array(SHARD_COUNT);
  private readonly sAvx = new Float32Array(SHARD_COUNT);
  private readonly sAvy = new Float32Array(SHARD_COUNT);
  private readonly sAvz = new Float32Array(SHARD_COUNT);
  private readonly sScale = new Float32Array(SHARD_COUNT);
  private shardCursor = 0;

  // Wall impact chip SOA pool
  private readonly iActive = new Uint8Array(IMPACT_COUNT);
  private readonly iAge = new Float32Array(IMPACT_COUNT);
  private readonly iLife = new Float32Array(IMPACT_COUNT);
  private readonly iPx = new Float32Array(IMPACT_COUNT);
  private readonly iPy = new Float32Array(IMPACT_COUNT);
  private readonly iPz = new Float32Array(IMPACT_COUNT);
  private readonly iVx = new Float32Array(IMPACT_COUNT);
  private readonly iVy = new Float32Array(IMPACT_COUNT);
  private readonly iVz = new Float32Array(IMPACT_COUNT);
  private readonly iRx = new Float32Array(IMPACT_COUNT);
  private readonly iRy = new Float32Array(IMPACT_COUNT);
  private readonly iRz = new Float32Array(IMPACT_COUNT);
  private readonly iScale = new Float32Array(IMPACT_COUNT);
  private impactCursor = 0;

  // Tracer beam SOA pool
  private readonly tActive = new Uint8Array(TRACER_COUNT);
  private readonly tAge = new Float32Array(TRACER_COUNT);
  private readonly tLife = new Float32Array(TRACER_COUNT);
  private readonly tMx = new Float32Array(TRACER_COUNT);
  private readonly tMy = new Float32Array(TRACER_COUNT);
  private readonly tMz = new Float32Array(TRACER_COUNT);
  private readonly tDx = new Float32Array(TRACER_COUNT);
  private readonly tDy = new Float32Array(TRACER_COUNT);
  private readonly tDz = new Float32Array(TRACER_COUNT);
  private readonly tLen = new Float32Array(TRACER_COUNT);
  private readonly tEnemy = new Uint8Array(TRACER_COUNT);
  private tracerCursor = 0;

  // Pre-allocated scratch objects (zero runtime allocations)
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor(scene?: THREE.Scene) {
    this.group = new THREE.Group();
    this.group.name = 'snap_particles';

    // 1. Shatter Shard Pool (320 faceted octahedrons)
    this.shardGeo = new THREE.OctahedronGeometry(0.105, 0);
    this.shardMat = new THREE.MeshStandardMaterial({
      roughness: 0.36,
      metalness: 0.14,
      flatShading: true,
    });
    this.shardMesh = new THREE.InstancedMesh(this.shardGeo, this.shardMat, SHARD_COUNT);
    this.shardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shardMesh.frustumCulled = false;
    this.shardMesh.castShadow = false;
    this.shardMesh.receiveShadow = false;

    // 2. Wall Impact Pool (96 concrete dust/chips)
    this.impactGeo = new THREE.BoxGeometry(0.055, 0.055, 0.055);
    this.impactMat = new THREE.MeshStandardMaterial({
      roughness: 0.92,
      metalness: 0.02,
    });
    this.impactMesh = new THREE.InstancedMesh(this.impactGeo, this.impactMat, IMPACT_COUNT);
    this.impactMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.impactMesh.frustumCulled = false;
    this.impactMesh.castShadow = false;
    this.impactMesh.receiveShadow = false;

    // 3. Tracer Pool (40 glowing additive beams)
    this.tracerGeo = new THREE.CylinderGeometry(0.012, 0.012, 1.0, 5, 1, true);
    this.tracerMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.tracerMesh = new THREE.InstancedMesh(this.tracerGeo, this.tracerMat, TRACER_COUNT);
    this.tracerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tracerMesh.frustumCulled = false;
    this.tracerMesh.castShadow = false;
    this.tracerMesh.receiveShadow = false;

    this.group.add(this.shardMesh, this.impactMesh, this.tracerMesh);
    this.initHiddenInstances();

    if (scene) {
      scene.add(this.group);
    }
  }

  private initHiddenInstances(): void {
    this.tmpScale.set(0, 0, 0);
    this.tmpPos.set(0, -100, 0);
    this.tmpQuat.identity();
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

    for (let i = 0; i < SHARD_COUNT; i++) {
      this.shardMesh.setMatrixAt(i, this.tmpMat);
      this.shardMesh.setColorAt(i, COLOR_CRIMSON);
    }
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;

    for (let i = 0; i < IMPACT_COUNT; i++) {
      this.impactMesh.setMatrixAt(i, this.tmpMat);
      this.impactMesh.setColorAt(i, COLOR_DUST_A);
    }
    this.impactMesh.instanceMatrix.needsUpdate = true;
    if (this.impactMesh.instanceColor) this.impactMesh.instanceColor.needsUpdate = true;

    for (let i = 0; i < TRACER_COUNT; i++) {
      this.tracerMesh.setMatrixAt(i, this.tmpMat);
      this.tracerMesh.setColorAt(i, COLOR_TRACER_PLAYER);
    }
    this.tracerMesh.instanceMatrix.needsUpdate = true;
    if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;
  }

  spawnShatter(pos: Vec3Like, impulse: Vec3Like, isHeadshot: boolean, count?: number): void {
    const n = count ?? (isHeadshot ? 22 : 14);
    const impLen = Math.sqrt(impulse.x * impulse.x + impulse.y * impulse.y + impulse.z * impulse.z);
    const ix = impLen > 1e-4 ? impulse.x / impLen : 0;
    const iy = impLen > 1e-4 ? impulse.y / impLen : 0.4;
    const iz = impLen > 1e-4 ? impulse.z / impLen : 0;
    const baseSpeed = isHeadshot ? 7.8 : 4.8;
    const spread = isHeadshot ? 6.2 : 4.4;

    for (let k = 0; k < n; k++) {
      const i = this.shardCursor;
      this.shardCursor = (this.shardCursor + 1) % SHARD_COUNT;

      this.sActive[i] = 1;
      this.sAge[i] = 0;
      this.sLife[i] = (isHeadshot ? 1.0 : 0.85) + Math.random() * 0.65;

      this.sPx[i] = pos.x + (Math.random() - 0.5) * (isHeadshot ? 0.22 : 0.42);
      this.sPy[i] = pos.y + (Math.random() - 0.5) * (isHeadshot ? 0.22 : 0.52);
      this.sPz[i] = pos.z + (Math.random() - 0.5) * (isHeadshot ? 0.22 : 0.42);

      // Random spherical velocity biased along shot impulse
      const rx = Math.random() * 2 - 1;
      const ry = Math.random() * 1.4 - 0.2;
      const rz = Math.random() * 2 - 1;
      const speedMul = 0.55 + Math.random() * 0.9;

      this.sVx[i] = (ix * baseSpeed + rx * spread) * speedMul;
      this.sVy[i] = (iy * baseSpeed + ry * spread + (isHeadshot ? 3.2 : 2.1)) * speedMul;
      this.sVz[i] = (iz * baseSpeed + rz * spread) * speedMul;

      this.sRx[i] = Math.random() * Math.PI * 2;
      this.sRy[i] = Math.random() * Math.PI * 2;
      this.sRz[i] = Math.random() * Math.PI * 2;
      this.sAvx[i] = (Math.random() - 0.5) * 18;
      this.sAvy[i] = (Math.random() - 0.5) * 18;
      this.sAvz[i] = (Math.random() - 0.5) * 18;

      this.sScale[i] = (isHeadshot ? 0.65 : 0.85) + Math.random() * 0.95;

      // Headshots are vivid SNAP crimson shards; body kills mix crimson & charcoal
      if (isHeadshot) {
        this.shardMesh.setColorAt(i, Math.random() > 0.35 ? COLOR_CRIMSON : COLOR_CRIMSON_BRIGHT);
      } else {
        this.shardMesh.setColorAt(i, Math.random() > 0.48 ? COLOR_CHARCOAL : COLOR_CRIMSON);
      }
    }

    if (this.shardMesh.instanceColor) {
      this.shardMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnWallImpact(pos: Vec3Like, normal: Vec3Like): void {
    const nLen = Math.sqrt(normal.x * normal.x + normal.y * normal.y + normal.z * normal.z);
    const nx = nLen > 1e-4 ? normal.x / nLen : 0;
    const ny = nLen > 1e-4 ? normal.y / nLen : 1;
    const nz = nLen > 1e-4 ? normal.z / nLen : 0;

    // Build tangent basis around normal
    let tx = 1;
    let ty = 0;
    let tz = 0;
    if (Math.abs(nx) > 0.8) {
      tx = 0;
      ty = 1;
      tz = 0;
    }
    // b = n × t
    let bx = ny * tz - nz * ty;
    let by = nz * tx - nx * tz;
    let bz = nx * ty - ny * tx;
    const bLen = Math.sqrt(bx * bx + by * by + bz * bz) || 1;
    bx /= bLen;
    by /= bLen;
    bz /= bLen;
    // orthogonal t = b × n
    tx = by * nz - bz * ny;
    ty = bz * nx - bx * nz;
    tz = bx * ny - by * nx;

    const count = 8;
    for (let k = 0; k < count; k++) {
      const i = this.impactCursor;
      this.impactCursor = (this.impactCursor + 1) % IMPACT_COUNT;

      this.iActive[i] = 1;
      this.iAge[i] = 0;
      this.iLife[i] = 0.34 + Math.random() * 0.28;

      this.iPx[i] = pos.x + nx * 0.03;
      this.iPy[i] = pos.y + ny * 0.03;
      this.iPz[i] = pos.z + nz * 0.03;

      const outSpd = 2.0 + Math.random() * 3.8;
      const spreadT = (Math.random() - 0.5) * 4.2;
      const spreadB = (Math.random() - 0.5) * 4.2;

      this.iVx[i] = nx * outSpd + tx * spreadT + bx * spreadB;
      this.iVy[i] = ny * outSpd + ty * spreadT + by * spreadB + 0.8;
      this.iVz[i] = nz * outSpd + tz * spreadT + bz * spreadB;

      this.iRx[i] = Math.random() * Math.PI * 2;
      this.iRy[i] = Math.random() * Math.PI * 2;
      this.iRz[i] = Math.random() * Math.PI * 2;
      this.iScale[i] = 0.65 + Math.random() * 0.9;

      this.impactMesh.setColorAt(i, Math.random() > 0.4 ? COLOR_DUST_A : COLOR_DUST_B);
    }

    if (this.impactMesh.instanceColor) {
      this.impactMesh.instanceColor.needsUpdate = true;
    }
  }

  spawnTracer(start: Vec3Like, end: Vec3Like, isEnemy: boolean): void {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 0.05) return;

    const i = this.tracerCursor;
    this.tracerCursor = (this.tracerCursor + 1) % TRACER_COUNT;

    this.tActive[i] = 1;
    this.tAge[i] = 0;
    this.tLife[i] = TRACER_DURATION;

    this.tMx[i] = (start.x + end.x) * 0.5;
    this.tMy[i] = (start.y + end.y) * 0.5;
    this.tMz[i] = (start.z + end.z) * 0.5;
    this.tDx[i] = dx / len;
    this.tDy[i] = dy / len;
    this.tDz[i] = dz / len;
    this.tLen[i] = len;
    this.tEnemy[i] = isEnemy ? 1 : 0;

    this.tracerMesh.setColorAt(i, isEnemy ? COLOR_TRACER_ENEMY : COLOR_TRACER_PLAYER);
    if (this.tracerMesh.instanceColor) {
      this.tracerMesh.instanceColor.needsUpdate = true;
    }
  }

  update(rawDt: number): void {
    const dt = rawDt > 0.05 ? 0.05 : rawDt < 0 ? 0 : rawDt;
    if (dt <= 0) return;

    // 1. Update shatter shards
    let shardsDirty = false;
    for (let i = 0; i < SHARD_COUNT; i++) {
      if (this.sActive[i] === 0) continue;
      shardsDirty = true;

      const age = this.sAge[i] + dt;
      const life = this.sLife[i];
      if (age >= life) {
        this.sActive[i] = 0;
        this.tmpScale.set(0, 0, 0);
        this.tmpPos.set(0, -100, 0);
        this.tmpQuat.identity();
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.shardMesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      this.sAge[i] = age;
      this.sVy[i] += GRAVITY * dt;

      let px = this.sPx[i] + this.sVx[i] * dt;
      let py = this.sPy[i] + this.sVy[i] * dt;
      let pz = this.sPz[i] + this.sVz[i] * dt;

      // Floor bounce at y = 0.04
      if (py < 0.04) {
        py = 0.04;
        if (this.sVy[i] < -0.5) {
          this.sVy[i] = -this.sVy[i] * 0.42;
        } else {
          this.sVy[i] = 0;
        }
        this.sVx[i] *= 0.72;
        this.sVz[i] *= 0.72;
        this.sAvx[i] *= 0.72;
        this.sAvy[i] *= 0.72;
        this.sAvz[i] *= 0.72;
      }

      this.sPx[i] = px;
      this.sPy[i] = py;
      this.sPz[i] = pz;

      this.sRx[i] += this.sAvx[i] * dt;
      this.sRy[i] += this.sAvy[i] * dt;
      this.sRz[i] += this.sAvz[i] * dt;

      const t = age / life;
      const fade = t > 0.68 ? 1 - (t - 0.68) / 0.32 : 1;
      const s = this.sScale[i] * fade;

      this.tmpPos.set(px, py, pz);
      this.tmpEuler.set(this.sRx[i], this.sRy[i], this.sRz[i]);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(s, s * 0.72, s * 1.25);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.shardMesh.setMatrixAt(i, this.tmpMat);
    }
    if (shardsDirty) {
      this.shardMesh.instanceMatrix.needsUpdate = true;
    }

    // 2. Update wall impact chips
    let impactsDirty = false;
    for (let i = 0; i < IMPACT_COUNT; i++) {
      if (this.iActive[i] === 0) continue;
      impactsDirty = true;

      const age = this.iAge[i] + dt;
      const life = this.iLife[i];
      if (age >= life) {
        this.iActive[i] = 0;
        this.tmpScale.set(0, 0, 0);
        this.tmpPos.set(0, -100, 0);
        this.tmpQuat.identity();
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.impactMesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      this.iAge[i] = age;
      this.iVy[i] += GRAVITY * 0.65 * dt;
      this.iPx[i] += this.iVx[i] * dt;
      this.iPy[i] += this.iVy[i] * dt;
      this.iPz[i] += this.iVz[i] * dt;

      this.iRx[i] += 7.0 * dt;
      this.iRy[i] += 5.5 * dt;

      const fade = 1 - age / life;
      const s = this.iScale[i] * fade;

      this.tmpPos.set(this.iPx[i], this.iPy[i], this.iPz[i]);
      this.tmpEuler.set(this.iRx[i], this.iRy[i], this.iRz[i]);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(s, s, s);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.impactMesh.setMatrixAt(i, this.tmpMat);
    }
    if (impactsDirty) {
      this.impactMesh.instanceMatrix.needsUpdate = true;
    }

    // 3. Update glowing tracers
    let tracersDirty = false;
    let tracerColorDirty = false;
    for (let i = 0; i < TRACER_COUNT; i++) {
      if (this.tActive[i] === 0) continue;
      tracersDirty = true;

      const age = this.tAge[i] + dt;
      const life = this.tLife[i];
      if (age >= life) {
        this.tActive[i] = 0;
        this.tmpScale.set(0, 0, 0);
        this.tmpPos.set(0, -100, 0);
        this.tmpQuat.identity();
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.tracerMesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      this.tAge[i] = age;
      const fade = 1 - age / life;
      const thickness = (this.tEnemy[i] === 1 ? 1.45 : 1.0) * (0.25 + 0.75 * fade);

      this.tmpDir.set(this.tDx[i], this.tDy[i], this.tDz[i]);
      this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpDir);
      this.tmpPos.set(this.tMx[i], this.tMy[i], this.tMz[i]);
      this.tmpScale.set(thickness, this.tLen[i], thickness);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.tracerMesh.setMatrixAt(i, this.tmpMat);

      this.tmpColor
        .copy(this.tEnemy[i] === 1 ? COLOR_TRACER_ENEMY : COLOR_TRACER_PLAYER)
        .multiplyScalar(fade * fade);
      this.tracerMesh.setColorAt(i, this.tmpColor);
      tracerColorDirty = true;
    }
    if (tracersDirty) {
      this.tracerMesh.instanceMatrix.needsUpdate = true;
    }
    if (tracerColorDirty && this.tracerMesh.instanceColor) {
      this.tracerMesh.instanceColor.needsUpdate = true;
    }
  }

  reset(): void {
    this.sActive.fill(0);
    this.iActive.fill(0);
    this.tActive.fill(0);
    this.shardCursor = 0;
    this.impactCursor = 0;
    this.tracerCursor = 0;
    this.initHiddenInstances();
  }

  dispose(): void {
    this.shardGeo.dispose();
    this.shardMat.dispose();
    this.impactGeo.dispose();
    this.impactMat.dispose();
    this.tracerGeo.dispose();
    this.tracerMat.dispose();
    this.group.parent?.remove(this.group);
  }
}
