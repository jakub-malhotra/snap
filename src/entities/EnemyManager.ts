import * as THREE from 'three';
import type {
  ColliderBox,
  ColliderRamp,
  EnemyArchetype,
  EnemySnapshot,
  EnemySpawnPoint,
  HitResult,
  HitZone,
  IParticleSystem,
  MaterialPalette,
  Vec3Like,
} from '../engine/types';

type EnemyAIState = 'idle' | 'alert' | 'telegraph' | 'fire' | 'recover';

interface EnemyStats {
  hp: number;
  moveSpeed: number;
  telegraphDuration: number;
  recoverDuration: number;
  damage: number;
  detectRange: number;
  preferredRange: number;
}

const ARCHETYPE_STATS: Record<EnemyArchetype, EnemyStats> = {
  sentinel: {
    hp: 100,
    moveSpeed: 0,
    telegraphDuration: 0.56,
    recoverDuration: 0.85,
    damage: 32,
    detectRange: 52,
    preferredRange: 18,
  },
  rusher: {
    hp: 85,
    moveSpeed: 6.0,
    telegraphDuration: 0.45,
    recoverDuration: 0.62,
    damage: 26,
    detectRange: 64,
    preferredRange: 8.5,
  },
  marksman: {
    hp: 90,
    moveSpeed: 2.1,
    telegraphDuration: 0.42,
    recoverDuration: 1.12,
    damage: 42,
    detectRange: 75,
    preferredRange: 26,
  },
};

interface EnemyEntity {
  id: number;
  archetype: EnemyArchetype;
  spawnPos: Vec3Like;
  patrolOffset: Vec3Like;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  alive: boolean;

  state: EnemyAIState;
  stateTimer: number;
  telegraphDuration: number;
  telegraphAlpha: number;
  losLostTimer: number;
  peekPhase: number;
  peekDir: number;
  legPhase: number;
  flinchTimer: number;
  laserLength: number;

  root: THREE.Group;
  bodyGroup: THREE.Group;
  headMesh: THREE.Mesh;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  weaponArm: THREE.Group;
  glintMesh: THREE.Mesh;
  laserLine: THREE.Line;
  laserPositions: Float32Array;
  hitMeshes: THREE.Mesh[];
}

export interface EnemyUpdateContext {
  playerPos: Vec3Like;
  playerEye: Vec3Like;
  playerYaw: number;
  boxes: ColliderBox[];
  ramps: ColliderRamp[];
  raycastWorld: (o: Vec3Like, d: Vec3Like, maxDist: number) => HitResult;
  waveNumber?: number;
  onTelegraph?: (pan: number) => void;
  onFire?: (
    start: Vec3Like,
    end: Vec3Like,
    damage: number,
    sourcePos: Vec3Like,
    pan: number,
  ) => void;
}

const EYE_OFFSET_Y = 1.56;
const MUZZLE_LOCAL_X = 0.27;
const MUZZLE_LOCAL_Y = 1.24;
const MUZZLE_LOCAL_Z = 0.64;
const ENEMY_RADIUS = 0.36;

export class EnemyManager {
  public readonly group: THREE.Group;

  private readonly palette: MaterialPalette;
  private readonly particles: IParticleSystem;

  private readonly enemies: EnemyEntity[] = [];
  private readonly enemyById = new Map<number, EnemyEntity>();
  private nextId = 1;

  private savedLiveSnapshots: EnemySnapshot[] | null = null;

  // Shared procedural geometries (disposed in dispose())
  private readonly sharedGeos: THREE.BufferGeometry[] = [];
  private readonly laserMat: THREE.LineBasicMaterial;
  private readonly gunAccentMat: THREE.MeshStandardMaterial;

  private readonly headGeo: THREE.BufferGeometry;
  private readonly neckGeo: THREE.BufferGeometry;
  private readonly torsoGeo: THREE.BufferGeometry;
  private readonly shoulderGeo: THREE.BufferGeometry;
  private readonly pelvisGeo: THREE.BufferGeometry;
  private readonly legGeo: THREE.BufferGeometry;
  private readonly armGeo: THREE.BufferGeometry;
  private readonly weaponGeo: THREE.BufferGeometry;
  private readonly glintGeo: THREE.BufferGeometry;

  private readonly raycaster = new THREE.Raycaster();
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpNormalMat = new THREE.Matrix3();
  private readonly tmpMuzzle = new THREE.Vector3();

  constructor(palette: MaterialPalette, particles: IParticleSystem) {
    this.palette = palette;
    this.particles = particles;
    this.group = new THREE.Group();
    this.group.name = 'EnemyManagerRoot';

    this.gunAccentMat = new THREE.MeshStandardMaterial({
      color: 0x2c3037,
      roughness: 0.45,
      metalness: 0.55,
    });
    this.laserMat = new THREE.LineBasicMaterial({
      color: 0xff2438,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.headGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.18, 0));
    this.neckGeo = this.trackGeo(new THREE.CylinderGeometry(0.055, 0.068, 0.10, 6));
    this.torsoGeo = this.trackGeo(new THREE.BoxGeometry(0.46, 0.48, 0.25));
    this.shoulderGeo = this.trackGeo(new THREE.BoxGeometry(0.60, 0.12, 0.28));
    this.pelvisGeo = this.trackGeo(new THREE.BoxGeometry(0.38, 0.16, 0.23));
    this.legGeo = this.trackGeo(new THREE.BoxGeometry(0.14, 0.76, 0.16));
    this.armGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 0.11, 0.44));
    this.weaponGeo = this.trackGeo(new THREE.BoxGeometry(0.065, 0.08, 0.42));
    this.glintGeo = this.trackGeo(new THREE.OctahedronGeometry(0.095, 0));
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.sharedGeos.push(geo);
    return geo;
  }

  public clear(): void {
    for (const e of this.enemies) {
      e.laserLine.geometry.dispose();
      this.group.remove(e.root);
    }
    this.enemies.length = 0;
    this.enemyById.clear();
    this.savedLiveSnapshots = null;
  }

  public spawn(point: EnemySpawnPoint): number {
    const id = this.nextId++;
    const stats = ARCHETYPE_STATS[point.archetype];

    const root = new THREE.Group();
    root.name = `Enemy_${id}_${point.archetype}`;
    root.position.set(point.position.x, point.position.y, point.position.z);
    root.rotation.y = point.yaw;

    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    const hitMeshes: THREE.Mesh[] = [];
    const registerHitMesh = (mesh: THREE.Mesh, hitZone: HitZone) => {
      mesh.userData = { enemyId: id, hitZone };
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      hitMeshes.push(mesh);
    };

    // Lower body: pelvis + articulated stride legs (y: 0.0 -> 0.86)
    const pelvis = new THREE.Mesh(this.pelvisGeo, this.palette.enemyBody);
    pelvis.position.set(0, 0.82, 0);
    registerHitMesh(pelvis, 'lower_body');
    bodyGroup.add(pelvis);

    const leftLeg = new THREE.Group();
    leftLeg.position.set(-0.125, 0.76, 0);
    const leftLegMesh = new THREE.Mesh(this.legGeo, this.palette.enemyBody);
    leftLegMesh.position.set(0, -0.38, 0);
    registerHitMesh(leftLegMesh, 'lower_body');
    leftLeg.add(leftLegMesh);
    bodyGroup.add(leftLeg);

    const rightLeg = new THREE.Group();
    rightLeg.position.set(0.125, 0.76, 0);
    const rightLegMesh = new THREE.Mesh(this.legGeo, this.palette.enemyBody);
    rightLegMesh.position.set(0, -0.38, 0);
    registerHitMesh(rightLegMesh, 'lower_body');
    rightLeg.add(rightLegMesh);
    bodyGroup.add(rightLeg);

    // Upper torso: brutalist chest + broad shoulder slab + neck strut (y: 0.88 -> 1.44)
    const torso = new THREE.Mesh(this.torsoGeo, this.palette.enemyBody);
    torso.position.set(0, 1.13, 0);
    if (point.archetype === 'rusher') {
      torso.scale.set(0.95, 1.0, 1.06);
    } else if (point.archetype === 'marksman') {
      torso.scale.set(0.88, 1.04, 0.92);
    }
    registerHitMesh(torso, 'upper_torso');
    bodyGroup.add(torso);

    const shoulders = new THREE.Mesh(this.shoulderGeo, this.palette.enemyBody);
    shoulders.position.set(0, 1.32, 0);
    registerHitMesh(shoulders, 'upper_torso');
    bodyGroup.add(shoulders);

    const neck = new THREE.Mesh(this.neckGeo, this.gunAccentMat);
    neck.position.set(0, 1.42, 0);
    bodyGroup.add(neck);

    // High-contrast faceted SNAP Crimson head clearly separated above shoulders (center y=1.59)
    const headMesh = new THREE.Mesh(this.headGeo, this.palette.enemyHead);
    headMesh.position.set(0, 1.60, 0);
    headMesh.rotation.set(0.18, Math.PI * 0.25, 0.12);
    registerHitMesh(headMesh, 'head');
    bodyGroup.add(headMesh);

    // Weapon arm (+Z local forward)
    const weaponArm = new THREE.Group();
    weaponArm.position.set(0.27, 1.24, 0.04);
    const armMesh = new THREE.Mesh(this.armGeo, this.palette.enemyBody);
    armMesh.position.set(0, 0, 0.18);
    registerHitMesh(armMesh, 'upper_torso');
    weaponArm.add(armMesh);

    const gunMesh = new THREE.Mesh(this.weaponGeo, this.gunAccentMat);
    gunMesh.position.set(0, 0.01, 0.42);
    weaponArm.add(gunMesh);

    const glintMesh = new THREE.Mesh(this.glintGeo, this.palette.enemyGlint);
    glintMesh.position.set(0, 0.01, 0.62);
    glintMesh.visible = false;
    weaponArm.add(glintMesh);
    bodyGroup.add(weaponArm);

    // Per-enemy crimson targeting laser line in local space (+Z forward)
    const laserPositions = new Float32Array(6);
    laserPositions[0] = MUZZLE_LOCAL_X;
    laserPositions[1] = MUZZLE_LOCAL_Y;
    laserPositions[2] = MUZZLE_LOCAL_Z;
    laserPositions[3] = MUZZLE_LOCAL_X;
    laserPositions[4] = MUZZLE_LOCAL_Y;
    laserPositions[5] = MUZZLE_LOCAL_Z + 18;
    const laserGeo = new THREE.BufferGeometry();
    laserGeo.setAttribute('position', new THREE.BufferAttribute(laserPositions, 3));
    const laserLine = new THREE.Line(laserGeo, this.laserMat);
    laserLine.frustumCulled = false;
    laserLine.visible = false;
    root.add(laserLine);

    this.group.add(root);

    const entity: EnemyEntity = {
      id,
      archetype: point.archetype,
      spawnPos: {
        x: point.position.x,
        y: point.position.y,
        z: point.position.z,
      },
      patrolOffset: point.patrolOffset
        ? { x: point.patrolOffset.x, y: point.patrolOffset.y, z: point.patrolOffset.z }
        : { x: 0, y: 0, z: 0 },
      x: point.position.x,
      y: point.position.y,
      z: point.position.z,
      yaw: point.yaw,
      hp: stats.hp,
      maxHp: stats.hp,
      alive: true,
      state: 'idle',
      stateTimer: 0,
      telegraphDuration: stats.telegraphDuration,
      telegraphAlpha: 0,
      losLostTimer: 0,
      peekPhase: (id * 1.73) % (Math.PI * 2),
      peekDir: id % 2 === 0 ? 1 : -1,
      legPhase: 0,
      flinchTimer: 0,
      laserLength: 18,
      root,
      bodyGroup,
      headMesh,
      leftLeg,
      rightLeg,
      weaponArm,
      glintMesh,
      laserLine,
      laserPositions,
      hitMeshes,
    };

    this.enemies.push(entity);
    this.enemyById.set(id, entity);
    root.updateMatrixWorld(true);
    return id;
  }

  public spawnBatch(points: EnemySpawnPoint[]): void {
    for (let i = 0; i < points.length; i++) {
      this.spawn(points[i]);
    }
  }

  public raycastEnemies(origin: Vec3Like, dir: Vec3Like, maxDist: number): HitResult {
    this.group.updateMatrixWorld(true);
    this.tmpOrigin.set(origin.x, origin.y, origin.z);
    this.tmpDir.set(dir.x, dir.y, dir.z);
    const len = this.tmpDir.length();
    if (len < 1e-6) {
      return {
        hit: false,
        point: { x: origin.x, y: origin.y, z: origin.z },
        normal: { x: 0, y: 1, z: 0 },
        distance: maxDist,
      };
    }
    this.tmpDir.divideScalar(len);

    // Filter only alive enemy hitbox meshes
    const targets: THREE.Mesh[] = [];
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || !e.root.visible) continue;
      for (let j = 0; j < e.hitMeshes.length; j++) {
        targets.push(e.hitMeshes[j]);
      }
    }

    if (targets.length === 0) {
      return {
        hit: false,
        point: {
          x: origin.x + this.tmpDir.x * maxDist,
          y: origin.y + this.tmpDir.y * maxDist,
          z: origin.z + this.tmpDir.z * maxDist,
        },
        normal: { x: 0, y: 1, z: 0 },
        distance: maxDist,
      };
    }

    this.raycaster.set(this.tmpOrigin, this.tmpDir);
    this.raycaster.near = 0;
    this.raycaster.far = maxDist;

    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) {
      return {
        hit: false,
        point: {
          x: origin.x + this.tmpDir.x * maxDist,
          y: origin.y + this.tmpDir.y * maxDist,
          z: origin.z + this.tmpDir.z * maxDist,
        },
        normal: { x: 0, y: 1, z: 0 },
        distance: maxDist,
      };
    }

    const best = hits[0];
    if (best.face) {
      this.tmpNormalMat.getNormalMatrix(best.object.matrixWorld);
      this.tmpNormal.copy(best.face.normal).applyMatrix3(this.tmpNormalMat).normalize();
    } else {
      this.tmpNormal.set(-this.tmpDir.x, -this.tmpDir.y, -this.tmpDir.z);
    }

    const data = best.object.userData as { enemyId?: number; hitZone?: HitZone };
    return {
      hit: true,
      point: { x: best.point.x, y: best.point.y, z: best.point.z },
      normal: { x: this.tmpNormal.x, y: this.tmpNormal.y, z: this.tmpNormal.z },
      distance: best.distance,
      enemyId: data.enemyId,
      hitZone: data.hitZone,
    };
  }

  public damageEnemy(
    id: number,
    damage: number,
    hitZone: HitZone,
    hitPoint: Vec3Like,
    shotDir: Vec3Like,
  ): { killed: boolean; isHeadshot: boolean; position: Vec3Like } {
    const enemy = this.enemyById.get(id);
    const isHeadshot = hitZone === 'head';
    if (!enemy || !enemy.alive) {
      return {
        killed: false,
        isHeadshot,
        position: { x: hitPoint.x, y: hitPoint.y, z: hitPoint.z },
      };
    }

    enemy.hp -= damage;
    enemy.flinchTimer = 0.12;

    const dirLen = Math.hypot(shotDir.x, shotDir.y, shotDir.z) || 1;
    const nx = shotDir.x / dirLen;
    const ny = shotDir.y / dirLen;
    const nz = shotDir.z / dirLen;

    if (enemy.hp <= 0) {
      enemy.hp = 0;
      enemy.alive = false;
      enemy.telegraphAlpha = 0;
      enemy.root.visible = false;
      enemy.laserLine.visible = false;
      enemy.glintMesh.visible = false;

      const knock = isHeadshot ? 8.5 : 6.0;
      this.particles.spawnShatter(
        hitPoint,
        {
          x: nx * knock,
          y: ny * knock + (isHeadshot ? 2.8 : 1.6),
          z: nz * knock,
        },
        isHeadshot,
        isHeadshot ? 22 : 14,
      );

      return {
        killed: true,
        isHeadshot,
        position: { x: enemy.x, y: enemy.y, z: enemy.z },
      };
    }

    // Wake up immediately when tagged
    if (enemy.state === 'idle') {
      enemy.state = 'alert';
      enemy.stateTimer = 0;
    }

    return {
      killed: false,
      isHeadshot,
      position: { x: enemy.x, y: enemy.y, z: enemy.z },
    };
  }

  public update(dt: number, ctx: EnemyUpdateContext): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    const wave = Math.max(1, ctx.waveNumber ?? 1);
    // Subtle wave scaling: higher waves tighten telegraph & boost rusher speed slightly
    const telegraphScale = Math.max(0.76, 1 - (wave - 1) * 0.03);
    const speedScale = Math.min(1.28, 1 + (wave - 1) * 0.035);

    const rightX = Math.cos(ctx.playerYaw);
    const rightZ = -Math.sin(ctx.playerYaw);

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;

      const stats = ARCHETYPE_STATS[e.archetype];
      const toPx = ctx.playerEye.x - e.x;
      const toPy = ctx.playerEye.y - (e.y + EYE_OFFSET_Y);
      const toPz = ctx.playerEye.z - e.z;
      const distXZ = Math.hypot(toPx, toPz);
      const dist3D = Math.hypot(toPx, toPy, toPz);

      const dirX = dist3D > 1e-4 ? toPx / dist3D : 0;
      const dirY = dist3D > 1e-4 ? toPy / dist3D : 0;
      const dirZ = dist3D > 1e-4 ? toPz / dist3D : 1;

      // Stereo pan from player's viewpoint (-1 left .. +1 right)
      const invDist = distXZ > 1e-4 ? 1 / distXZ : 0;
      const pan = Math.max(-1, Math.min(1, (-toPx * rightX + -toPz * rightZ) * invDist));

      const hasLos =
        dist3D <= stats.detectRange &&
        this.checkLineOfSight(
          e.x,
          e.y + EYE_OFFSET_Y,
          e.z,
          dirX,
          dirY,
          dirZ,
          dist3D,
          ctx.raycastWorld,
        );

      const targetYaw = Math.atan2(toPx, toPz);

      // AI state transitions
      let moveVx = 0;
      let moveVz = 0;

      if (e.state === 'idle') {
        e.telegraphAlpha = Math.max(0, e.telegraphAlpha - safeDt * 6);
        if (hasLos) {
          e.state = 'alert';
          e.stateTimer = 0;
          e.losLostTimer = 0;
        }
      } else if (e.state === 'alert') {
        e.telegraphAlpha = Math.max(0, e.telegraphAlpha - safeDt * 6);
        e.stateTimer += safeDt;
        e.yaw = rotateTowardAngle(e.yaw, targetYaw, safeDt * (e.archetype === 'sentinel' ? 6.5 : 8.5));

        if (e.archetype === 'rusher') {
          // Sprint aggressively toward player, flanking slightly on close approach
          const speed = stats.moveSpeed * speedScale;
          const nx = distXZ > 0.01 ? toPx / distXZ : 0;
          const nz = distXZ > 0.01 ? toPz / distXZ : 1;
          if (distXZ > stats.preferredRange) {
            // Add subtle diagonal flank vector so rushers spread cleanly
            const flank = e.peekDir * 0.28;
            moveVx = (nx - nz * flank) * speed;
            moveVz = (nz + nx * flank) * speed;
          } else {
            // Strafe around cover range
            moveVx = -nz * e.peekDir * speed * 0.65;
            moveVz = nx * e.peekDir * speed * 0.65;
          }
        } else if (e.archetype === 'marksman') {
          // Gentle horizontal strafe along patrolOffset or perpendicular to sightline
          e.peekPhase += safeDt * 1.4;
          const pxLen = Math.hypot(e.patrolOffset.x, e.patrolOffset.z);
          if (pxLen > 0.3) {
            const pT = Math.sin(e.peekPhase) * 0.5 + 0.5;
            const tx = e.spawnPos.x + e.patrolOffset.x * pT;
            const tz = e.spawnPos.z + e.patrolOffset.z * pT;
            const dtx = tx - e.x;
            const dtz = tz - e.z;
            const dtl = Math.hypot(dtx, dtz);
            if (dtl > 0.1) {
              moveVx = (dtx / dtl) * stats.moveSpeed;
              moveVz = (dtz / dtl) * stats.moveSpeed;
            }
          }
        } else {
          // Killhouse sentinel: subtle tactical peek oscillation around spawn/patrolOffset
          e.peekPhase += safeDt * 1.15;
          const pxLen = Math.hypot(e.patrolOffset.x, e.patrolOffset.z);
          if (pxLen > 0.25) {
            const s = Math.sin(e.peekPhase) * 0.5 + 0.5;
            e.x = e.spawnPos.x + e.patrolOffset.x * s;
            e.z = e.spawnPos.z + e.patrolOffset.z * s;
          }
        }

        const readyTime = e.archetype === 'sentinel' ? 0.24 : e.archetype === 'rusher' ? 0.30 : 0.36;
        if (hasLos && e.stateTimer >= readyTime) {
          e.state = 'telegraph';
          e.stateTimer = 0;
          e.losLostTimer = 0;
          e.telegraphDuration = Math.max(0.32, stats.telegraphDuration * telegraphScale);
          ctx.onTelegraph?.(pan);
        }
      } else if (e.state === 'telegraph') {
        e.stateTimer += safeDt;
        e.yaw = rotateTowardAngle(e.yaw, targetYaw, safeDt * 12);
        e.telegraphAlpha = Math.min(1, e.stateTimer / Math.max(0.1, e.telegraphDuration));

        if (!hasLos) {
          e.losLostTimer += safeDt;
          if (e.losLostTimer > 0.24) {
            e.state = 'alert';
            e.stateTimer = 0;
            e.telegraphAlpha = 0;
          }
        } else {
          e.losLostTimer = 0;
        }

        if (e.archetype === 'rusher' && distXZ > stats.preferredRange * 0.7) {
          // Keep creeping forward slightly while winding up
          const speed = stats.moveSpeed * 0.42;
          const nx = distXZ > 0.01 ? toPx / distXZ : 0;
          const nz = distXZ > 0.01 ? toPz / distXZ : 1;
          moveVx = nx * speed;
          moveVz = nz * speed;
        }

        if (e.state === 'telegraph' && e.stateTimer >= e.telegraphDuration) {
          e.state = 'fire';
        }
      } else if (e.state === 'fire') {
        if (hasLos) {
          const muzzle = this.getMuzzleWorldPos(e, this.tmpMuzzle);
          ctx.onFire?.(
            { x: muzzle.x, y: muzzle.y, z: muzzle.z },
            { x: ctx.playerEye.x, y: ctx.playerEye.y - 0.06, z: ctx.playerEye.z },
            stats.damage,
            { x: e.x, y: e.y + 1.1, z: e.z },
            pan,
          );
          e.state = 'recover';
          e.stateTimer = 0;
          e.telegraphAlpha = 0.85;
        } else {
          e.state = 'alert';
          e.stateTimer = 0;
          e.telegraphAlpha = 0;
        }
      } else if (e.state === 'recover') {
        e.stateTimer += safeDt;
        e.telegraphAlpha = Math.max(0, e.telegraphAlpha - safeDt * 5.0);
        e.yaw = rotateTowardAngle(e.yaw, targetYaw, safeDt * 6.5);

        if (e.archetype === 'rusher') {
          const speed = stats.moveSpeed * 0.85;
          const nx = distXZ > 0.01 ? toPx / distXZ : 0;
          const nz = distXZ > 0.01 ? toPz / distXZ : 1;
          moveVx = -nz * e.peekDir * speed + nx * speed * 0.25;
          moveVz = nx * e.peekDir * speed + nz * speed * 0.25;
        }

        if (e.stateTimer >= stats.recoverDuration) {
          e.state = 'alert';
          e.stateTimer = 0;
          e.peekDir = -e.peekDir;
        }
      }

      // Apply movement with wall avoidance & ramp/floor grounding
      if (Math.abs(moveVx) > 0.01 || Math.abs(moveVz) > 0.01) {
        const steered = this.steerAroundWalls(e, moveVx, moveVz, ctx.raycastWorld);
        const nextX = e.x + steered.x * safeDt;
        const nextZ = e.z + steered.z * safeDt;
        const resolved = this.resolveSimpleCollision(nextX, e.y, nextZ, ctx.boxes, ctx.ramps);
        const moved = Math.hypot(resolved.x - e.x, resolved.z - e.z);
        e.x = resolved.x;
        e.y = resolved.y;
        e.z = resolved.z;
        e.legPhase += moved * 2.8;
      }

      // Compute exact laser distance clamped to world / player
      if (e.telegraphAlpha > 0.02) {
        const muzzle = this.getMuzzleWorldPos(e, this.tmpMuzzle);
        const ldx = ctx.playerEye.x - muzzle.x;
        const ldy = ctx.playerEye.y - 0.08 - muzzle.y;
        const ldz = ctx.playerEye.z - muzzle.z;
        const lDist = Math.hypot(ldx, ldy, ldz);
        let clampedDist = Math.max(0.5, lDist);
        if (lDist > 0.5) {
          const laserWorldHit = ctx.raycastWorld(
            { x: muzzle.x, y: muzzle.y, z: muzzle.z },
            { x: ldx / lDist, y: ldy / lDist, z: ldz / lDist },
            lDist,
          );
          if (laserWorldHit.hit && laserWorldHit.distance < clampedDist) {
            clampedDist = Math.max(0.2, laserWorldHit.distance);
          }
        }
        e.laserLength = clampedDist;
        const frac = lDist > 1e-4 ? clampedDist / lDist : 1;
        const endX = muzzle.x + ldx * frac;
        const endY = muzzle.y + ldy * frac;
        const endZ = muzzle.z + ldz * frac;
        // Inverse Y rotation to convert world endpoint to enemy-local coords
        const sinY = Math.sin(e.yaw);
        const cosY = Math.cos(e.yaw);
        const relX = endX - e.x;
        const relY = endY - e.y;
        const relZ = endZ - e.z;
        const lx = relX * cosY - relZ * sinY;
        const lz = relX * sinY + relZ * cosY;
        e.laserPositions[3] = lx;
        e.laserPositions[4] = relY;
        e.laserPositions[5] = lz;
        const attr = e.laserLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        attr.needsUpdate = true;
      }

      // Decay non-lethal hit flinch
      if (e.flinchTimer > 0) {
        e.flinchTimer = Math.max(0, e.flinchTimer - safeDt);
      }

      this.syncVisuals(e, true);
    }
  }

  private getMuzzleWorldPos(e: EnemyEntity, out: THREE.Vector3): THREE.Vector3 {
    const sinY = Math.sin(e.yaw);
    const cosY = Math.cos(e.yaw);
    out.set(
      e.x + MUZZLE_LOCAL_X * cosY + MUZZLE_LOCAL_Z * sinY,
      e.y + MUZZLE_LOCAL_Y,
      e.z - MUZZLE_LOCAL_X * sinY + MUZZLE_LOCAL_Z * cosY,
    );
    return out;
  }

  private checkLineOfSight(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    dist: number,
    raycastWorld: (o: Vec3Like, d: Vec3Like, maxDist: number) => HitResult,
  ): boolean {
    if (dist < 0.35) return true;
    const hit = raycastWorld({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz }, dist);
    return !hit.hit || hit.distance >= dist - 0.18;
  }

  private steerAroundWalls(
    e: EnemyEntity,
    vx: number,
    vz: number,
    raycastWorld: (o: Vec3Like, d: Vec3Like, maxDist: number) => HitResult,
  ): { x: number; z: number } {
    const speed = Math.hypot(vx, vz);
    if (speed < 0.05) return { x: 0, z: 0 };
    const nx = vx / speed;
    const nz = vz / speed;
    const probeDist = 1.6;
    const origin = { x: e.x, y: e.y + 0.9, z: e.z };

    const front = raycastWorld(origin, { x: nx, y: 0, z: nz }, probeDist);
    if (!front.hit) return { x: vx, z: vz };

    // Test left & right 55° feelers to glide cleanly around brutalist slabs/pillars
    const cosA = Math.cos(0.95);
    const sinA = Math.sin(0.95);
    const lx = nx * cosA - nz * sinA;
    const lz = nx * sinA + nz * cosA;
    const rx = nx * cosA + nz * sinA;
    const rz = -nx * sinA + nz * cosA;

    const hitL = raycastWorld(origin, { x: lx, y: 0, z: lz }, probeDist * 1.2);
    const hitR = raycastWorld(origin, { x: rx, y: 0, z: rz }, probeDist * 1.2);
    const distL = hitL.hit ? hitL.distance : probeDist * 1.2;
    const distR = hitR.hit ? hitR.distance : probeDist * 1.2;

    if (distL >= distR) {
      return { x: lx * speed, z: lz * speed };
    }
    return { x: rx * speed, z: rz * speed };
  }

  private resolveSimpleCollision(
    x: number,
    y: number,
    z: number,
    boxes: ColliderBox[],
    ramps: ColliderRamp[],
  ): { x: number; y: number; z: number } {
    let rx = x;
    let rz = z;
    let supportY = 0;

    // Step-up onto ramps
    for (let i = 0; i < ramps.length; i++) {
      const r = ramps[i];
      if (rx >= r.minX && rx <= r.maxX && rz >= r.minZ && rz <= r.maxZ) {
        let t = 0;
        if (r.direction === '+x') t = (rx - r.minX) / Math.max(0.001, r.maxX - r.minX);
        else if (r.direction === '-x') t = (r.maxX - rx) / Math.max(0.001, r.maxX - r.minX);
        else if (r.direction === '+z') t = (rz - r.minZ) / Math.max(0.001, r.maxZ - r.minZ);
        else t = (r.maxZ - rz) / Math.max(0.001, r.maxZ - r.minZ);
        const ry = r.lowY + (r.highY - r.lowY) * Math.max(0, Math.min(1, t));
        if (ry <= y + 0.55 && ry > supportY) {
          supportY = ry;
        }
      }
    }

    // Push out of solid boxes & support on top decks
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (rx + ENEMY_RADIUS <= b.minX || rx - ENEMY_RADIUS >= b.maxX) continue;
      if (rz + ENEMY_RADIUS <= b.minZ || rz - ENEMY_RADIUS >= b.maxZ) continue;

      // Support deck surface below enemy feet + step clearance
      if (b.maxY <= y + 0.45 && b.maxY > supportY && rx >= b.minX && rx <= b.maxX && rz >= b.minZ && rz <= b.maxZ) {
        supportY = b.maxY;
        continue;
      }

      if (y + 1.75 <= b.minY || y + 0.45 >= b.maxY) continue;

      // Resolve along minimum penetration axis in XZ
      const penLeft = rx + ENEMY_RADIUS - b.minX;
      const penRight = b.maxX - (rx - ENEMY_RADIUS);
      const penFront = rz + ENEMY_RADIUS - b.minZ;
      const penBack = b.maxZ - (rz - ENEMY_RADIUS);
      const minPen = Math.min(penLeft, penRight, penFront, penBack);

      if (minPen === penLeft) rx -= penLeft;
      else if (minPen === penRight) rx += penRight;
      else if (minPen === penFront) rz -= penFront;
      else rz += penBack;
    }

    return { x: rx, y: supportY, z: rz };
  }

  private syncVisuals(e: EnemyEntity, customLaserEnd: boolean): void {
    e.root.visible = e.alive;
    if (!e.alive) {
      e.laserLine.visible = false;
      e.glintMesh.visible = false;
      return;
    }

    e.root.position.set(e.x, e.y, e.z);
    e.root.rotation.y = e.yaw;

    // Animated stride legs
    const swing = Math.sin(e.legPhase) * 0.52;
    e.leftLeg.rotation.x = swing;
    e.rightLeg.rotation.x = -swing;

    // Crisp subtle flinch recoil when tagged
    const flinch = e.flinchTimer > 0 ? Math.sin((e.flinchTimer / 0.12) * Math.PI) * 0.16 : 0;
    e.bodyGroup.rotation.x = -flinch;

    // Gentle head rotation so faceted crimson octahedron catches light sharply
    e.headMesh.rotation.y = Math.PI * 0.25 + Math.sin(e.peekPhase * 0.8) * 0.18;

    // Telegraph glint & laser visibility
    const tAlpha = Math.max(0, Math.min(1, e.telegraphAlpha));
    if (tAlpha > 0.02) {
      e.glintMesh.visible = true;
      const pulse = 0.72 + Math.sin(tAlpha * Math.PI * 6) * 0.28;
      const gScale = (0.35 + tAlpha * 1.35) * pulse;
      e.glintMesh.scale.setScalar(gScale);
      e.glintMesh.rotation.z = tAlpha * Math.PI * 2;

      e.laserLine.visible = true;
      if (!customLaserEnd) {
        e.laserPositions[3] = MUZZLE_LOCAL_X;
        e.laserPositions[4] = MUZZLE_LOCAL_Y;
        e.laserPositions[5] = MUZZLE_LOCAL_Z + e.laserLength;
        const attr = e.laserLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        attr.needsUpdate = true;
      }
    } else {
      e.glintMesh.visible = false;
      e.laserLine.visible = false;
    }
  }

  public getAliveCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].alive) count++;
    }
    return count;
  }

  public getTotalCount(): number {
    return this.enemies.length;
  }

  public getSnapshots(): EnemySnapshot[] {
    const out: EnemySnapshot[] = new Array(this.enemies.length);
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      out[i] = {
        id: e.id,
        x: e.x,
        y: e.y,
        z: e.z,
        yaw: e.yaw,
        alive: e.alive,
        telegraphAlpha: e.telegraphAlpha,
        legPhase: e.legPhase,
        archetype: e.archetype,
      };
    }
    return out;
  }

  public applyReplaySnapshots(snapshots: EnemySnapshot[]): void {
    if (this.savedLiveSnapshots === null) {
      this.savedLiveSnapshots = this.getSnapshots();
    }

    const seenIds = new Set<number>();
    for (let i = 0; i < snapshots.length; i++) {
      const snap = snapshots[i];
      seenIds.add(snap.id);
      const e = this.enemyById.get(snap.id);
      if (!e) continue;

      e.x = snap.x;
      e.y = snap.y;
      e.z = snap.z;
      e.yaw = snap.yaw;
      e.alive = snap.alive;
      e.telegraphAlpha = snap.telegraphAlpha;
      e.legPhase = snap.legPhase;
      e.flinchTimer = 0;
      e.laserLength = 18;
      this.syncVisuals(e, false);
    }

    // Hide any enemies absent from the replay frame
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!seenIds.has(e.id)) {
        e.root.visible = false;
        e.laserLine.visible = false;
        e.glintMesh.visible = false;
      }
    }
  }

  public restoreFromLiveState(): void {
    if (this.savedLiveSnapshots === null) return;
    const saved = this.savedLiveSnapshots;
    this.savedLiveSnapshots = null;
    for (let i = 0; i < saved.length; i++) {
      const snap = saved[i];
      const e = this.enemyById.get(snap.id);
      if (!e) continue;
      e.x = snap.x;
      e.y = snap.y;
      e.z = snap.z;
      e.yaw = snap.yaw;
      e.alive = snap.alive;
      e.telegraphAlpha = snap.telegraphAlpha;
      e.legPhase = snap.legPhase;
      e.flinchTimer = 0;
      this.syncVisuals(e, false);
    }
  }

  public dispose(): void {
    this.clear();
    for (const geo of this.sharedGeos) {
      geo.dispose();
    }
    this.sharedGeos.length = 0;
    this.laserMat.dispose();
    this.gunAccentMat.dispose();
  }
}

function rotateTowardAngle(current: number, target: number, maxStep: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  if (Math.abs(diff) <= maxStep) return target;
  return current + Math.sign(diff) * maxStep;
}
