import * as THREE from 'three';
import { resolvePlayerMovement, type MoveResult } from '../engine/Physics';
import {
  DIFFICULTY_CONFIGS,
  type ColliderBox,
  type ColliderOBB,
  type ColliderRamp,
  type DifficultyTier,
  type EnemyArchetype,
  type EnemySnapshot,
  type EnemySpawnPoint,
  type HitResult,
  type HitZone,
  type IParticleSystem,
  type MaterialPalette,
  type Vec3Like,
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
  baseSpreadRad: number;
}

const ARCHETYPE_STATS: Record<EnemyArchetype, EnemyStats> = {
  sentinel: {
    hp: 100,
    moveSpeed: 0,
    telegraphDuration: 0.82,
    recoverDuration: 1.55,
    damage: 20,
    detectRange: 52,
    preferredRange: 18,
    baseSpreadRad: 0.032,
  },
  rusher: {
    hp: 85,
    moveSpeed: 6.0,
    telegraphDuration: 1.15,
    recoverDuration: 1.90,
    damage: 12,
    detectRange: 64,
    preferredRange: 8.5,
    baseSpreadRad: 0.050,
  },
  marksman: {
    hp: 90,
    moveSpeed: 2.1,
    telegraphDuration: 1.38,
    recoverDuration: 2.40,
    damage: 16,
    detectRange: 75,
    preferredRange: 26,
    baseSpreadRad: 0.026,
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
  vy: number;
  yaw: number;
  hp: number;
  maxHp: number;
  alive: boolean;

  state: EnemyAIState;
  stateTimer: number;
  spawnGraceTimer: number;
  shotsFiredAtTarget: number;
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
  hitboxGroup: THREE.Group;
  headMesh: THREE.Mesh;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  weaponArm: THREE.Group;
  glintMesh: THREE.Mesh;
  laserLine: THREE.Line;
  laserPositions: Float32Array;
  hitMeshes: THREE.Mesh[];
}

export type WorldRaycastFn = (
  o: Vec3Like,
  d: Vec3Like,
  maxDist: number,
  out?: HitResult,
) => HitResult;

export interface EnemyUpdateContext {
  playerPos: Vec3Like;
  playerEye: Vec3Like;
  playerYaw: number;
  playerSpeed?: number;
  playerSprinting?: boolean;
  playerSliding?: boolean;
  playerGrounded?: boolean;
  maxConcurrentAttackers?: number;
  difficulty?: DifficultyTier;
  boxes: ColliderBox[];
  ramps: ColliderRamp[];
  obbs?: readonly ColliderOBB[];
  raycastWorld: WorldRaycastFn;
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
const ENEMY_HEIGHT = 1.75;
const ENEMY_GRAVITY = 21.0;
const PLAYER_HIT_CAPSULE_RADIUS = 0.36;

export class EnemyManager {
  public readonly group: THREE.Group;

  private readonly palette: MaterialPalette;
  private readonly particles: IParticleSystem;

  private readonly enemies: EnemyEntity[] = [];
  private readonly enemyById = new Map<number, EnemyEntity>();
  private nextId = 1;
  private telegraphStaggerTimer = 0;

  private savedLiveSnapshots: EnemySnapshot[] | null = null;

  // Shared procedural geometries (disposed in dispose())
  private readonly sharedGeos: THREE.BufferGeometry[] = [];
  private readonly laserMat: THREE.LineBasicMaterial;
  private readonly gunAccentMat: THREE.MeshStandardMaterial;
  private readonly hitboxMat: THREE.MeshBasicMaterial;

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

  // Reusable zero-GC scratch buffers
  private readonly rayTargets: THREE.Mesh[] = [];
  private readonly scratchRayHits: THREE.Intersection[] = [];
  private readonly scratchSeenIds = new Set<number>();
  private readonly scratchVecA: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchVecB: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchVecC: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchVecD: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchSteerOut = { x: 0, z: 0 };
  private readonly scratchEnemyPos: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchEnemyVel: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchSlope: Vec3Like = { x: 0, y: 1, z: 0 };
  private readonly scratchMoveRes: MoveResult = {
    grounded: false,
    hitCeiling: false,
    onRampSlope: null,
  };
  private readonly scratchWorldHit: HitResult = {
    hit: false,
    point: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    distance: 0,
  };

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
    this.hitboxMat = new THREE.MeshBasicMaterial({
      visible: false,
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
    this.telegraphStaggerTimer = 0;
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

    // Un-flinched hitbox group directly under root so visual hit-flinch never shifts hitboxes
    const hitboxGroup = new THREE.Group();
    root.add(hitboxGroup);

    const hitMeshes: THREE.Mesh[] = [];
    const registerHitMesh = (
      geo: THREE.BufferGeometry,
      hitZone: HitZone,
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1,
    ) => {
      const hm = new THREE.Mesh(geo, this.hitboxMat);
      hm.position.set(px, py, pz);
      if (rx !== 0 || ry !== 0 || rz !== 0) hm.rotation.set(rx, ry, rz);
      if (sx !== 1 || sy !== 1 || sz !== 1) hm.scale.set(sx, sy, sz);
      hm.userData = { enemyId: id, hitZone };
      hm.castShadow = false;
      hm.receiveShadow = false;
      hitboxGroup.add(hm);
      hitMeshes.push(hm);
    };

    // Lower body: pelvis + articulated stride legs (y: 0.0 -> 0.86)
    const pelvis = new THREE.Mesh(this.pelvisGeo, this.palette.enemyBody);
    pelvis.position.set(0, 0.82, 0);
    pelvis.castShadow = true;
    pelvis.receiveShadow = true;
    bodyGroup.add(pelvis);
    registerHitMesh(this.pelvisGeo, 'lower_body', 0, 0.82, 0);

    const leftLeg = new THREE.Group();
    leftLeg.position.set(-0.125, 0.76, 0);
    const leftLegMesh = new THREE.Mesh(this.legGeo, this.palette.enemyBody);
    leftLegMesh.position.set(0, -0.38, 0);
    leftLegMesh.castShadow = true;
    leftLegMesh.receiveShadow = true;
    leftLeg.add(leftLegMesh);
    bodyGroup.add(leftLeg);
    registerHitMesh(this.legGeo, 'lower_body', -0.125, 0.38, 0);

    const rightLeg = new THREE.Group();
    rightLeg.position.set(0.125, 0.76, 0);
    const rightLegMesh = new THREE.Mesh(this.legGeo, this.palette.enemyBody);
    rightLegMesh.position.set(0, -0.38, 0);
    rightLegMesh.castShadow = true;
    rightLegMesh.receiveShadow = true;
    rightLeg.add(rightLegMesh);
    bodyGroup.add(rightLeg);
    registerHitMesh(this.legGeo, 'lower_body', 0.125, 0.38, 0);

    // Upper torso: brutalist chest + broad shoulder slab + neck strut (y: 0.88 -> 1.44)
    const torso = new THREE.Mesh(this.torsoGeo, this.palette.enemyBody);
    torso.position.set(0, 1.13, 0);
    let tsx = 1;
    let tsy = 1;
    let tsz = 1;
    if (point.archetype === 'rusher') {
      tsx = 0.95;
      tsy = 1.0;
      tsz = 1.06;
    } else if (point.archetype === 'marksman') {
      tsx = 0.88;
      tsy = 1.04;
      tsz = 0.92;
    }
    torso.scale.set(tsx, tsy, tsz);
    torso.castShadow = true;
    torso.receiveShadow = true;
    bodyGroup.add(torso);
    registerHitMesh(this.torsoGeo, 'upper_torso', 0, 1.13, 0, 0, 0, 0, tsx, tsy, tsz);

    const shoulders = new THREE.Mesh(this.shoulderGeo, this.palette.enemyBody);
    shoulders.position.set(0, 1.32, 0);
    shoulders.castShadow = true;
    shoulders.receiveShadow = true;
    bodyGroup.add(shoulders);
    registerHitMesh(this.shoulderGeo, 'upper_torso', 0, 1.32, 0);

    const neck = new THREE.Mesh(this.neckGeo, this.gunAccentMat);
    neck.position.set(0, 1.42, 0);
    bodyGroup.add(neck);

    // High-contrast faceted SNAP Crimson head clearly separated above shoulders (center y=1.60)
    const headMesh = new THREE.Mesh(this.headGeo, this.palette.enemyHead);
    headMesh.position.set(0, 1.60, 0);
    headMesh.rotation.set(0.18, Math.PI * 0.25, 0.12);
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
    bodyGroup.add(headMesh);
    registerHitMesh(this.headGeo, 'head', 0, 1.60, 0, 0.18, Math.PI * 0.25, 0.12);

    // Weapon arm (+Z local forward)
    const weaponArm = new THREE.Group();
    weaponArm.position.set(0.27, 1.24, 0.04);
    const armMesh = new THREE.Mesh(this.armGeo, this.palette.enemyBody);
    armMesh.position.set(0, 0, 0.18);
    armMesh.castShadow = true;
    armMesh.receiveShadow = true;
    weaponArm.add(armMesh);
    registerHitMesh(this.armGeo, 'upper_torso', 0.27, 1.24, 0.22);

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
      vy: 0,
      yaw: point.yaw,
      hp: stats.hp,
      maxHp: stats.hp,
      alive: true,
      state: 'idle',
      stateTimer: 0,
      spawnGraceTimer: Math.max(0, point.spawnGraceSec ?? 0),
      shotsFiredAtTarget: 0,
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
      hitboxGroup,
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

  public raycastEnemies(
    origin: Vec3Like,
    dir: Vec3Like,
    maxDist: number,
    out?: HitResult,
  ): HitResult {
    this.group.updateMatrixWorld(true);
    this.tmpOrigin.set(origin.x, origin.y, origin.z);
    this.tmpDir.set(dir.x, dir.y, dir.z);
    const len = this.tmpDir.length();
    if (len < 1e-6) {
      if (out) {
        out.hit = false;
        out.point.x = origin.x;
        out.point.y = origin.y;
        out.point.z = origin.z;
        out.normal.x = 0;
        out.normal.y = 1;
        out.normal.z = 0;
        out.distance = maxDist;
        out.enemyId = undefined;
        out.hitZone = undefined;
        return out;
      }
      return {
        hit: false,
        point: { x: origin.x, y: origin.y, z: origin.z },
        normal: { x: 0, y: 1, z: 0 },
        distance: maxDist,
      };
    }
    this.tmpDir.divideScalar(len);

    // Filter only alive enemy hitbox meshes using reusable array
    this.rayTargets.length = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || !e.root.visible) continue;
      for (let j = 0; j < e.hitMeshes.length; j++) {
        this.rayTargets.push(e.hitMeshes[j]);
      }
    }

    if (this.rayTargets.length === 0) {
      const px = origin.x + this.tmpDir.x * maxDist;
      const py = origin.y + this.tmpDir.y * maxDist;
      const pz = origin.z + this.tmpDir.z * maxDist;
      if (out) {
        out.hit = false;
        out.point.x = px;
        out.point.y = py;
        out.point.z = pz;
        out.normal.x = 0;
        out.normal.y = 1;
        out.normal.z = 0;
        out.distance = maxDist;
        out.enemyId = undefined;
        out.hitZone = undefined;
        return out;
      }
      return {
        hit: false,
        point: { x: px, y: py, z: pz },
        normal: { x: 0, y: 1, z: 0 },
        distance: maxDist,
      };
    }

    this.raycaster.set(this.tmpOrigin, this.tmpDir);
    this.raycaster.near = 0;
    this.raycaster.far = maxDist;

    this.scratchRayHits.length = 0;
    this.raycaster.intersectObjects(this.rayTargets, false, this.scratchRayHits);
    if (this.scratchRayHits.length === 0) {
      const px = origin.x + this.tmpDir.x * maxDist;
      const py = origin.y + this.tmpDir.y * maxDist;
      const pz = origin.z + this.tmpDir.z * maxDist;
      if (out) {
        out.hit = false;
        out.point.x = px;
        out.point.y = py;
        out.point.z = pz;
        out.normal.x = 0;
        out.normal.y = 1;
        out.normal.z = 0;
        out.distance = maxDist;
        out.enemyId = undefined;
        out.hitZone = undefined;
        return out;
      }
      return {
        hit: false,
        point: { x: px, y: py, z: pz },
        normal: { x: 0, y: 1, z: 0 },
        distance: maxDist,
      };
    }

    const best = this.scratchRayHits[0];
    if (best.face) {
      this.tmpNormalMat.getNormalMatrix(best.object.matrixWorld);
      this.tmpNormal.copy(best.face.normal).applyMatrix3(this.tmpNormalMat).normalize();
    } else {
      this.tmpNormal.set(-this.tmpDir.x, -this.tmpDir.y, -this.tmpDir.z);
    }

    const data = best.object.userData as { enemyId?: number; hitZone?: HitZone };
    if (out) {
      out.hit = true;
      out.point.x = best.point.x;
      out.point.y = best.point.y;
      out.point.z = best.point.z;
      out.normal.x = this.tmpNormal.x;
      out.normal.y = this.tmpNormal.y;
      out.normal.z = this.tmpNormal.z;
      out.distance = best.distance;
      out.enemyId = data.enemyId;
      out.hitZone = data.hitZone;
      return out;
    }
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
    const diff = DIFFICULTY_CONFIGS[ctx.difficulty ?? 'standard'];
    // Gentle wave scaling: early waves give generous telegraphing; floor set by active difficulty
    const telegraphScale = Math.max(0.5, 1 - (wave - 1) * 0.045);
    const speedScale = Math.min(1.28, 1 + (wave - 1) * 0.035);
    const maxAttackers =
      ctx.maxConcurrentAttackers !== undefined
        ? Math.max(0, ctx.maxConcurrentAttackers)
        : wave <= 1
          ? diff.maxAttackersWave1
          : diff.maxAttackersLater;

    if (this.telegraphStaggerTimer > 0) {
      this.telegraphStaggerTimer = Math.max(0, this.telegraphStaggerTimer - safeDt);
    }

    let activeAttackers = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const en = this.enemies[i];
      if (en.alive && (en.state === 'telegraph' || en.state === 'fire')) {
        activeAttackers++;
      }
    }

    const rightX = Math.cos(ctx.playerYaw);
    const rightZ = -Math.sin(ctx.playerYaw);

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;

      if (e.spawnGraceTimer > 0) {
        e.spawnGraceTimer = Math.max(0, e.spawnGraceTimer - safeDt);
      }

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

      // ZEN mode: enemies never telegraph, show lasers, or shoot back
      if (!diff.enemiesShoot && (e.state === 'telegraph' || e.state === 'fire' || e.state === 'recover')) {
        if (e.state === 'telegraph' || e.state === 'fire') {
          activeAttackers = Math.max(0, activeAttackers - 1);
        }
        e.state = 'alert';
        e.stateTimer = 0;
        e.telegraphAlpha = 0;
        e.shotsFiredAtTarget = 0;
      }

      if (e.state === 'idle') {
        e.telegraphAlpha = Math.max(0, e.telegraphAlpha - safeDt * 6);
        e.shotsFiredAtTarget = 0;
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
          // Killhouse sentinel: tactical peek oscillation driven via velocity & collision
          e.peekPhase += safeDt * 1.15;
          const pxLen = Math.hypot(e.patrolOffset.x, e.patrolOffset.z);
          if (pxLen > 0.25) {
            const s = Math.sin(e.peekPhase) * 0.5 + 0.5;
            const tx = e.spawnPos.x + e.patrolOffset.x * s;
            const tz = e.spawnPos.z + e.patrolOffset.z * s;
            const dtx = tx - e.x;
            const dtz = tz - e.z;
            const dtl = Math.hypot(dtx, dtz);
            if (dtl > 0.01) {
              const peekSpeed = Math.min(1.8, dtl / Math.max(safeDt, 1e-4));
              moveVx = (dtx / dtl) * peekSpeed;
              moveVz = (dtz / dtl) * peekSpeed;
            }
          }
        }

        const baseReady = e.archetype === 'sentinel' ? 0.42 : e.archetype === 'rusher' ? 0.45 : 0.50;
        const readyTime = baseReady * diff.readyTimeMultiplier;
        if (
          diff.enemiesShoot &&
          hasLos &&
          e.spawnGraceTimer <= 0 &&
          e.stateTimer >= readyTime &&
          activeAttackers < maxAttackers &&
          this.telegraphStaggerTimer <= 0
        ) {
          e.state = 'telegraph';
          e.stateTimer = 0;
          e.losLostTimer = 0;
          e.telegraphDuration = Math.max(
            diff.telegraphFloorSec,
            stats.telegraphDuration * diff.telegraphMultiplier * telegraphScale,
          );
          activeAttackers++;
          this.telegraphStaggerTimer = diff.telegraphStaggerSec;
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
            e.shotsFiredAtTarget = 0;
            activeAttackers = Math.max(0, activeAttackers - 1);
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
        const muzzle = this.getMuzzleWorldPos(e, this.tmpMuzzle);
        const targetX = ctx.playerEye.x;
        const targetY = ctx.playerEye.y - 0.06;
        const targetZ = ctx.playerEye.z;
        const mdx = targetX - muzzle.x;
        const mdy = targetY - muzzle.y;
        const mdz = targetZ - muzzle.z;
        const mDist = Math.hypot(mdx, mdy, mdz);
        const mnx = mDist > 1e-4 ? mdx / mDist : 0;
        const mny = mDist > 1e-4 ? mdy / mDist : 0;
        const mnz = mDist > 1e-4 ? mdz / mDist : 1;

        // Verify unobstructed LOS from the actual muzzle height before firing
        const muzzleLos =
          hasLos &&
          this.checkLineOfSight(
            muzzle.x,
            muzzle.y,
            muzzle.z,
            mnx,
            mny,
            mnz,
            mDist,
            ctx.raycastWorld,
          );

        if (muzzleLos && diff.enemiesShoot) {
          // Difficulty-scaled angular inaccuracy: base spread + first-shot penalty + movement/evasion spread
          const firstShotPenalty =
            e.shotsFiredAtTarget === 0 ? 0.045 * diff.firstShotSpreadMultiplier : 0;
          const moveSpeed = Math.max(0, ctx.playerSpeed ?? 0);
          const strafeSpread = moveSpeed > 1.2 ? Math.min(1, moveSpeed / 7.0) * 0.045 : 0;
          let evasionSpread = 0;
          if (ctx.playerGrounded === false) evasionSpread += 0.075;
          if (ctx.playerSliding) evasionSpread += 0.065;
          else if (ctx.playerSprinting) evasionSpread += 0.035;
          const spreadRad = Math.min(
            0.16,
            (stats.baseSpreadRad + strafeSpread + evasionSpread) * diff.spreadMultiplier +
              firstShotPenalty,
          );
          const hitDamage = Math.max(1, Math.round(stats.damage * diff.damageMultiplier));
          e.shotsFiredAtTarget += 1;

          let sdx = mnx;
          let sdy = mny;
          let sdz = mnz;
          let endX = targetX;
          let endY = targetY;
          let endZ = targetZ;
          let dealtDamage = hitDamage;

          if (spreadRad > 0) {
            // Orthonormal basis around aim direction
            const upRefX = Math.abs(mny) > 0.9 ? 1 : 0;
            const upRefY = Math.abs(mny) > 0.9 ? 0 : 1;
            const upRefZ = 0;
            let rX = mny * upRefZ - mnz * upRefY;
            let rY = mnz * upRefX - mnx * upRefZ;
            let rZ = mnx * upRefY - mny * upRefX;
            const rLen = Math.hypot(rX, rY, rZ) || 1;
            rX /= rLen;
            rY /= rLen;
            rZ /= rLen;
            const uX = rY * mnz - rZ * mny;
            const uY = rZ * mnx - rX * mnz;
            const uZ = rX * mny - rY * mnx;

            const jitterR = Math.sqrt(Math.random()) * spreadRad;
            const theta = Math.random() * Math.PI * 2;
            const jx = Math.cos(theta) * jitterR;
            const jy = Math.sin(theta) * jitterR;
            sdx = mnx + rX * jx + uX * jy;
            sdy = mny + rY * jx + uY * jy;
            sdz = mnz + rZ * jx + uZ * jy;
            const sLen = Math.hypot(sdx, sdy, sdz) || 1;
            sdx /= sLen;
            sdy /= sLen;
            sdz /= sLen;

            const maxTrace = mDist + 6;
            this.scratchVecA.x = muzzle.x;
            this.scratchVecA.y = muzzle.y;
            this.scratchVecA.z = muzzle.z;
            this.scratchVecB.x = sdx;
            this.scratchVecB.y = sdy;
            this.scratchVecB.z = sdz;
            const wallHit = ctx.raycastWorld(
              this.scratchVecA,
              this.scratchVecB,
              maxTrace,
              this.scratchWorldHit,
            );
            const traceDist = wallHit.hit ? wallHit.distance : maxTrace;

            // Closest distance from jittered ray to player torso/eye segment
            const playerDistSq = rayToSegmentDistSq(
              muzzle.x,
              muzzle.y,
              muzzle.z,
              sdx,
              sdy,
              sdz,
              traceDist,
              ctx.playerPos.x,
              ctx.playerPos.y + 0.35,
              ctx.playerPos.z,
              ctx.playerEye.x,
              ctx.playerEye.y,
              ctx.playerEye.z,
            );

            if (playerDistSq <= PLAYER_HIT_CAPSULE_RADIUS * PLAYER_HIT_CAPSULE_RADIUS) {
              const hitT = Math.min(traceDist, Math.max(0.2, mDist));
              endX = muzzle.x + sdx * hitT;
              endY = muzzle.y + sdy * hitT;
              endZ = muzzle.z + sdz * hitT;
              dealtDamage = hitDamage;
            } else {
              endX = muzzle.x + sdx * traceDist;
              endY = muzzle.y + sdy * traceDist;
              endZ = muzzle.z + sdz * traceDist;
              dealtDamage = 0;
            }
          }

          this.scratchVecA.x = muzzle.x;
          this.scratchVecA.y = muzzle.y;
          this.scratchVecA.z = muzzle.z;
          this.scratchVecB.x = endX;
          this.scratchVecB.y = endY;
          this.scratchVecB.z = endZ;
          this.scratchVecC.x = e.x;
          this.scratchVecC.y = e.y + 1.1;
          this.scratchVecC.z = e.z;
          ctx.onFire?.(this.scratchVecA, this.scratchVecB, dealtDamage, this.scratchVecC, pan);
          e.state = 'recover';
          e.stateTimer = 0;
          e.telegraphAlpha = 0.85;
          activeAttackers = Math.max(0, activeAttackers - 1);
        } else {
          e.state = 'alert';
          e.stateTimer = 0;
          e.telegraphAlpha = 0;
          e.shotsFiredAtTarget = 0;
          activeAttackers = Math.max(0, activeAttackers - 1);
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

        if (e.stateTimer >= stats.recoverDuration * diff.recoverMultiplier) {
          e.state = 'alert';
          e.stateTimer = 0;
          e.peekDir = -e.peekDir;
        }
      }

      // Apply movement with wall avoidance, gravity, and shared ramp/AABB collision
      let svx = 0;
      let svz = 0;
      if (Math.abs(moveVx) > 0.01 || Math.abs(moveVz) > 0.01) {
        const steered = this.steerAroundWalls(e, moveVx, moveVz, ctx.raycastWorld);
        svx = steered.x;
        svz = steered.z;
      }

      e.vy -= ENEMY_GRAVITY * safeDt;
      this.scratchEnemyPos.x = e.x + svx * safeDt;
      this.scratchEnemyPos.y = e.y + e.vy * safeDt;
      this.scratchEnemyPos.z = e.z + svz * safeDt;
      this.scratchEnemyVel.x = svx;
      this.scratchEnemyVel.y = e.vy;
      this.scratchEnemyVel.z = svz;

      resolvePlayerMovement(
        this.scratchEnemyPos,
        this.scratchEnemyVel,
        ENEMY_RADIUS,
        ENEMY_HEIGHT,
        ctx.boxes,
        ctx.ramps,
        this.scratchMoveRes,
        this.scratchSlope,
        ctx.obbs,
      );

      // Headless unit-test fallback when no floor box is supplied
      if (ctx.boxes.length === 0 && this.scratchEnemyPos.y < 0) {
        this.scratchEnemyPos.y = 0;
        this.scratchEnemyVel.y = 0;
      }

      const moved = Math.hypot(this.scratchEnemyPos.x - e.x, this.scratchEnemyPos.z - e.z);
      e.x = this.scratchEnemyPos.x;
      e.y = this.scratchEnemyPos.y;
      e.z = this.scratchEnemyPos.z;
      e.vy = this.scratchEnemyVel.y;
      if (moved > 0) {
        e.legPhase += moved * 2.8;
      }

      // Compute exact laser distance clamped to world / player
      if (e.telegraphAlpha > 0.02) {
        const muzzle = this.getMuzzleWorldPos(e, this.tmpMuzzle);
        this.updateLaserEndpoint(e, muzzle, ctx.playerEye.x, ctx.playerEye.y - 0.08, ctx.playerEye.z, ctx.raycastWorld);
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

  private updateLaserEndpoint(
    e: EnemyEntity,
    muzzle: THREE.Vector3,
    targetX: number,
    targetY: number,
    targetZ: number,
    raycastWorld: WorldRaycastFn,
  ): void {
    const ldx = targetX - muzzle.x;
    const ldy = targetY - muzzle.y;
    const ldz = targetZ - muzzle.z;
    const lDist = Math.hypot(ldx, ldy, ldz);
    let clampedDist = Math.max(0.5, lDist);
    if (lDist > 0.5) {
      this.scratchVecA.x = muzzle.x;
      this.scratchVecA.y = muzzle.y;
      this.scratchVecA.z = muzzle.z;
      this.scratchVecB.x = ldx / lDist;
      this.scratchVecB.y = ldy / lDist;
      this.scratchVecB.z = ldz / lDist;
      const laserWorldHit = raycastWorld(
        this.scratchVecA,
        this.scratchVecB,
        lDist,
        this.scratchWorldHit,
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
    e.laserPositions[3] = relX * cosY - relZ * sinY;
    e.laserPositions[4] = relY;
    e.laserPositions[5] = relX * sinY + relZ * cosY;
    const attr = e.laserLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  private checkLineOfSight(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    dist: number,
    raycastWorld: WorldRaycastFn,
  ): boolean {
    if (dist < 0.35) return true;
    this.scratchVecA.x = ox;
    this.scratchVecA.y = oy;
    this.scratchVecA.z = oz;
    this.scratchVecB.x = dx;
    this.scratchVecB.y = dy;
    this.scratchVecB.z = dz;
    const hit = raycastWorld(this.scratchVecA, this.scratchVecB, dist, this.scratchWorldHit);
    return !hit.hit || hit.distance >= dist - 0.18;
  }

  private steerAroundWalls(
    e: EnemyEntity,
    vx: number,
    vz: number,
    raycastWorld: WorldRaycastFn,
  ): { x: number; z: number } {
    const speed = Math.hypot(vx, vz);
    if (speed < 0.05) {
      this.scratchSteerOut.x = 0;
      this.scratchSteerOut.z = 0;
      return this.scratchSteerOut;
    }
    const nx = vx / speed;
    const nz = vz / speed;
    const probeDist = 1.6;
    this.scratchVecC.x = e.x;
    this.scratchVecC.y = e.y + 0.9;
    this.scratchVecC.z = e.z;
    this.scratchVecD.x = nx;
    this.scratchVecD.y = 0;
    this.scratchVecD.z = nz;

    const front = raycastWorld(this.scratchVecC, this.scratchVecD, probeDist, this.scratchWorldHit);
    if (!front.hit) {
      this.scratchSteerOut.x = vx;
      this.scratchSteerOut.z = vz;
      return this.scratchSteerOut;
    }

    // Test left & right 55° feelers to glide cleanly around brutalist slabs/pillars
    const cosA = Math.cos(0.95);
    const sinA = Math.sin(0.95);
    const lx = nx * cosA - nz * sinA;
    const lz = nx * sinA + nz * cosA;
    const rx = nx * cosA + nz * sinA;
    const rz = -nx * sinA + nz * cosA;

    this.scratchVecD.x = lx;
    this.scratchVecD.z = lz;
    const hitL = raycastWorld(
      this.scratchVecC,
      this.scratchVecD,
      probeDist * 1.2,
      this.scratchWorldHit,
    );
    const distL = hitL.hit ? hitL.distance : probeDist * 1.2;

    this.scratchVecD.x = rx;
    this.scratchVecD.z = rz;
    const hitR = raycastWorld(
      this.scratchVecC,
      this.scratchVecD,
      probeDist * 1.2,
      this.scratchWorldHit,
    );
    const distR = hitR.hit ? hitR.distance : probeDist * 1.2;

    if (distL >= distR) {
      this.scratchSteerOut.x = lx * speed;
      this.scratchSteerOut.z = lz * speed;
    } else {
      this.scratchSteerOut.x = rx * speed;
      this.scratchSteerOut.z = rz * speed;
    }
    return this.scratchSteerOut;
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

  public getSnapshots(out?: EnemySnapshot[]): EnemySnapshot[] {
    const n = this.enemies.length;
    if (out) {
      for (let i = 0; i < n; i++) {
        const e = this.enemies[i];
        if (i < out.length) {
          const slot = out[i];
          slot.id = e.id;
          slot.x = e.x;
          slot.y = e.y;
          slot.z = e.z;
          slot.yaw = e.yaw;
          slot.alive = e.alive;
          slot.telegraphAlpha = e.telegraphAlpha;
          slot.legPhase = e.legPhase;
          slot.archetype = e.archetype;
        } else {
          out.push({
            id: e.id,
            x: e.x,
            y: e.y,
            z: e.z,
            yaw: e.yaw,
            alive: e.alive,
            telegraphAlpha: e.telegraphAlpha,
            legPhase: e.legPhase,
            archetype: e.archetype,
          });
        }
      }
      if (out.length > n) {
        out.length = n;
      }
      return out;
    }

    const fresh: EnemySnapshot[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const e = this.enemies[i];
      fresh[i] = {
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
    return fresh;
  }

  public applyReplaySnapshots(
    snapshots: EnemySnapshot[],
    raycastWorld?: WorldRaycastFn,
    playerEye?: Vec3Like,
  ): void {
    if (this.savedLiveSnapshots === null) {
      this.savedLiveSnapshots = this.getSnapshots();
    }

    this.scratchSeenIds.clear();
    for (let i = 0; i < snapshots.length; i++) {
      const snap = snapshots[i];
      this.scratchSeenIds.add(snap.id);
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

      let customLaserEnd = false;
      if (e.alive && e.telegraphAlpha > 0.02 && raycastWorld) {
        const muzzle = this.getMuzzleWorldPos(e, this.tmpMuzzle);
        if (playerEye) {
          this.updateLaserEndpoint(
            e,
            muzzle,
            playerEye.x,
            playerEye.y - 0.08,
            playerEye.z,
            raycastWorld,
          );
          customLaserEnd = true;
        } else {
          const fx = Math.sin(e.yaw);
          const fz = Math.cos(e.yaw);
          this.scratchVecA.x = muzzle.x;
          this.scratchVecA.y = muzzle.y;
          this.scratchVecA.z = muzzle.z;
          this.scratchVecB.x = fx;
          this.scratchVecB.y = 0;
          this.scratchVecB.z = fz;
          const hit = raycastWorld(this.scratchVecA, this.scratchVecB, 18, this.scratchWorldHit);
          e.laserLength = hit.hit ? Math.max(0.2, hit.distance) : 18;
        }
      } else {
        e.laserLength = 18;
      }

      this.syncVisuals(e, customLaserEnd);
    }

    // Hide any enemies absent from the replay frame
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!this.scratchSeenIds.has(e.id)) {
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
    this.hitboxMat.dispose();
  }
}

function rayToSegmentDistSq(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  let minDistSq = Infinity;
  // Sample 5 points along player vertical capsule segment (feet+0.35 -> eye)
  for (let i = 0; i <= 4; i++) {
    const f = i * 0.25;
    const px = ax + (bx - ax) * f;
    const py = ay + (by - ay) * f;
    const pz = az + (bz - az) * f;
    const tRaw = (px - ox) * dx + (py - oy) * dy + (pz - oz) * dz;
    const t = tRaw < 0 ? 0 : tRaw > maxDist ? maxDist : tRaw;
    const cx = ox + dx * t;
    const cy = oy + dy * t;
    const cz = oz + dz * t;
    const ex = px - cx;
    const ey = py - cy;
    const ez = pz - cz;
    const dSq = ex * ex + ey * ey + ez * ez;
    if (dSq < minDistSq) minDistSq = dSq;
  }
  return minDistSq;
}

function rotateTowardAngle(current: number, target: number, maxStep: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  if (Math.abs(diff) <= maxStep) return target;
  return current + Math.sign(diff) * maxStep;
}
