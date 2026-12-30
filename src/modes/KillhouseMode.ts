import * as THREE from 'three';
import { STEP_HEIGHT, circleIntersectsOBBXZ, getRampHeight } from '../engine/Physics';
import type {
  ColliderBox,
  ColliderOBB,
  ColliderRamp,
  EnemySpawnPoint,
  FinishZone,
  LevelGeometryData,
  MaterialPalette,
  StartLine,
  Vec3Like,
} from '../engine/types';

export interface KillhouseBeaconVisuals {
  beaconMesh: THREE.Mesh;
  beaconMaterial: THREE.MeshBasicMaterial;
  padMesh: THREE.Mesh;
  padMaterial: THREE.MeshBasicMaterial;
  haloMesh: THREE.Mesh;
  haloMaterial: THREE.MeshBasicMaterial;
  baseBeaconY: number;
}

type Heading = '-z' | '+x' | '-x';
type WallSide = 'N' | 'S' | 'E' | 'W';
type SkylightStyle = 'center_slit' | 'twin_slits' | 'side_clerestory' | 'coffered_atrium';
type CoverArchetype =
  | 'breach_slabs'
  | 'pillar_gallery'
  | 'split_baffle'
  | 'window_wall'
  | 'flank_alcoves'
  | 'elevated_dais'
  | 'chicane_baffle'
  | 'angled_funnel';

interface DoorSpec {
  wall: WallSide;
  center: number; // x for N/S walls, z for E/W walls
  width: number;
  height: number;
  worldX: number;
  worldZ: number;
  spanMin?: number;
  spanMax?: number;
  wallHeight?: number;
}

interface RoomSpec {
  index: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  headingIn: Heading;
  headingOut: Heading | null;
  entryDoor: DoorSpec | null;
  exitDoor: DoorSpec | null;
  skylight: SkylightStyle;
  archetype: CoverArchetype;
  hasSharedEntryWall: boolean;
}

const WALL_THICKNESS = 0.4;
const FLOOR_THICKNESS = 0.4;
const DOOR_HEIGHT = 3.2;
const CEILING_THICKNESS = 0.45;
const OCHRE_HEX = 0xbe5338;
const OCHRE_UNLOCKED_HEX = 0xe8643c;
const DEG = Math.PI / 180;

/** Deterministic seeded PRNG (mulberry32). */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rngRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function yawToward(from: Vec3Like, to: Vec3Like): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return Math.atan2(dx, dz);
}

function materialForTag(
  palette: MaterialPalette,
  tag: NonNullable<ColliderBox['tag']>,
): THREE.Material {
  switch (tag) {
    case 'slate':
    case 'metal':
      return palette.slate;
    case 'cover':
    case 'concrete':
    default:
      return palette.concrete;
  }
}

/** Builds a solid closed brutalist ramp wedge mesh matching `ColliderRamp` elevation exactly. */
export function createBrutalistRampMesh(ramp: ColliderRamp, material: THREE.Material): THREE.Mesh {
  const { minX, maxX, minZ, maxZ, lowY, highY, direction } = ramp;

  const yAt = (x: number, z: number): number => {
    switch (direction) {
      case '+x':
        return x >= maxX - 1e-4 ? highY : lowY;
      case '-x':
        return x <= minX + 1e-4 ? highY : lowY;
      case '+z':
        return z >= maxZ - 1e-4 ? highY : lowY;
      case '-z':
        return z <= minZ + 1e-4 ? highY : lowY;
    }
  };

  const p00t = [minX, yAt(minX, minZ), minZ];
  const p10t = [maxX, yAt(maxX, minZ), minZ];
  const p11t = [maxX, yAt(maxX, maxZ), maxZ];
  const p01t = [minX, yAt(minX, maxZ), maxZ];

  const baseY = lowY - 0.02;
  const p00b = [minX, baseY, minZ];
  const p10b = [maxX, baseY, minZ];
  const p11b = [maxX, baseY, maxZ];
  const p01b = [minX, baseY, maxZ];

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (a: number[], b: number[], c: number[]) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(
      (a[0] + a[2]) * 0.2,
      (a[1] + a[2]) * 0.2,
      (b[0] + b[2]) * 0.2,
      (b[1] + b[2]) * 0.2,
      (c[0] + c[2]) * 0.2,
      (c[1] + c[2]) * 0.2,
    );
  };

  pushTri(p00t, p01t, p11t);
  pushTri(p00t, p11t, p10t);
  pushTri(p00b, p10b, p11b);
  pushTri(p00b, p11b, p01b);
  pushTri(p00b, p00t, p10t);
  pushTri(p00b, p10t, p10b);
  pushTri(p11b, p11t, p01t);
  pushTri(p11b, p01t, p01b);
  pushTri(p01b, p01t, p00t);
  pushTri(p01b, p00t, p00b);
  pushTri(p10b, p10t, p11t);
  pushTri(p10b, p11t, p11b);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.computeVertexNormals();

  const mesh = new THREE.Mesh(geom, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

interface LevelBuilder {
  group: THREE.Group;
  boxes: ColliderBox[];
  obbs: ColliderOBB[];
  ramps: ColliderRamp[];
  addBox: (
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    tag?: NonNullable<ColliderBox['tag']>,
    material?: THREE.Material,
    castShadow?: boolean,
  ) => THREE.Mesh;
  addVisualBox: (
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    material: THREE.Material,
    castShadow?: boolean,
  ) => THREE.Mesh;
  addOBB: (
    x: number,
    minY: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    yaw: number,
    tag?: NonNullable<ColliderOBB['tag']>,
    material?: THREE.Material,
    castShadow?: boolean,
  ) => THREE.Mesh;
  addVisualOBB: (
    x: number,
    minY: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    yaw: number,
    material: THREE.Material,
    castShadow?: boolean,
  ) => THREE.Mesh;
  addRamp: (ramp: ColliderRamp, material?: THREE.Material) => THREE.Mesh;
  addZWallWithDoor: (
    xMin: number,
    xMax: number,
    zCenter: number,
    doorCenterX: number,
    doorWidth: number,
    doorHeight: number,
    height: number,
  ) => void;
  addXWallWithDoor: (
    zMin: number,
    zMax: number,
    xCenter: number,
    doorCenterZ: number,
    doorWidth: number,
    doorHeight: number,
    height: number,
  ) => void;
}

function createLevelBuilder(palette: MaterialPalette): LevelBuilder {
  const group = new THREE.Group();
  group.name = 'killhouse_level';
  const boxes: ColliderBox[] = [];
  const obbs: ColliderOBB[] = [];
  const ramps: ColliderRamp[] = [];

  const addVisualBox = (
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    material: THREE.Material,
    castShadow = true,
  ): THREE.Mesh => {
    const sx = maxX - minX;
    const sy = maxY - minY;
    const sz = maxZ - minZ;
    const geom = new THREE.BoxGeometry(sx, sy, sz);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(minX + sx * 0.5, minY + sy * 0.5, minZ + sz * 0.5);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const addBox = (
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    tag: NonNullable<ColliderBox['tag']> = 'concrete',
    material?: THREE.Material,
    castShadow = true,
  ): THREE.Mesh => {
    const x0 = Math.min(minX, maxX);
    const x1 = Math.max(minX, maxX);
    const y0 = Math.min(minY, maxY);
    const y1 = Math.max(minY, maxY);
    const z0 = Math.min(minZ, maxZ);
    const z1 = Math.max(minZ, maxZ);
    boxes.push({ minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1, tag });
    return addVisualBox(x0, y0, z0, x1, y1, z1, material ?? materialForTag(palette, tag), castShadow);
  };

  const addVisualOBB = (
    x: number,
    minY: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    yaw: number,
    material: THREE.Material,
    castShadow = true,
  ): THREE.Mesh => {
    const geom = new THREE.BoxGeometry(width, height, depth);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(x, minY + height * 0.5, z);
    mesh.rotation.y = yaw;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const addOBB = (
    x: number,
    minY: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    yaw: number,
    tag: NonNullable<ColliderOBB['tag']> = 'concrete',
    material?: THREE.Material,
    castShadow = true,
  ): THREE.Mesh => {
    obbs.push({
      x,
      z,
      minY,
      maxY: minY + height,
      halfW: width * 0.5,
      halfD: depth * 0.5,
      yaw,
      tag,
    });
    return addVisualOBB(
      x,
      minY,
      z,
      width,
      height,
      depth,
      yaw,
      material ?? materialForTag(palette, tag),
      castShadow,
    );
  };

  const addRamp = (ramp: ColliderRamp, material?: THREE.Material): THREE.Mesh => {
    ramps.push(ramp);
    const mesh = createBrutalistRampMesh(ramp, material ?? palette.concrete);
    group.add(mesh);
    return mesh;
  };

  const addZWallWithDoor = (
    xMin: number,
    xMax: number,
    zCenter: number,
    doorCenterX: number,
    doorWidth: number,
    doorHeight: number,
    height: number,
  ): void => {
    const z0 = zCenter - WALL_THICKNESS * 0.5;
    const z1 = zCenter + WALL_THICKNESS * 0.5;
    const d0 = doorCenterX - doorWidth * 0.5;
    const d1 = doorCenterX + doorWidth * 0.5;
    if (d0 > xMin + 0.05) {
      addBox(xMin, 0, z0, d0, height, z1, 'concrete');
    }
    if (xMax > d1 + 0.05) {
      addBox(d1, 0, z0, xMax, height, z1, 'concrete');
    }
    if (height > doorHeight + 0.05) {
      addBox(d0, doorHeight, z0, d1, height, z1, 'concrete');
    }
    const trimThick = 0.08;
    const trimDepth = WALL_THICKNESS + 0.06;
    const tz0 = zCenter - trimDepth * 0.5;
    const tz1 = zCenter + trimDepth * 0.5;
    addVisualBox(d0, 0, tz0, d0 + trimThick, doorHeight, tz1, palette.slate, false);
    addVisualBox(d1 - trimThick, 0, tz0, d1, doorHeight, tz1, palette.slate, false);
    addVisualBox(d0, doorHeight - trimThick, tz0, d1, doorHeight, tz1, palette.slate, false);
  };

  const addXWallWithDoor = (
    zMin: number,
    zMax: number,
    xCenter: number,
    doorCenterZ: number,
    doorWidth: number,
    doorHeight: number,
    height: number,
  ): void => {
    const x0 = xCenter - WALL_THICKNESS * 0.5;
    const x1 = xCenter + WALL_THICKNESS * 0.5;
    const d0 = doorCenterZ - doorWidth * 0.5;
    const d1 = doorCenterZ + doorWidth * 0.5;
    if (d0 > zMin + 0.05) {
      addBox(x0, 0, zMin, x1, height, d0, 'concrete');
    }
    if (zMax > d1 + 0.05) {
      addBox(x0, 0, d1, x1, height, zMax, 'concrete');
    }
    if (height > doorHeight + 0.05) {
      addBox(x0, doorHeight, d0, x1, height, d1, 'concrete');
    }
    const trimThick = 0.08;
    const trimDepth = WALL_THICKNESS + 0.06;
    const tx0 = xCenter - trimDepth * 0.5;
    const tx1 = xCenter + trimDepth * 0.5;
    addVisualBox(tx0, 0, d0, tx1, doorHeight, d0 + trimThick, palette.slate, false);
    addVisualBox(tx0, 0, d1 - trimThick, tx1, doorHeight, d1, palette.slate, false);
    addVisualBox(tx0, doorHeight - trimThick, d0, tx1, doorHeight, d1, palette.slate, false);
  };

  return {
    group,
    boxes,
    obbs,
    ramps,
    addBox,
    addVisualBox,
    addOBB,
    addVisualOBB,
    addRamp,
    addZWallWithDoor,
    addXWallWithDoor,
  };
}

function addPillarWithCap(
  b: LevelBuilder,
  palette: MaterialPalette,
  cx: number,
  cz: number,
  sizeX: number,
  sizeZ: number,
  height = 2.85,
  baseY = 0,
): void {
  const hx = sizeX * 0.5;
  const hz = sizeZ * 0.5;
  b.addBox(cx - hx, baseY, cz - hz, cx + hx, baseY + height, cz + hz, 'cover');
  b.addVisualBox(
    cx - hx - 0.03,
    baseY + height,
    cz - hz - 0.03,
    cx + hx + 0.03,
    baseY + height + 0.09,
    cz + hz + 0.03,
    palette.slate,
  );
  b.addVisualBox(
    cx - hx - 0.02,
    baseY,
    cz - hz - 0.02,
    cx + hx + 0.02,
    baseY + 0.12,
    cz + hz + 0.02,
    palette.slate,
    false,
  );
}

function addPeekSlab(
  b: LevelBuilder,
  palette: MaterialPalette,
  cx: number,
  cz: number,
  sizeX: number,
  sizeZ: number,
  height = 1.15,
  baseY = 0,
): void {
  const hx = sizeX * 0.5;
  const hz = sizeZ * 0.5;
  b.addBox(cx - hx, baseY, cz - hz, cx + hx, baseY + height, cz + hz, 'cover');
  b.addVisualBox(
    cx - hx - 0.02,
    baseY + height - 0.04,
    cz - hz - 0.02,
    cx + hx + 0.02,
    baseY + height + 0.04,
    cz + hz + 0.02,
    palette.slate,
  );
}

function addAngledWallWithCap(
  b: LevelBuilder,
  palette: MaterialPalette,
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
  height = 2.85,
  baseY = 0,
): void {
  b.addOBB(x, baseY, z, width, height, depth, yaw, 'concrete');
  b.addVisualOBB(x, baseY + height, z, width + 0.06, 0.09, depth + 0.06, yaw, palette.slate);
  b.addVisualOBB(x, baseY, z, width + 0.04, 0.12, depth + 0.04, yaw, palette.slate, false);
}

function addAngledPeekSlab(
  b: LevelBuilder,
  palette: MaterialPalette,
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
  height = 1.15,
  baseY = 0,
): void {
  b.addOBB(x, baseY, z, width, height, depth, yaw, 'cover');
  b.addVisualOBB(x, baseY + height - 0.04, z, width + 0.04, 0.08, depth + 0.04, yaw, palette.slate);
}

function obbWorldExtents(halfW: number, halfD: number, yaw: number): { ex: number; ez: number } {
  const ac = Math.abs(Math.cos(yaw));
  const as = Math.abs(Math.sin(yaw));
  return {
    ex: halfW * ac + halfD * as,
    ez: halfW * as + halfD * ac,
  };
}

function isOBBClearOfDoors(
  x: number,
  z: number,
  halfW: number,
  halfD: number,
  yaw: number,
  room: RoomSpec,
  doorClearR = 1.95,
): boolean {
  const { ex, ez } = obbWorldExtents(halfW, halfD, yaw);
  const doors = [room.entryDoor, room.exitDoor];
  for (const d of doors) {
    if (!d) continue;
    // Check OBB vs door clearance circle approximation (tighter than world AABB for angled walls)
    const testObb: ColliderOBB = { x, z, minY: 0, maxY: 2, halfW, halfD, yaw };
    if (circleIntersectsOBBXZ(d.worldX, d.worldZ, doorClearR, testObb)) {
      return false;
    }
    // Keep wall-seated checks safe against very wide doors
    if (
      Math.abs(d.worldX - x) < ex + d.width * 0.25 &&
      Math.abs(d.worldZ - z) < ez + d.width * 0.25 &&
      Math.hypot(d.worldX - x, d.worldZ - z) < doorClearR
    ) {
      return false;
    }
  }
  return true;
}

function isOBBInsideRoomClear(
  x: number,
  z: number,
  halfW: number,
  halfD: number,
  yaw: number,
  room: RoomSpec,
  pad = 0.55,
  doorClearR = 2.0,
): boolean {
  const { ex, ez } = obbWorldExtents(halfW, halfD, yaw);
  if (
    x - ex < room.minX + pad ||
    x + ex > room.maxX - pad ||
    z - ez < room.minZ + pad ||
    z + ez > room.maxZ - pad
  ) {
    return false;
  }
  return isOBBClearOfDoors(x, z, halfW, halfD, yaw, room, doorClearR);
}

function isOBBClearOfRoomCover(
  x: number,
  z: number,
  halfW: number,
  halfD: number,
  yaw: number,
  room: RoomSpec,
  b: LevelBuilder,
  minGap = 1.35,
): boolean {
  const { ex, ez } = obbWorldExtents(halfW, halfD, yaw);

  for (let i = 0; i < b.boxes.length; i++) {
    const box = b.boxes[i];
    if (box.maxY <= 0.25 || box.minY >= 2.5) continue;
    // Skip room exterior/shared perimeter walls
    if (
      box.maxX <= room.minX + 0.05 ||
      box.minX >= room.maxX - 0.05 ||
      box.maxZ <= room.minZ + 0.05 ||
      box.minZ >= room.maxZ - 0.05
    ) {
      continue;
    }
    if (
      x + ex + minGap > box.minX &&
      x - ex - minGap < box.maxX &&
      z + ez + minGap > box.minZ &&
      z - ez - minGap < box.maxZ
    ) {
      return false;
    }
  }

  for (let i = 0; i < b.obbs.length; i++) {
    const obb = b.obbs[i];
    if (obb.maxY <= 0.25 || obb.minY >= 2.5) continue;
    const { ex: ox, ez: oz } = obbWorldExtents(obb.halfW, obb.halfD, obb.yaw);
    if (Math.abs(x - obb.x) < ex + ox + minGap && Math.abs(z - obb.z) < ez + oz + minGap) {
      return false;
    }
  }

  return true;
}

function isPointClearOfSolids(
  x: number,
  z: number,
  boxes: readonly ColliderBox[],
  margin: number,
  baseY = 0,
  obbs: readonly ColliderOBB[] = [],
): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    if (box.maxY <= baseY + 0.25 || box.minY >= baseY + 2.2) continue;
    if (
      x + margin > box.minX &&
      x - margin < box.maxX &&
      z + margin > box.minZ &&
      z - margin < box.maxZ
    ) {
      return false;
    }
  }
  for (let i = 0; i < obbs.length; i++) {
    const obb = obbs[i];
    if (obb.maxY <= baseY + 0.25 || obb.minY >= baseY + 2.2) continue;
    if (circleIntersectsOBBXZ(x, z, margin, obb)) {
      return false;
    }
  }
  return true;
}

function isRectInsideRoomClear(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  room: RoomSpec,
  pad = 0.65,
): boolean {
  if (
    minX < room.minX + pad ||
    maxX > room.maxX - pad ||
    minZ < room.minZ + pad ||
    maxZ > room.maxZ - pad
  ) {
    return false;
  }
  // Keep doorway entry/exit buffers unobstructed
  const doors = [room.entryDoor, room.exitDoor];
  for (const d of doors) {
    if (!d) continue;
    const clearR = 2.0;
    const dx0 = d.worldX - clearR;
    const dx1 = d.worldX + clearR;
    const dz0 = d.worldZ - clearR;
    const dz1 = d.worldZ + clearR;
    if (maxX > dx0 && minX < dx1 && maxZ > dz0 && minZ < dz1) {
      return false;
    }
  }
  return true;
}

function overlapsRamp(
  x: number,
  z: number,
  margin: number,
  ramps: readonly ColliderRamp[],
): boolean {
  for (let i = 0; i < ramps.length; i++) {
    const r = ramps[i];
    if (
      x + margin > r.minX &&
      x - margin < r.maxX &&
      z + margin > r.minZ &&
      z - margin < r.maxZ
    ) {
      return true;
    }
  }
  return false;
}

function roomsOverlap(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  others: readonly RoomSpec[],
  pad = 0.9,
): boolean {
  for (let i = 0; i < others.length; i++) {
    const o = others[i];
    if (
      maxX + pad > o.minX &&
      minX - pad < o.maxX &&
      maxZ + pad > o.minZ &&
      minZ - pad < o.maxZ
    ) {
      return true;
    }
  }
  return false;
}

export function nudgeToClearSpot(
  preferred: Vec3Like,
  boxes: readonly ColliderBox[],
  margin = 0.52,
  obbs: readonly ColliderOBB[] = [],
): Vec3Like {
  if (isPointClearOfSolids(preferred.x, preferred.z, boxes, margin, preferred.y, obbs)) {
    return preferred;
  }

  // Stage 1: Initial 24 probes
  const radii = [0.45, 0.85, 1.3];
  for (const r of radii) {
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const nx = preferred.x + Math.cos(ang) * r;
      const nz = preferred.z + Math.sin(ang) * r;
      if (isPointClearOfSolids(nx, nz, boxes, margin, preferred.y, obbs)) {
        return { x: nx, y: preferred.y, z: nz };
      }
    }
  }

  // Stage 2: Wider probe rings at original margin
  const wideRadii = [1.8, 2.4, 3.2];
  for (const r of wideRadii) {
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const nx = preferred.x + Math.cos(ang) * r;
      const nz = preferred.z + Math.sin(ang) * r;
      if (isPointClearOfSolids(nx, nz, boxes, margin, preferred.y, obbs)) {
        return { x: nx, y: preferred.y, z: nz };
      }
    }
  }

  // Stage 3: Retry with reduced clearance margin
  const tightMargin = Math.min(margin, 0.36);
  const tightRadii = [0.45, 0.85, 1.3, 1.8, 2.4];
  for (const r of tightRadii) {
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2;
      const nx = preferred.x + Math.cos(ang) * r;
      const nz = preferred.z + Math.sin(ang) * r;
      if (isPointClearOfSolids(nx, nz, boxes, tightMargin, preferred.y, obbs)) {
        return { x: nx, y: preferred.y, z: nz };
      }
    }
  }

  // Stage 4: Final iterative minimum-penetration XZ push-out (AABBs + OBBs) so spawn never stays embedded
  let px = preferred.x;
  let pz = preferred.z;
  for (let pass = 0; pass < 8; pass++) {
    let pushed = false;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.maxY <= preferred.y + 0.25 || box.minY >= preferred.y + 2.2) continue;
      if (
        px + tightMargin > box.minX &&
        px - tightMargin < box.maxX &&
        pz + tightMargin > box.minZ &&
        pz - tightMargin < box.maxZ
      ) {
        const penMinX = px - box.minX + tightMargin;
        const penMaxX = box.maxX - px + tightMargin;
        const penMinZ = pz - box.minZ + tightMargin;
        const penMaxZ = box.maxZ - pz + tightMargin;
        const minPen = Math.min(penMinX, penMaxX, penMinZ, penMaxZ);
        if (minPen === penMinX) px -= penMinX;
        else if (minPen === penMaxX) px += penMaxX;
        else if (minPen === penMinZ) pz -= penMinZ;
        else pz += penMaxZ;
        pushed = true;
      }
    }
    for (let i = 0; i < obbs.length; i++) {
      const obb = obbs[i];
      if (obb.maxY <= preferred.y + 0.25 || obb.minY >= preferred.y + 2.2) continue;
      const cosY = Math.cos(obb.yaw);
      const sinY = Math.sin(obb.yaw);
      const rx = px - obb.x;
      const rz = pz - obb.z;
      const lx = rx * cosY - rz * sinY;
      const lz = rx * sinY + rz * cosY;
      if (
        Math.abs(lx) < obb.halfW + tightMargin &&
        Math.abs(lz) < obb.halfD + tightMargin
      ) {
        const penMinX = lx + obb.halfW + tightMargin;
        const penMaxX = obb.halfW - lx + tightMargin;
        const penMinZ = lz + obb.halfD + tightMargin;
        const penMaxZ = obb.halfD - lz + tightMargin;
        const minPen = Math.min(penMinX, penMaxX, penMinZ, penMaxZ);
        let dlx = 0;
        let dlz = 0;
        if (minPen === penMinX) dlx = -penMinX;
        else if (minPen === penMaxX) dlx = penMaxX;
        else if (minPen === penMinZ) dlz = -penMinZ;
        else dlz = penMaxZ;
        px += dlx * cosY + dlz * sinY;
        pz += -dlx * sinY + dlz * cosY;
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return { x: px, y: preferred.y, z: pz };
}

function headingToExitWall(heading: Heading): WallSide {
  if (heading === '-z') return 'N';
  if (heading === '+x') return 'E';
  return 'W';
}

function oppositeWall(wall: WallSide): WallSide {
  if (wall === 'N') return 'S';
  if (wall === 'S') return 'N';
  if (wall === 'E') return 'W';
  return 'E';
}

function buildCandidateRoom(
  index: number,
  prev: RoomSpec,
  heading: Heading,
  width: number,
  depth: number,
  height: number,
  skylight: SkylightStyle,
  archetype: CoverArchetype,
  rng: () => number,
  shiftOverride?: number,
): RoomSpec {
  const prevCx = (prev.minX + prev.maxX) * 0.5;
  const prevCz = (prev.minZ + prev.maxZ) * 0.5;

  let minX = 0;
  let maxX = 0;
  let minZ = 0;
  let maxZ = 0;
  const minOverlap = 5.0;

  if (heading === '-z') {
    const maxShift = Math.max(0, (prev.maxX - prev.minX + width) * 0.5 - minOverlap);
    const shift =
      shiftOverride !== undefined
        ? Math.max(-maxShift * 0.9, Math.min(maxShift * 0.9, shiftOverride * maxShift))
        : rngRange(rng, -maxShift * 0.85, maxShift * 0.85);
    const cx = prevCx + shift;
    minX = cx - width * 0.5;
    maxX = cx + width * 0.5;
    maxZ = prev.minZ - WALL_THICKNESS;
    minZ = maxZ - depth;
  } else if (heading === '+x') {
    const maxShift = Math.max(0, (prev.maxZ - prev.minZ + depth) * 0.5 - minOverlap);
    const shift =
      shiftOverride !== undefined
        ? Math.max(-maxShift * 0.9, Math.min(maxShift * 0.9, shiftOverride * maxShift))
        : rngRange(rng, -maxShift * 0.85, maxShift * 0.85);
    const cz = prevCz + shift;
    minZ = cz - depth * 0.5;
    maxZ = cz + depth * 0.5;
    minX = prev.maxX + WALL_THICKNESS;
    maxX = minX + width;
  } else {
    // '-x'
    const maxShift = Math.max(0, (prev.maxZ - prev.minZ + depth) * 0.5 - minOverlap);
    const shift =
      shiftOverride !== undefined
        ? Math.max(-maxShift * 0.9, Math.min(maxShift * 0.9, shiftOverride * maxShift))
        : rngRange(rng, -maxShift * 0.85, maxShift * 0.85);
    const cz = prevCz + shift;
    minZ = cz - depth * 0.5;
    maxZ = cz + depth * 0.5;
    maxX = prev.minX - WALL_THICKNESS;
    minX = maxX - width;
  }

  const exitWall = headingToExitWall(heading);
  const entryWall = oppositeWall(exitWall);
  const doorWidth = rngRange(rng, 2.8, 3.2);

  let doorCenter = 0;
  let worldX = 0;
  let worldZ = 0;
  if (heading === '-z') {
    const oMin = Math.max(prev.minX, minX) + doorWidth * 0.5 + 0.8;
    const oMax = Math.min(prev.maxX, maxX) - doorWidth * 0.5 - 0.8;
    const bias = rng();
    doorCenter =
      oMax > oMin
        ? bias < 0.33
          ? rngRange(rng, oMin, oMin + (oMax - oMin) * 0.35)
          : bias < 0.66
            ? rngRange(rng, oMin + (oMax - oMin) * 0.65, oMax)
            : (oMin + oMax) * 0.5
        : (Math.max(prev.minX, minX) + Math.min(prev.maxX, maxX)) * 0.5;
    worldX = doorCenter;
    worldZ = prev.minZ - WALL_THICKNESS * 0.5;
  } else {
    const oMin = Math.max(prev.minZ, minZ) + doorWidth * 0.5 + 0.8;
    const oMax = Math.min(prev.maxZ, maxZ) - doorWidth * 0.5 - 0.8;
    const bias = rng();
    doorCenter =
      oMax > oMin
        ? bias < 0.33
          ? rngRange(rng, oMin, oMin + (oMax - oMin) * 0.35)
          : bias < 0.66
            ? rngRange(rng, oMin + (oMax - oMin) * 0.65, oMax)
            : (oMin + oMax) * 0.5
        : (Math.max(prev.minZ, minZ) + Math.min(prev.maxZ, maxZ)) * 0.5;
    worldX = heading === '+x' ? prev.maxX + WALL_THICKNESS * 0.5 : prev.minX - WALL_THICKNESS * 0.5;
    worldZ = doorCenter;
  }

  const entryDoor: DoorSpec = {
    wall: entryWall,
    center: doorCenter,
    width: doorWidth,
    height: DOOR_HEIGHT,
    worldX,
    worldZ,
  };

  return {
    index,
    minX,
    maxX,
    minZ,
    maxZ,
    height,
    headingIn: heading,
    headingOut: null,
    entryDoor,
    exitDoor: null,
    skylight,
    archetype,
    hasSharedEntryWall: true,
  };
}

function addRoomCeiling(b: LevelBuilder, palette: MaterialPalette, room: RoomSpec): void {
  const { minX, maxX, minZ, maxZ, height, skylight } = room;
  const cz = (minZ + maxZ) * 0.5;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const pad = WALL_THICKNESS;

  if (skylight === 'center_slit') {
    const band = Math.max(1.2, w * 0.28);
    b.addBox(minX - pad, height, minZ - pad, minX + band, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addBox(maxX - band, height, minZ - pad, maxX + pad, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addVisualBox(minX + band, height - 0.12, cz - 0.16, maxX - band, height + 0.14, cz + 0.16, palette.slate);
  } else if (skylight === 'twin_slits') {
    const side = Math.max(1.0, w * 0.2);
    b.addBox(minX - pad, height, minZ - pad, minX + side, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addBox(maxX - side, height, minZ - pad, maxX + pad, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addBox(minX + side, height, cz - 0.7, maxX - side, height + CEILING_THICKNESS, cz + 0.7, 'concrete');
    b.addVisualBox(minX + side, height - 0.12, minZ + d * 0.25, maxX - side, height + 0.12, minZ + d * 0.25 + 0.26, palette.slate);
    b.addVisualBox(minX + side, height - 0.12, maxZ - d * 0.25 - 0.26, maxX - side, height + 0.12, maxZ - d * 0.25, palette.slate);
  } else if (skylight === 'side_clerestory') {
    const wide = w * 0.62;
    const slim = w * 0.16;
    b.addBox(minX - pad, height, minZ - pad, minX + wide, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addBox(maxX - slim, height, minZ - pad, maxX + pad, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addVisualBox(minX, height - 0.12, cz - 0.15, maxX, height + 0.12, cz + 0.15, palette.slate);
  } else {
    const sideX = Math.max(1.2, w * 0.24);
    b.addBox(minX - pad, height, minZ - pad, minX + sideX, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    b.addBox(maxX - sideX, height, minZ - pad, maxX + pad, height + CEILING_THICKNESS, maxZ + pad, 'concrete');
    for (let k = 1; k <= 3; k++) {
      const bz = minZ + (d * k) / 4;
      b.addVisualBox(minX + sideX, height - 0.14, bz - 0.16, maxX - sideX, height + 0.16, bz + 0.16, palette.concrete);
    }
  }
}

function addRoomWalls(b: LevelBuilder, palette: MaterialPalette, room: RoomSpec): void {
  const { minX, maxX, minZ, maxZ, height, entryDoor, exitDoor } = room;
  const h = height;
  const t = WALL_THICKNESS;

  const drawWall = (wall: WallSide) => {
    // Only the outgoing room builds the shared dividing wall (prevents double colliders)
    if (entryDoor && entryDoor.wall === wall && room.hasSharedEntryWall) {
      return;
    }

    const door = exitDoor && exitDoor.wall === wall ? exitDoor : entryDoor && entryDoor.wall === wall ? entryDoor : null;

    if (wall === 'N') {
      const zCenter = minZ - t * 0.5;
      if (door) {
        const spanMin = door.spanMin ?? minX - t;
        const spanMax = door.spanMax ?? maxX + t;
        const wallH = door.wallHeight ?? h;
        b.addZWallWithDoor(spanMin, spanMax, zCenter, door.center, door.width, door.height, wallH);
      } else {
        b.addBox(minX - t, 0, minZ - t, maxX + t, h, minZ, 'concrete');
      }
    } else if (wall === 'S') {
      const zCenter = maxZ + t * 0.5;
      if (door) {
        const spanMin = door.spanMin ?? minX - t;
        const spanMax = door.spanMax ?? maxX + t;
        const wallH = door.wallHeight ?? h;
        b.addZWallWithDoor(spanMin, spanMax, zCenter, door.center, door.width, door.height, wallH);
      } else {
        b.addBox(minX - t, 0, maxZ, maxX + t, h, maxZ + t, 'concrete');
      }
    } else if (wall === 'W') {
      const xCenter = minX - t * 0.5;
      if (door) {
        const spanMin = door.spanMin ?? minZ - t;
        const spanMax = door.spanMax ?? maxZ + t;
        const wallH = door.wallHeight ?? h;
        b.addXWallWithDoor(spanMin, spanMax, xCenter, door.center, door.width, door.height, wallH);
      } else {
        b.addBox(minX - t, 0, minZ - t, minX, h, maxZ + t, 'concrete');
      }
    } else {
      const xCenter = maxX + t * 0.5;
      if (door) {
        const spanMin = door.spanMin ?? minZ - t;
        const spanMax = door.spanMax ?? maxZ + t;
        const wallH = door.wallHeight ?? h;
        b.addXWallWithDoor(spanMin, spanMax, xCenter, door.center, door.width, door.height, wallH);
      } else {
        b.addBox(maxX, 0, minZ - t, maxX + t, h, maxZ + t, 'concrete');
      }
    }
  };

  drawWall('N');
  drawWall('S');
  drawWall('E');
  drawWall('W');

  // Subtle ochre floor runner guiding sightline from room center to exit doorway
  if (exitDoor) {
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    if (exitDoor.wall === 'N') {
      b.addVisualBox(exitDoor.center - 0.14, 0.004, minZ - 0.1, exitDoor.center + 0.14, 0.015, Math.min(maxZ - 1.2, cz + 1.2), palette.ochre, false);
    } else if (exitDoor.wall === 'E') {
      b.addVisualBox(Math.max(minX + 1.2, cx - 1.2), 0.004, exitDoor.center - 0.14, maxX + 0.1, 0.015, exitDoor.center + 0.14, palette.ochre, false);
    } else if (exitDoor.wall === 'W') {
      b.addVisualBox(minX - 0.1, 0.004, exitDoor.center - 0.14, Math.min(maxX - 1.2, cx + 1.2), 0.015, exitDoor.center + 0.14, palette.ochre, false);
    }
  }
}

function isBoxClearOfDoors(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  room: RoomSpec,
  clearR = 1.95,
): boolean {
  const doors = [room.entryDoor, room.exitDoor];
  for (const d of doors) {
    if (!d) continue;
    const dx0 = d.worldX - clearR;
    const dx1 = d.worldX + clearR;
    const dz0 = d.worldZ - clearR;
    const dz1 = d.worldZ + clearR;
    if (maxX > dx0 && minX < dx1 && maxZ > dz0 && minZ < dz1) {
      return false;
    }
  }
  return true;
}

function findSafeRoomSpawn(
  raw: Vec3Like,
  room: RoomSpec,
  b: LevelBuilder,
  enemySpawns: readonly EnemySpawnPoint[],
  margin = 0.52,
  minPairDist = 1.25,
): Vec3Like {
  const wallPad = 0.75;
  const clampIn = (x: number, z: number): Vec3Like => ({
    x: Math.max(room.minX + wallPad, Math.min(room.maxX - wallPad, x)),
    y: raw.y,
    z: Math.max(room.minZ + wallPad, Math.min(room.maxZ - wallPad, z)),
  });
  const isAcceptable = (p: Vec3Like, checkMargin: number): boolean => {
    if (
      p.x < room.minX + wallPad - 1e-4 ||
      p.x > room.maxX - wallPad + 1e-4 ||
      p.z < room.minZ + wallPad - 1e-4 ||
      p.z > room.maxZ - wallPad + 1e-4
    ) {
      return false;
    }
    if (!isPointClearOfSolids(p.x, p.z, b.boxes, checkMargin, p.y, b.obbs)) {
      return false;
    }
    if (p.y < 0.1 && overlapsRamp(p.x, p.z, 0.55, b.ramps)) {
      return false;
    }
    for (let i = 0; i < enemySpawns.length; i++) {
      const other = enemySpawns[i].position;
      if (Math.hypot(other.x - p.x, other.z - p.z) < minPairDist) {
        return false;
      }
    }
    return true;
  };

  if (raw.y > 0.1 && isPointClearOfSolids(raw.x, raw.z, b.boxes, 0.36, raw.y, b.obbs)) {
    return raw;
  }

  const clampedRaw = clampIn(raw.x, raw.z);
  const nudged = nudgeToClearSpot(clampedRaw, b.boxes, margin, b.obbs);
  const clampedNudged = clampIn(nudged.x, nudged.z);
  if (isAcceptable(clampedNudged, margin)) {
    return clampedNudged;
  }

  // Grid search inside room preferring closest valid spot to raw
  let best: Vec3Like | null = null;
  let bestDistSq = Infinity;
  for (let pass = 0; pass < 2; pass++) {
    const checkMargin = pass === 0 ? margin : 0.38;
    const step = 0.7;
    for (let x = room.minX + wallPad + 0.1; x <= room.maxX - wallPad - 0.1; x += step) {
      for (let z = room.minZ + wallPad + 0.1; z <= room.maxZ - wallPad - 0.1; z += step) {
        const cand: Vec3Like = { x, y: raw.y, z };
        if (!isAcceptable(cand, checkMargin)) continue;
        const dSq = (x - raw.x) * (x - raw.x) + (z - raw.z) * (z - raw.z);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = cand;
        }
      }
    }
    if (best !== null) return best;
  }

  return clampedNudged;
}

function populateCombatRoom(
  b: LevelBuilder,
  palette: MaterialPalette,
  room: RoomSpec,
  rng: () => number,
  enemySpawns: EnemySpawnPoint[],
): void {
  const cx = (room.minX + room.maxX) * 0.5;
  const cz = (room.minZ + room.maxZ) * 0.5;
  const w = room.maxX - room.minX;
  const d = room.maxZ - room.minZ;
  const sideFlip = rng() < 0.5 ? -1 : 1;
  const alongZ = room.headingIn === '-z';
  const isTurnRoom = room.headingOut !== null && room.headingOut !== room.headingIn;
  const entryPos: Vec3Like = room.entryDoor
    ? { x: room.entryDoor.worldX, y: 0, z: room.entryDoor.worldZ }
    : { x: cx, y: 0, z: room.maxZ };

  const safeAddSlab = (sx: number, sz: number, sizeX: number, sizeZ: number, height = 1.15, baseY = 0) => {
    if (isRectInsideRoomClear(sx - sizeX * 0.5, sz - sizeZ * 0.5, sx + sizeX * 0.5, sz + sizeZ * 0.5, room, 0.55)) {
      addPeekSlab(b, palette, sx, sz, sizeX, sizeZ, height, baseY);
      return true;
    }
    return false;
  };

  const safeAddPillar = (sx: number, sz: number, sizeX: number, sizeZ: number, height = 2.85, baseY = 0) => {
    if (isRectInsideRoomClear(sx - sizeX * 0.5, sz - sizeZ * 0.5, sx + sizeX * 0.5, sz + sizeZ * 0.5, room, 0.55)) {
      addPillarWithCap(b, palette, sx, sz, sizeX, sizeZ, height, baseY);
      return true;
    }
    return false;
  };

  const safeAddAngledSlab = (
    sx: number,
    sz: number,
    sizeW: number,
    sizeD: number,
    yaw: number,
    height = 1.15,
    baseY = 0,
    pad = 0.55,
    doorClearR = 2.0,
  ) => {
    if (isOBBInsideRoomClear(sx, sz, sizeW * 0.5, sizeD * 0.5, yaw, room, pad, doorClearR)) {
      addAngledPeekSlab(b, palette, sx, sz, sizeW, sizeD, yaw, height, baseY);
      return true;
    }
    return false;
  };

  const safeAddAngledWall = (
    sx: number,
    sz: number,
    sizeW: number,
    sizeD: number,
    yaw: number,
    height = 2.85,
    baseY = 0,
    pad = 0.55,
    doorClearR = 2.0,
  ) => {
    if (isOBBInsideRoomClear(sx, sz, sizeW * 0.5, sizeD * 0.5, yaw, room, pad, doorClearR)) {
      addAngledWallWithCap(b, palette, sx, sz, sizeW, sizeD, yaw, height, baseY);
      return true;
    }
    return false;
  };

  const safeAddWallSeatedAngledWall = (
    sx: number,
    sz: number,
    sizeW: number,
    sizeD: number,
    yaw: number,
    height = 3.0,
    doorClearR = 1.95,
  ) => {
    const { ex, ez } = obbWorldExtents(sizeW * 0.5, sizeD * 0.5, yaw);
    // Allow outer edge to seat into inner face of sealed perimeter wall without poking past exterior
    if (
      sx - ex < room.minX - 0.22 ||
      sx + ex > room.maxX + 0.22 ||
      sz - ez < room.minZ - 0.22 ||
      sz + ez > room.maxZ + 0.22
    ) {
      return false;
    }
    if (!isOBBClearOfDoors(sx, sz, sizeW * 0.5, sizeD * 0.5, yaw, room, doorClearR)) {
      return false;
    }
    addAngledWallWithCap(b, palette, sx, sz, sizeW, sizeD, yaw, height, 0);
    return true;
  };

  const clampInRoom = (x: number, z: number, margin = 1.0): Vec3Like => ({
    x: Math.max(room.minX + margin, Math.min(room.maxX - margin, x)),
    y: 0,
    z: Math.max(room.minZ + margin, Math.min(room.maxZ - margin, z)),
  });

  let daisTopPos: Vec3Like | null = null;
  let customRawA: Vec3Like | null = null;
  let customRawB: Vec3Like | null = null;

  switch (room.archetype) {
    case 'breach_slabs': {
      const offX = rngRange(rng, -0.65, 0.65);
      const offZ = rngRange(rng, -0.65, 0.65);
      const angA = sideFlip * rngRange(rng, 18, 28) * DEG;
      const angB = -sideFlip * rngRange(rng, 16, 26) * DEG;
      if (alongZ) {
        if (!safeAddAngledSlab(cx + offX, cz + offZ, 2.35, 0.5, angA, 1.15)) {
          safeAddSlab(cx + offX, cz + offZ, 2.3, 0.5, 1.15);
        }
        if (!safeAddAngledSlab(cx - sideFlip * (w * 0.27), cz - d * 0.18, 2.0, 0.5, angB, 1.15)) {
          safeAddSlab(cx - sideFlip * (w * 0.27), cz - d * 0.18, 2.0, 0.5, 1.15);
        }
        safeAddPillar(cx + sideFlip * (w * 0.29), cz + d * 0.08, 0.8, 0.8, 2.9);
      } else {
        if (!safeAddAngledSlab(cx + offX, cz + offZ, 0.5, 2.35, angA, 1.15)) {
          safeAddSlab(cx + offX, cz + offZ, 0.5, 2.3, 1.15);
        }
        if (!safeAddAngledSlab(cx + w * 0.15, cz - sideFlip * (d * 0.27), 0.5, 2.0, angB, 1.15)) {
          safeAddSlab(cx + w * 0.15, cz - sideFlip * (d * 0.27), 0.5, 2.0, 1.15);
        }
        safeAddPillar(cx - w * 0.1, cz + sideFlip * (d * 0.29), 0.8, 0.8, 2.9);
      }
      break;
    }
    case 'pillar_gallery': {
      const pxOff = Math.max(2.0, w * 0.24);
      const pzOff = Math.max(2.0, d * 0.22);
      const jit = rngRange(rng, -0.35, 0.35);
      safeAddPillar(cx - pxOff, cz - pzOff * 0.5 + jit, 0.85, 0.85, 2.95);
      safeAddPillar(cx + pxOff, cz - pzOff * 0.5 - jit, 0.85, 0.85, 2.95);
      safeAddPillar(cx - pxOff, cz + pzOff * 0.7 - jit, 0.85, 0.85, 2.95);
      safeAddPillar(cx + pxOff, cz + pzOff * 0.7 + jit, 0.85, 0.85, 2.95);
      if (rng() < 0.8) {
        const ang = sideFlip * rngRange(rng, 17, 27) * DEG;
        if (!safeAddAngledSlab(cx + sideFlip * (w * 0.08), cz, 1.75, 0.45, ang, 1.15)) {
          safeAddSlab(cx + sideFlip * (w * 0.1), cz, 1.7, 0.45, 1.15);
        }
      }
      break;
    }
    case 'split_baffle': {
      const baffleAng = sideFlip * rngRange(rng, 16, 26) * DEG;
      const slabAng = -sideFlip * rngRange(rng, 18, 28) * DEG;
      if (alongZ) {
        if (!safeAddAngledWall(cx + sideFlip * 1.1, cz + rngRange(rng, -0.4, 0.4), 2.25, 0.52, baffleAng, 2.8)) {
          safeAddPillar(cx + sideFlip * 1.15, cz + rngRange(rng, -0.5, 0.5), 2.2, 0.55, 2.8);
        }
        if (!safeAddAngledSlab(cx - sideFlip * (w * 0.24), cz - d * 0.18, 2.0, 0.48, slabAng, 1.15)) {
          safeAddSlab(cx - sideFlip * (w * 0.24), cz - d * 0.18, 2.0, 0.5, 1.15);
        }
      } else {
        if (!safeAddAngledWall(cx + rngRange(rng, -0.4, 0.4), cz + sideFlip * 1.1, 0.52, 2.25, baffleAng, 2.8)) {
          safeAddPillar(cx + rngRange(rng, -0.5, 0.5), cz + sideFlip * 1.15, 0.55, 2.2, 2.8);
        }
        if (!safeAddAngledSlab(cx + w * 0.16, cz - sideFlip * (d * 0.24), 0.48, 2.0, slabAng, 1.15)) {
          safeAddSlab(cx + w * 0.16, cz - sideFlip * (d * 0.24), 0.5, 2.0, 1.15);
        }
      }
      break;
    }
    case 'window_wall': {
      // Framed shooting window partition + side open passage
      if (alongZ) {
        const winCx = cx + sideFlip * (w * 0.14);
        const winW = 2.6;
        if (isRectInsideRoomClear(winCx - winW * 0.5 - 0.5, cz - 0.4, winCx + winW * 0.5 + 0.5, cz + 0.4, room, 0.7)) {
          b.addBox(winCx - winW * 0.5, 0, cz - 0.22, winCx + winW * 0.5, 1.05, cz + 0.22, 'cover'); // sill
          b.addBox(winCx - winW * 0.5, 2.45, cz - 0.22, winCx + winW * 0.5, room.height, cz + 0.22, 'concrete'); // header
          b.addBox(winCx - winW * 0.5 - 0.45, 0, cz - 0.24, winCx - winW * 0.5, room.height, cz + 0.24, 'slate');
          b.addBox(winCx + winW * 0.5, 0, cz - 0.24, winCx + winW * 0.5 + 0.45, room.height, cz + 0.24, 'slate');
        }
        safeAddAngledSlab(cx - sideFlip * (w * 0.26), cz - d * 0.22, 1.8, 0.48, -sideFlip * 20 * DEG, 1.15);
      } else {
        const winCz = cz + sideFlip * (d * 0.14);
        const winD = 2.6;
        if (isRectInsideRoomClear(cx - 0.4, winCz - winD * 0.5 - 0.5, cx + 0.4, winCz + winD * 0.5 + 0.5, room, 0.7)) {
          b.addBox(cx - 0.22, 0, winCz - winD * 0.5, cx + 0.22, 1.05, winCz + winD * 0.5, 'cover');
          b.addBox(cx - 0.22, 2.45, winCz - winD * 0.5, cx + 0.22, room.height, winCz + winD * 0.5, 'concrete');
          b.addBox(cx - 0.24, 0, winCz - winD * 0.5 - 0.45, cx + 0.24, room.height, winCz - winD * 0.5, 'slate');
          b.addBox(cx - 0.24, 0, winCz + winD * 0.5, cx + 0.24, room.height, winCz + winD * 0.5 + 0.45, 'slate');
        }
        safeAddAngledSlab(cx + w * 0.2, cz - sideFlip * (d * 0.24), 0.48, 1.8, sideFlip * 20 * DEG, 1.15);
      }
      break;
    }
    case 'flank_alcoves': {
      // Canted side monolith lean fins + angled center peek slab
      const finAng = rngRange(rng, 18, 28) * DEG;
      if (alongZ) {
        if (!safeAddWallSeatedAngledWall(room.minX + 1.1, cz + d * 0.1, 2.0, 0.46, finAng, 2.75)) {
          safeAddPillar(room.minX + 1.55, cz + d * 0.1, 1.6, 0.5, 2.7);
        }
        if (!safeAddWallSeatedAngledWall(room.maxX - 1.1, cz - d * 0.1, 2.0, 0.46, -finAng, 2.75)) {
          safeAddPillar(room.maxX - 1.55, cz - d * 0.1, 1.6, 0.5, 2.7);
        }
        if (!safeAddAngledSlab(cx + rngRange(rng, -0.7, 0.7), cz, 1.9, 0.48, sideFlip * 22 * DEG, 1.15)) {
          safeAddSlab(cx + rngRange(rng, -0.8, 0.8), cz, 1.9, 0.48, 1.15);
        }
      } else {
        if (!safeAddWallSeatedAngledWall(cx + w * 0.1, room.minZ + 1.1, 0.46, 2.0, finAng, 2.75)) {
          safeAddPillar(cx + w * 0.1, room.minZ + 1.55, 0.5, 1.6, 2.7);
        }
        if (!safeAddWallSeatedAngledWall(cx - w * 0.1, room.maxZ - 1.1, 0.46, 2.0, -finAng, 2.75)) {
          safeAddPillar(cx - w * 0.1, room.maxZ - 1.55, 0.5, 1.6, 2.7);
        }
        if (!safeAddAngledSlab(cx, cz + rngRange(rng, -0.7, 0.7), 0.48, 1.9, -sideFlip * 22 * DEG, 1.15)) {
          safeAddSlab(cx, cz + rngRange(rng, -0.8, 0.8), 0.48, 1.9, 1.15);
        }
      }
      break;
    }
    case 'chicane_baffle': {
      // Dedicated S-curve staggered concrete baffles anchored to opposite side walls
      const baffleThick = 0.52;
      const baffleH = Math.min(2.95, room.height - 0.8);
      const frac = rngRange(rng, 0.5, 0.56);

      const placedBaffles: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
      const isOBBClearOfBaffles = (x: number, z: number, sizeW: number, sizeD: number, yaw: number, gap = 1.65): boolean => {
        const { ex, ez } = obbWorldExtents(sizeW * 0.5, sizeD * 0.5, yaw);
        for (const bf of placedBaffles) {
          if (
            x + ex + gap > bf.minX &&
            x - ex - gap < bf.maxX &&
            z + ez + gap > bf.minZ &&
            z - ez - gap < bf.maxZ
          ) {
            return false;
          }
        }
        return true;
      };

      if (alongZ) {
        // Choose wall side so the baffle closest to a turning exit opens cleanly toward the doorway
        let b2OnWest = sideFlip < 0;
        if (room.exitDoor?.wall === 'E') b2OnWest = true;
        else if (room.exitDoor?.wall === 'W') b2OnWest = false;
        const b1OnWest = !b2OnWest;

        const z1 = Math.min(room.maxZ - 2.3, cz + Math.max(1.6, d * 0.19));
        const z2 = Math.max(room.minZ + 2.3, cz - Math.max(1.6, d * 0.19));
        const span = Math.min(w - 2.9, Math.max(3.6, w * frac));

        const placeZBaffle = (onWest: boolean, zPos: number): number => {
          let len = span;
          while (len >= 2.2) {
            const x0 = onWest ? room.minX : room.maxX - len;
            const x1 = onWest ? room.minX + len : room.maxX;
            if (isBoxClearOfDoors(x0, zPos - baffleThick * 0.5, x1, zPos + baffleThick * 0.5, room, 1.95)) {
              addPillarWithCap(b, palette, (x0 + x1) * 0.5, zPos, len, baffleThick, baffleH, 0);
              placedBaffles.push({ minX: x0, maxX: x1, minZ: zPos - baffleThick * 0.5, maxZ: zPos + baffleThick * 0.5 });
              return onWest ? x1 : x0;
            }
            len -= 0.45;
          }
          return onWest ? room.minX : room.maxX;
        };

        const tip1X = placeZBaffle(b1OnWest, z1);
        const tip2X = placeZBaffle(b2OnWest, z2);

        // Angled OBB deflector slab only when >= 1.65m clear pass-through remains around both baffles
        const defYaw = (b1OnWest ? -1 : 1) * rngRange(rng, 20, 30) * DEG;
        const defCandidates: Array<[number, number]> = [
          [b1OnWest ? room.maxX - w * 0.24 : room.minX + w * 0.24, z1],
          [b1OnWest ? room.minX + w * 0.62 : room.maxX - w * 0.62, cz],
          [b2OnWest ? room.maxX - w * 0.24 : room.minX + w * 0.24, z2],
        ];
        for (const [dx, dz] of defCandidates) {
          if (
            isOBBClearOfBaffles(dx, dz, 1.5, 0.44, defYaw, 1.65) &&
            safeAddAngledSlab(dx, dz, 1.5, 0.44, defYaw, 1.15, 0, 0.65, 2.0)
          ) {
            break;
          }
        }

        // Tucked S-bend sentinel spots behind Baffle 1 and Baffle 2
        customRawA = clampInRoom(
          b1OnWest ? room.minX + Math.min(w * 0.28, Math.max(1.4, tip1X - room.minX - 0.8)) : room.maxX - Math.min(w * 0.28, Math.max(1.4, room.maxX - tip1X - 0.8)),
          z1 - 1.15,
          1.05,
        );
        customRawB = clampInRoom(
          b2OnWest ? room.minX + Math.min(w * 0.28, Math.max(1.4, tip2X - room.minX - 0.8)) : room.maxX - Math.min(w * 0.28, Math.max(1.4, room.maxX - tip2X - 0.8)),
          z2 - 1.15,
          1.05,
        );
      } else {
        // Horizontal travel (+x or -x); any turning exit is always 'N'
        const goingPosX = room.headingIn === '+x';
        let b2OnNorth = sideFlip < 0;
        if (room.exitDoor?.wall === 'N') b2OnNorth = false;
        const b1OnNorth = !b2OnNorth;

        const dir = goingPosX ? 1 : -1;
        const x1 = goingPosX
          ? Math.max(room.minX + 2.3, cx - Math.max(1.6, w * 0.19))
          : Math.min(room.maxX - 2.3, cx + Math.max(1.6, w * 0.19));
        const x2 = goingPosX
          ? Math.min(room.maxX - 2.3, cx + Math.max(1.6, w * 0.19))
          : Math.max(room.minX + 2.3, cx - Math.max(1.6, w * 0.19));
        const span = Math.min(d - 2.9, Math.max(3.6, d * frac));

        const placeXBaffle = (onNorth: boolean, xPos: number): number => {
          let len = span;
          while (len >= 2.2) {
            const z0 = onNorth ? room.minZ : room.maxZ - len;
            const z1 = onNorth ? room.minZ + len : room.maxZ;
            if (isBoxClearOfDoors(xPos - baffleThick * 0.5, z0, xPos + baffleThick * 0.5, z1, room, 1.95)) {
              addPillarWithCap(b, palette, xPos, (z0 + z1) * 0.5, baffleThick, len, baffleH, 0);
              placedBaffles.push({ minX: xPos - baffleThick * 0.5, maxX: xPos + baffleThick * 0.5, minZ: z0, maxZ: z1 });
              return onNorth ? z1 : z0;
            }
            len -= 0.45;
          }
          return onNorth ? room.minZ : room.maxZ;
        };

        const tip1Z = placeXBaffle(b1OnNorth, x1);
        const tip2Z = placeXBaffle(b2OnNorth, x2);

        const defYaw = (b1OnNorth ? -1 : 1) * rngRange(rng, 20, 30) * DEG;
        const defCandidates: Array<[number, number]> = [
          [x1, b1OnNorth ? room.maxZ - d * 0.24 : room.minZ + d * 0.24],
          [cx, b1OnNorth ? room.minZ + d * 0.62 : room.maxZ - d * 0.62],
          [x2, b2OnNorth ? room.maxZ - d * 0.24 : room.minZ + d * 0.24],
        ];
        for (const [dx, dz] of defCandidates) {
          if (
            isOBBClearOfBaffles(dx, dz, 0.44, 1.5, defYaw, 1.65) &&
            safeAddAngledSlab(dx, dz, 0.44, 1.5, defYaw, 1.15, 0, 0.65, 2.0)
          ) {
            break;
          }
        }

        customRawA = clampInRoom(
          x1 + dir * 1.15,
          b1OnNorth ? room.minZ + Math.min(d * 0.28, Math.max(1.4, tip1Z - room.minZ - 0.8)) : room.maxZ - Math.min(d * 0.28, Math.max(1.4, room.maxZ - tip1Z - 0.8)),
          1.05,
        );
        customRawB = clampInRoom(
          x2 + dir * 1.15,
          b2OnNorth ? room.minZ + Math.min(d * 0.28, Math.max(1.4, tip2Z - room.minZ - 0.8)) : room.maxZ - Math.min(d * 0.28, Math.max(1.4, room.maxZ - tip2Z - 0.8)),
          1.05,
        );
      }
      break;
    }
    case 'angled_funnel': {
      // Opposing 20°-30° brutalist corridor cheeks + central 22°-34° diagonal breach partition
      const cheekYaw = rngRange(rng, 20, 30) * DEG;
      const partYaw = sideFlip * rngRange(rng, 22, 34) * DEG;
      const slabYaw = -sideFlip * rngRange(rng, 18, 28) * DEG;
      const wallH = Math.min(3.0, room.height - 0.75);

      if (alongZ) {
        const cheekLen = Math.min(2.6, d * 0.28);
        const cheekZ = cz + d * 0.08;
        safeAddWallSeatedAngledWall(room.minX + 0.82, cheekZ, 0.48, cheekLen, cheekYaw, wallH, 1.95);
        safeAddWallSeatedAngledWall(room.maxX - 0.82, cheekZ, 0.48, cheekLen, -cheekYaw, wallH, 1.95);

        if (!safeAddAngledWall(cx + sideFlip * 0.55, cz - d * 0.06, 2.35, 0.48, partYaw, Math.min(2.7, wallH), 0, 0.65, 2.0)) {
          safeAddAngledSlab(cx + sideFlip * 0.45, cz - d * 0.06, 2.15, 0.48, partYaw, 1.15, 0, 0.6, 2.0);
        }
        safeAddAngledSlab(cx - sideFlip * (w * 0.22), cz - d * 0.22, 1.85, 0.46, slabYaw, 1.15, 0, 0.6, 1.95);

        customRawA = clampInRoom(cx + sideFlip * 0.9, cz - d * 0.24, 1.1);
        customRawB = clampInRoom(cx - sideFlip * (w * 0.28), cz - d * 0.28, 1.1);
      } else {
        const goingPosX = room.headingIn === '+x';
        const dir = goingPosX ? 1 : -1;
        const cheekLen = Math.min(2.6, w * 0.28);
        const cheekX = cx - dir * w * 0.08;
        safeAddWallSeatedAngledWall(cheekX, room.minZ + 0.82, cheekLen, 0.48, cheekYaw, wallH, 1.95);
        safeAddWallSeatedAngledWall(cheekX, room.maxZ - 0.82, cheekLen, 0.48, -cheekYaw, wallH, 1.95);

        if (!safeAddAngledWall(cx + dir * w * 0.06, cz + sideFlip * 0.55, 0.48, 2.35, partYaw, Math.min(2.7, wallH), 0, 0.65, 2.0)) {
          safeAddAngledSlab(cx + dir * w * 0.06, cz + sideFlip * 0.45, 0.48, 2.15, partYaw, 1.15, 0, 0.6, 2.0);
        }
        safeAddAngledSlab(cx + dir * w * 0.22, cz - sideFlip * (d * 0.22), 0.46, 1.85, slabYaw, 1.15, 0, 0.6, 1.95);

        customRawA = clampInRoom(cx + dir * w * 0.24, cz + sideFlip * 0.9, 1.1);
        customRawB = clampInRoom(cx + dir * w * 0.28, cz - sideFlip * (d * 0.28), 1.1);
      }
      break;
    }
    case 'elevated_dais': {
      // Raised tactical platform (0.30m step OR 0.60m platform with guaranteed smooth ramp!)
      const useRamp = rng() < 0.65 && Math.min(w, d) >= 8.2;
      let placedHighDais = false;
      const goingPosX = room.headingIn === '+x';
      const dirX = goingPosX ? 1 : -1;

      if (useRamp) {
        const platH = 0.6;
        const pw = 3.2;
        const pd = 3.2;
        const rampRun = 1.8;
        const pCx = alongZ
          ? cx + sideFlip * Math.max(0, (w - 6.8) * 0.22)
          : cx + dirX * Math.min(0.45, Math.max(0, (w - 7.6) * 0.2));
        const pCz = alongZ ? cz : cz + sideFlip * Math.max(0, (d - 6.8) * 0.18);

        let rampCand: ColliderRamp | null = null;
        if (alongZ && pCz + pd * 0.5 + rampRun < room.maxZ - 0.65) {
          rampCand = {
            minX: pCx - 1.1,
            maxX: pCx + 1.1,
            minZ: pCz + pd * 0.5,
            maxZ: pCz + pd * 0.5 + rampRun,
            lowY: 0,
            highY: platH,
            direction: '-z',
          };
        } else if (room.headingIn === '+x' && pCx - pw * 0.5 - rampRun > room.minX + 0.65) {
          rampCand = {
            minX: pCx - pw * 0.5 - rampRun,
            maxX: pCx - pw * 0.5,
            minZ: pCz - 1.1,
            maxZ: pCz + 1.1,
            lowY: 0,
            highY: platH,
            direction: '+x',
          };
        } else if (room.headingIn === '-x' && pCx + pw * 0.5 + rampRun < room.maxX - 0.65) {
          rampCand = {
            minX: pCx + pw * 0.5,
            maxX: pCx + pw * 0.5 + rampRun,
            minZ: pCz - 1.1,
            maxZ: pCz + 1.1,
            lowY: 0,
            highY: platH,
            direction: '-x',
          };
        }

        if (
          rampCand !== null &&
          isRectInsideRoomClear(pCx - pw * 0.5, pCz - pd * 0.5, pCx + pw * 0.5, pCz + pd * 0.5, room, 0.8) &&
          isBoxClearOfDoors(rampCand.minX, rampCand.minZ, rampCand.maxX, rampCand.maxZ, room, 1.0)
        ) {
          b.addBox(pCx - pw * 0.5, 0, pCz - pd * 0.5, pCx + pw * 0.5, platH, pCz + pd * 0.5, 'concrete');
          if (alongZ) {
            b.addVisualBox(pCx - pw * 0.5, platH - 0.01, pCz - pd * 0.5, pCx + pw * 0.5, platH + 0.02, pCz - pd * 0.5 + 0.14, palette.ochre, false);
          } else if (goingPosX) {
            b.addVisualBox(pCx + pw * 0.5 - 0.14, platH - 0.01, pCz - pd * 0.5, pCx + pw * 0.5, platH + 0.02, pCz + pd * 0.5, palette.ochre, false);
          } else {
            b.addVisualBox(pCx - pw * 0.5, platH - 0.01, pCz - pd * 0.5, pCx - pw * 0.5 + 0.14, platH + 0.02, pCz + pd * 0.5, palette.ochre, false);
          }
          b.addRamp(rampCand);
          // Low parapet on far edge of platform + flat perch position behind it for sentinel
          if (alongZ) {
            addPeekSlab(b, palette, pCx, pCz - 1.1, 1.8, 0.42, 1.0, platH);
            daisTopPos = { x: pCx, y: platH, z: pCz + 0.55 };
          } else {
            addPeekSlab(b, palette, pCx + dirX * 1.1, pCz, 0.42, 1.8, 1.0, platH);
            daisTopPos = { x: pCx - dirX * 0.55, y: platH, z: pCz };
          }
          placedHighDais = true;
        }
      }

      if (!placedHighDais) {
        // Stepped 0.30m brutalist slab (<= STEP_HEIGHT) so player can sprint right across it
        const stepH = Math.min(0.3, STEP_HEIGHT - 0.01);
        const sw = Math.min(4.6, w * 0.45);
        const sd = Math.min(3.8, d * 0.36);
        b.addBox(cx - sw * 0.5, 0, cz - sd * 0.5, cx + sw * 0.5, stepH, cz + sd * 0.5, 'concrete');
        b.addVisualBox(cx - sw * 0.5, stepH - 0.02, cz - sd * 0.5, cx + sw * 0.5, stepH + 0.015, cz + sd * 0.5, palette.slate, false);
        addPeekSlab(b, palette, cx - sideFlip * 1.1, cz - sd * 0.25, 1.8, 0.45, 1.1, stepH);
      }

      const pillarX = alongZ ? cx - sideFlip * (w * 0.31) : cx - dirX * (w * 0.22);
      const pillarZ = alongZ ? cz - d * 0.22 : cz - sideFlip * (d * 0.31);
      if (
        !overlapsRamp(pillarX, pillarZ, 1.1, b.ramps) &&
        isPointClearOfSolids(pillarX, pillarZ, b.boxes, 0.95, 0, b.obbs)
      ) {
        safeAddPillar(pillarX, pillarZ, 0.78, 0.78, 2.8);
      }
      break;
    }
  }

  // On 90° turn rooms, add a canted blind-corner cheek (22°-32°) and bias a sentinel behind it for Q/E leaning
  if (isTurnRoom && room.exitDoor && room.archetype !== 'elevated_dais') {
    const cornerAng = rngRange(rng, 22, 32) * DEG;
    const cheekH = Math.min(2.75, room.height - 0.9);
    let cornerX = cx;
    let cornerZ = cz;
    let cornerYaw = cornerAng;
    let pocketPos: Vec3Like | null = null;

    if (alongZ && (room.exitDoor.wall === 'E' || room.exitDoor.wall === 'W')) {
      const exitEast = room.exitDoor.wall === 'E';
      cornerX = exitEast ? room.minX + 0.95 : room.maxX - 0.95;
      cornerZ = room.minZ + 1.15;
      cornerYaw = exitEast ? cornerAng : -cornerAng;
      pocketPos = clampInRoom(exitEast ? room.minX + 1.65 : room.maxX - 1.65, room.minZ + 2.35, 1.1);
    } else if (!alongZ && room.exitDoor.wall === 'N') {
      const goingPosX = room.headingIn === '+x';
      cornerX = goingPosX ? room.maxX - 1.15 : room.minX + 1.15;
      cornerZ = room.maxZ - 0.95;
      cornerYaw = goingPosX ? -cornerAng : cornerAng;
      pocketPos = clampInRoom(goingPosX ? room.maxX - 2.35 : room.minX + 2.35, room.maxZ - 1.65, 1.1);
    }

    if (
      pocketPos &&
      !overlapsRamp(cornerX, cornerZ, 1.4, b.ramps) &&
      isOBBClearOfRoomCover(cornerX, cornerZ, 0.95, 0.22, cornerYaw, room, b, 1.35)
    ) {
      safeAddWallSeatedAngledWall(cornerX, cornerZ, 1.9, 0.44, cornerYaw, cheekH, 2.05);
      if (!customRawB) {
        customRawB = pocketPos;
      }
    }
  }

  // Secondary mixed angled cover accent to maximize room-to-room silhouette variety
  if (rng() < 0.55 && room.archetype !== 'chicane_baffle' && room.archetype !== 'angled_funnel') {
    const accentYaw = (rng() < 0.5 ? -1 : 1) * rngRange(rng, 16, 28) * DEG;
    const ax = cx + (alongZ ? -sideFlip * (w * 0.22) : rngRange(rng, -w * 0.14, w * 0.14));
    const az = cz + (alongZ ? rngRange(rng, -d * 0.14, d * 0.14) : sideFlip * (d * 0.22));
    const aw = alongZ ? 1.4 : 0.45;
    const ad = alongZ ? 0.45 : 1.4;
    if (
      !overlapsRamp(ax, az, 1.0, b.ramps) &&
      isOBBClearOfRoomCover(ax, az, aw * 0.5, ad * 0.5, accentYaw, room, b, 1.35)
    ) {
      safeAddAngledSlab(ax, az, aw, ad, accentYaw, 1.15);
    }
  }

  // Place 2 sentinels in each combat chamber, clear of boxes, OBBs & ramp footprints
  const rawA: Vec3Like =
    daisTopPos !== null
      ? daisTopPos
      : customRawA ?? clampInRoom(cx + sideFlip * (w * 0.24), cz - d * 0.24, 1.15);
  const rawB: Vec3Like =
    customRawB ??
    clampInRoom(cx - sideFlip * (w * 0.26), cz + (daisTopPos ? -d * 0.24 : d * 0.18), 1.15);

  const candidates = [rawA, rawB];
  for (let sIdx = 0; sIdx < candidates.length; sIdx++) {
    const pos = findSafeRoomSpawn(candidates[sIdx], room, b, enemySpawns, 0.52, 1.25);
    const patrol =
      pos.y < 0.1 && rng() < 0.45 && room.archetype !== 'chicane_baffle'
        ? {
            x: alongZ ? sideFlip * rngRange(rng, 0.8, 1.5) : 0,
            y: 0,
            z: alongZ ? 0 : sideFlip * rngRange(rng, 0.8, 1.5),
          }
        : undefined;
    enemySpawns.push({
      position: pos,
      yaw: yawToward(pos, entryPos),
      archetype: 'sentinel',
      coverHeight: 1.15,
      patrolOffset: patrol,
    });
  }
}

/**
 * Verifies 3D walkability from playerSpawn -> finishZone.center via a 0.5m grid BFS.
 * Respects STEP_HEIGHT, ramps, stepped platforms, walls, and player clearance radius.
 */
export function verifyKillhouseWalkability(level: LevelGeometryData): boolean {
  const fz = level.finishZone;
  if (!fz) return false;

  const cellSize = 0.5;
  const clearance = 0.36;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < level.boxes.length; i++) {
    const b = level.boxes[i];
    if (b.maxY <= 0.05 && b.minY < 0) {
      minX = Math.min(minX, b.minX);
      maxX = Math.max(maxX, b.maxX);
      minZ = Math.min(minZ, b.minZ);
      maxZ = Math.max(maxZ, b.maxZ);
    }
  }
  if (!Number.isFinite(minX)) return false;

  const cols = Math.max(1, Math.ceil((maxX - minX) / cellSize));
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / cellSize));

  const toIdx = (cx: number, cz: number) => cz * cols + cx;
  const toCell = (x: number, z: number): [number, number] => [
    Math.max(0, Math.min(cols - 1, Math.floor((x - minX) / cellSize))),
    Math.max(0, Math.min(rows - 1, Math.floor((z - minZ) / cellSize))),
  ];

  const surfaceHeightAt = (x: number, z: number, fromY: number): number | null => {
    let bestY: number | null = null;

    // Check floor & stepped platforms / decks
    for (let i = 0; i < level.boxes.length; i++) {
      const b = level.boxes[i];
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (b.maxY <= fromY + STEP_HEIGHT + 0.08 && b.maxY >= -0.05) {
        if (bestY === null || b.maxY > bestY) {
          bestY = b.maxY;
        }
      }
    }

    // Check low stepped OBBs (if any)
    const obbs = level.obbs;
    for (let i = 0; i < obbs.length; i++) {
      const o = obbs[i];
      if (o.maxY > fromY + STEP_HEIGHT + 0.08 || o.maxY < -0.05) continue;
      if (circleIntersectsOBBXZ(x, z, 0, o)) {
        if (bestY === null || o.maxY > bestY) {
          bestY = o.maxY;
        }
      }
    }

    // Check ramps
    for (let i = 0; i < level.ramps.length; i++) {
      const rh = getRampHeight(level.ramps[i], x, z);
      if (rh !== null && rh <= fromY + STEP_HEIGHT + 0.22) {
        if (bestY === null || rh > bestY) {
          bestY = rh;
        }
      }
    }

    if (bestY === null) return null;

    // Check headroom clearance (blocking walls/pillars/cover/OBBs above step height)
    const blockLow = bestY + STEP_HEIGHT + 0.04;
    const blockHigh = bestY + 1.65;
    for (let i = 0; i < level.boxes.length; i++) {
      const b = level.boxes[i];
      if (b.maxY <= blockLow || b.minY >= blockHigh) continue;
      const cx = x < b.minX ? b.minX : x > b.maxX ? b.maxX : x;
      const cz = z < b.minZ ? b.minZ : z > b.maxZ ? b.maxZ : z;
      const dx = x - cx;
      const dz = z - cz;
      if (dx * dx + dz * dz < clearance * clearance) {
        return null;
      }
    }
    for (let i = 0; i < obbs.length; i++) {
      const o = obbs[i];
      if (o.maxY <= blockLow || o.minY >= blockHigh) continue;
      if (circleIntersectsOBBXZ(x, z, clearance, o)) {
        return null;
      }
    }
    return bestY;
  };

  const [sx, sz] = toCell(level.playerSpawn.position.x, level.playerSpawn.position.z);
  const [tx, tz] = toCell(fz.center.x, fz.center.z);

  const visited = new Float32Array(cols * rows);
  visited.fill(NaN);

  const queueX: number[] = [sx];
  const queueZ: number[] = [sz];
  visited[toIdx(sx, sz)] = level.playerSpawn.position.y;

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let head = 0;
  while (head < queueX.length) {
    const cx = queueX[head];
    const cz = queueZ[head];
    head++;
    const curY = visited[toIdx(cx, cz)];

    if (Math.abs(cx - tx) <= 1 && Math.abs(cz - tz) <= 1) {
      return true;
    }

    for (let d = 0; d < 4; d++) {
      const nx = cx + dirs[d][0];
      const nz = cz + dirs[d][1];
      if (nx < 0 || nx >= cols || nz < 0 || nz >= rows) continue;
      const nIdx = toIdx(nx, nz);
      if (!Number.isNaN(visited[nIdx])) continue;

      const wx = minX + (nx + 0.5) * cellSize;
      const wz = minZ + (nz + 0.5) * cellSize;
      const ny = surfaceHeightAt(wx, wz, curY);
      if (ny === null) continue;
      if (Math.abs(ny - curY) > STEP_HEIGHT + 0.08) continue;

      visited[nIdx] = ny;
      queueX.push(nx);
      queueZ.push(nz);
    }
  }

  return false;
}

/**
 * Verifies complete exterior wall enclosure for procedural Killhouse levels:
 * 1) Chest-height (y = 1.5m) flood-fill from playerSpawn reaches finishZone.center
 *    and never escapes to the outer void border.
 * 2) Upper perimeter check (y = 3.5m, above doorway header) verifies no gaps caused
 *    by ceiling height mismatches across adjacent rooms.
 */
export function verifyKillhouseEnclosure(level: LevelGeometryData): boolean {
  const fz = level.finishZone;
  if (!fz) return false;

  const cellSize = 0.25;
  const probeR = 0.06;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < level.boxes.length; i++) {
    const b = level.boxes[i];
    if (b.maxY <= 0.05 && b.minY < 0) {
      minX = Math.min(minX, b.minX);
      maxX = Math.max(maxX, b.maxX);
      minZ = Math.min(minZ, b.minZ);
      maxZ = Math.max(maxZ, b.maxZ);
    }
  }
  if (!Number.isFinite(minX)) return false;

  minX -= 2.0;
  maxX += 2.0;
  minZ -= 2.0;
  maxZ += 2.0;

  const cols = Math.max(1, Math.ceil((maxX - minX) / cellSize));
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / cellSize));

  const isSolidAt = (x: number, y: number, z: number, pad = probeR): boolean => {
    for (let i = 0; i < level.boxes.length; i++) {
      const b = level.boxes[i];
      if (b.minY >= y || b.maxY <= y) continue;
      if (
        x + pad > b.minX &&
        x - pad < b.maxX &&
        z + pad > b.minZ &&
        z - pad < b.maxZ
      ) {
        return true;
      }
    }
    for (let i = 0; i < level.obbs.length; i++) {
      const o = level.obbs[i];
      if (o.minY >= y || o.maxY <= y) continue;
      if (circleIntersectsOBBXZ(x, z, pad, o)) {
        return true;
      }
    }
    return false;
  };

  const toIdx = (cx: number, cz: number) => cz * cols + cx;
  const toCell = (x: number, z: number): [number, number] => [
    Math.max(0, Math.min(cols - 1, Math.floor((x - minX) / cellSize))),
    Math.max(0, Math.min(rows - 1, Math.floor((z - minZ) / cellSize))),
  ];

  const [sx, sz] = toCell(level.playerSpawn.position.x, level.playerSpawn.position.z);
  const [tx, tz] = toCell(fz.center.x, fz.center.z);

  const visited = new Uint8Array(cols * rows);
  const qx: number[] = [sx];
  const qz: number[] = [sz];
  visited[toIdx(sx, sz)] = 1;

  let reachedFinish = false;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let head = 0;
  while (head < qx.length) {
    const cx = qx[head];
    const cz = qz[head];
    head++;

    if (cx === 0 || cx === cols - 1 || cz === 0 || cz === rows - 1) {
      // Flood-fill leaked into the exterior void -> missing wall gap!
      return false;
    }
    if (Math.abs(cx - tx) <= 2 && Math.abs(cz - tz) <= 2) {
      reachedFinish = true;
    }

    for (let d = 0; d < 4; d++) {
      const nx = cx + dirs[d][0];
      const nz = cz + dirs[d][1];
      const nIdx = toIdx(nx, nz);
      if (visited[nIdx]) continue;
      const wx = minX + (nx + 0.5) * cellSize;
      const wz = minZ + (nz + 0.5) * cellSize;
      if (isSolidAt(wx, 1.5, wz, probeR)) continue;
      visited[nIdx] = 1;
      qx.push(nx);
      qz.push(nz);
    }
  }

  if (!reachedFinish) return false;

  // Verify upper wall integrity (y = 3.5m, above DOOR_HEIGHT) on all 4 sides of every room
  const rooms = level.group.userData.rooms as
    | Array<{ minX: number; maxX: number; minZ: number; maxZ: number; height: number }>
    | undefined;
  if (rooms && rooms.length > 0) {
    const halfT = WALL_THICKNESS * 0.5;
    for (const r of rooms) {
      const checkY = Math.min(3.5, r.height - 0.1);
      for (let x = r.minX + 0.2; x <= r.maxX - 0.2; x += 0.25) {
        if (!isSolidAt(x, checkY, r.minZ - halfT, 0.02)) return false;
        if (!isSolidAt(x, checkY, r.maxZ + halfT, 0.02)) return false;
      }
      for (let z = r.minZ + 0.2; z <= r.maxZ - 0.2; z += 0.25) {
        if (!isSolidAt(r.minX - halfT, checkY, z, 0.02)) return false;
        if (!isSolidAt(r.maxX + halfT, checkY, z, 0.02)) return false;
      }
    }
  }

  return true;
}

/**
 * Generates a truly procedural 6-room Zen-Brutalist CQB Killhouse course per seed.
 * Varies room topology (turns, L-bends, doglegs), dimensions, ceiling heights, skylights,
 * doorway offsets, verticality (ramps / stepped platforms), and mixed cover archetypes.
 * Safe to call in Node/Vitest (does not touch window or document).
 */
export function generateKillhouse(palette: MaterialPalette, seed = 1337): LevelGeometryData {
  const rng = createSeededRng(seed);
  const b = createLevelBuilder(palette);
  const enemySpawns: EnemySpawnPoint[] = [];

  const skylights: SkylightStyle[] = [
    'center_slit',
    'twin_slits',
    'side_clerestory',
    'coffered_atrium',
  ];
  const extraArchetypes: CoverArchetype[] = [
    'breach_slabs',
    'pillar_gallery',
    'split_baffle',
    'window_wall',
    'flank_alcoves',
    'chicane_baffle',
    'angled_funnel',
  ];

  // Room 1: Staging Bay anchored cleanly at (0, 0, 5.2) exiting North
  const room1: RoomSpec = {
    index: 0,
    minX: -4.0,
    maxX: 4.0,
    minZ: 0.0,
    maxZ: 8.0,
    height: 4.4,
    headingIn: '-z',
    headingOut: null,
    entryDoor: null,
    exitDoor: null,
    skylight: 'center_slit',
    archetype: 'breach_slabs',
    hasSharedEntryWall: false,
  };

  const rooms: RoomSpec[] = [room1];

  // Choose a tactical non-reversing 5-step heading sequence guaranteeing >= 2 true 90° turns
  const lat1: Heading = rng() < 0.5 ? '+x' : '-x';
  const lat2: Heading = lat1 === '+x' ? '-x' : '+x';
  const turnTemplates: Heading[][] = [
    ['-z', lat1, '-z', lat2, '-z'], // 4 turns (S-Z switchback)
    ['-z', lat1, '-z', lat1, '-z'], // 4 turns (staircase)
    ['-z', lat1, lat1, '-z', lat2], // 3 turns
    ['-z', lat1, '-z', '-z', lat2], // 3 turns
    ['-z', '-z', lat1, '-z', lat1], // 3 turns
    ['-z', '-z', lat1, '-z', lat2], // 3 turns
    ['-z', lat1, '-z', lat2, lat2], // 3 turns
    ['-z', lat1, '-z', '-z', '-z'], // 2 turns (early dogleg)
    ['-z', '-z', lat1, '-z', '-z'], // 2 turns (mid dogleg)
    ['-z', '-z', '-z', lat1, '-z'], // 2 turns (late hook)
    ['-z', lat1, lat1, '-z', '-z'], // 2 turns (long flank)
  ];
  const plannedHeadings = turnTemplates[Math.floor(rng() * turnTemplates.length)];

  // Guarantee chicane, elevated verticality, and angled funnel across combat rooms 2..5
  const combatSlots = [1, 2, 3, 4];
  for (let i = combatSlots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = combatSlots[i];
    combatSlots[i] = combatSlots[j];
    combatSlots[j] = tmp;
  }
  const guaranteedChicaneRoom = combatSlots[0];
  const guaranteedVerticalRoom = combatSlots[1];
  const guaranteedAngledRoom = combatSlots[2];

  let turnsSoFar = 0;

  // Build rooms 2..6 sequentially with guaranteed non-overlapping floorplans & >= 2 turns
  for (let idx = 1; idx < 6; idx++) {
    const prev = rooms[idx - 1];
    const isFinal = idx === 5;
    const plannedHeading = plannedHeadings[idx - 1];

    let width: number;
    let depth: number;
    if (isFinal) {
      width = rngRange(rng, 11.8, 14.2);
      depth = rngRange(rng, 11.8, 14.2);
    } else {
      const shapeRoll = rng();
      if (shapeRoll < 0.25) {
        // Narrow tactical hall
        width = rngRange(rng, 7.8, 9.0);
        depth = rngRange(rng, 10.0, 12.6);
      } else if (shapeRoll < 0.5) {
        // Square breach room
        width = rngRange(rng, 9.2, 10.8);
        depth = rngRange(rng, 9.2, 10.8);
      } else if (shapeRoll < 0.75) {
        // Wide gallery
        width = rngRange(rng, 11.2, 13.4);
        depth = rngRange(rng, 9.2, 11.2);
      } else {
        // Deep sightline corridor
        width = rngRange(rng, 8.6, 10.2);
        depth = rngRange(rng, 11.4, 13.4);
      }
    }

    const height = rngRange(rng, 3.9, 5.2);
    const skylight = skylights[Math.floor(rng() * skylights.length)];
    const archetype: CoverArchetype = isFinal
      ? 'breach_slabs'
      : idx === guaranteedChicaneRoom
        ? 'chicane_baffle'
        : idx === guaranteedVerticalRoom
          ? 'elevated_dais'
          : idx === guaranteedAngledRoom
            ? 'angled_funnel'
            : extraArchetypes[Math.floor(rng() * extraArchetypes.length)];

    // Valid non-reversing headings for this transition
    const validHeadings: Heading[] =
      idx === 1
        ? ['-z']
        : prev.headingIn === '-z'
          ? ['-z', lat1, lat2]
          : prev.headingIn === '+x'
            ? ['-z', '+x']
            : ['-z', '-x'];

    // Preserve turn quota and prevent 180° reversals
    const remainingTransitionsAfter = 5 - idx;
    const needTurn = turnsSoFar + remainingTransitionsAfter < 2;
    let desiredHeading = validHeadings.includes(plannedHeading) ? plannedHeading : '-z';
    if (idx >= 2 && desiredHeading === prev.headingIn && needTurn) {
      const turnAlt = validHeadings.find((h) => h !== prev.headingIn);
      if (turnAlt) desiredHeading = turnAlt;
    }

    const earlierRooms = rooms.slice(0, Math.max(0, idx - 1));
    const tryPlaceHeading = (h: Heading): RoomSpec | null => {
      const first = buildCandidateRoom(idx, prev, h, width, depth, height, skylight, archetype, rng);
      if (!roomsOverlap(first.minX, first.minZ, first.maxX, first.maxZ, earlierRooms)) {
        return first;
      }
      // Try structured lateral shifts (biased away from prev's entry side to clear inner corners)
      const awaySign = prev.headingIn === '-x' ? -1 : prev.headingIn === '+x' ? 1 : 0;
      const shiftOrder =
        awaySign === -1
          ? [-0.85, -0.5, 0, 0.5, 0.85]
          : awaySign === 1
            ? [0.85, 0.5, 0, -0.5, -0.85]
            : [0, -0.55, 0.55, -0.85, 0.85];
      for (const s of shiftOrder) {
        const shifted = buildCandidateRoom(idx, prev, h, width, depth, height, skylight, archetype, rng, s);
        if (!roomsOverlap(shifted.minX, shifted.minZ, shifted.maxX, shifted.maxZ, earlierRooms)) {
          return shifted;
        }
      }
      return null;
    };

    const headingPriority = [
      desiredHeading,
      ...validHeadings
        .filter((h) => h !== desiredHeading)
        .sort((a, b) => {
          const aTurn = a !== prev.headingIn ? 1 : 0;
          const bTurn = b !== prev.headingIn ? 1 : 0;
          return needTurn ? bTurn - aTurn : aTurn - bTurn;
        }),
    ];

    let candidate: RoomSpec | null = null;
    for (const h of headingPriority) {
      candidate = tryPlaceHeading(h);
      if (candidate !== null) break;
    }
    if (candidate === null) {
      candidate = buildCandidateRoom(idx, prev, '-z', width, depth, height, skylight, archetype, rng, 0);
    }

    if (idx >= 2 && candidate.headingIn !== prev.headingIn) {
      turnsSoFar += 1;
    }

    // Wire exitDoor on previous room to cover exact union span & max height of BOTH rooms
    const exitWall = headingToExitWall(candidate.headingIn);
    const spanMin =
      exitWall === 'N' || exitWall === 'S'
        ? Math.min(prev.minX, candidate.minX) - WALL_THICKNESS
        : Math.min(prev.minZ, candidate.minZ) - WALL_THICKNESS;
    const spanMax =
      exitWall === 'N' || exitWall === 'S'
        ? Math.max(prev.maxX, candidate.maxX) + WALL_THICKNESS
        : Math.max(prev.maxZ, candidate.maxZ) + WALL_THICKNESS;
    const wallHeight = Math.max(prev.height, candidate.height);

    prev.headingOut = candidate.headingIn;
    prev.exitDoor = {
      wall: exitWall,
      center: candidate.entryDoor!.center,
      width: candidate.entryDoor!.width,
      height: candidate.entryDoor!.height,
      worldX: candidate.entryDoor!.worldX,
      worldZ: candidate.entryDoor!.worldZ,
      spanMin,
      spanMax,
      wallHeight,
    };

    rooms.push(candidate);
  }

  // Record room footprints & directional metadata for enclosure auditing / testing
  b.group.userData.rooms = rooms.map((r) => ({
    minX: r.minX,
    maxX: r.maxX,
    minZ: r.minZ,
    maxZ: r.maxZ,
    height: r.height,
    headingIn: r.headingIn,
    headingOut: r.headingOut,
    archetype: r.archetype,
  }));

  // Compute bounding box spanning all 6 rooms and add a single seamless floor slab
  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinZ = Infinity;
  let bMaxZ = -Infinity;
  for (const r of rooms) {
    bMinX = Math.min(bMinX, r.minX);
    bMaxX = Math.max(bMaxX, r.maxX);
    bMinZ = Math.min(bMinZ, r.minZ);
    bMaxZ = Math.max(bMaxZ, r.maxZ);
  }
  b.addBox(bMinX - 1.5, -FLOOR_THICKNESS, bMinZ - 1.5, bMaxX + 1.5, 0, bMaxZ + 1.5, 'concrete', palette.floor, false);

  // Add walls & skylights for every room
  for (const r of rooms) {
    addRoomWalls(b, palette, r);
    addRoomCeiling(b, palette, r);
  }

  // Staging bay subtle framing pilasters & threshold start strip
  b.addVisualBox(-3.1, 0, 7.75, -2.5, room1.height, 8.0, palette.slate);
  b.addVisualBox(2.5, 0, 7.75, 3.1, room1.height, 8.0, palette.slate);
  b.addVisualBox(-1.45, 0.005, -0.42, 1.45, 0.018, -0.28, palette.ochre, false);

  const playerSpawn = { position: { x: 0, y: 0, z: 5.2 }, yaw: 0 };
  const startLine: StartLine = { axis: 'z', value: -0.35, direction: -1 };

  // Populate combat rooms 2..5 (8 sentinels)
  for (let idx = 1; idx < 5; idx++) {
    populateCombatRoom(b, palette, rooms[idx], rng, enemySpawns);
  }

  // Populate Room 6: Final Clearing Chamber & SNAP Ochre Finish Shrine (3 sentinels -> 11 total)
  const finalRoom = rooms[5];
  const fCx = (finalRoom.minX + finalRoom.maxX) * 0.5;
  const fCz = (finalRoom.minZ + finalRoom.maxZ) * 0.5;
  const entry = finalRoom.entryDoor!;

  let fzMinX = fCx - 1.5;
  let fzMaxX = fCx + 1.5;
  let fzMinZ = finalRoom.minZ + 1.1;
  let fzMaxZ = fzMinZ + 3.4;

  if (finalRoom.headingIn === '+x') {
    fzMaxX = finalRoom.maxX - 1.1;
    fzMinX = fzMaxX - 3.2;
    fzMinZ = fCz - 1.8;
    fzMaxZ = fCz + 1.8;
  } else if (finalRoom.headingIn === '-x') {
    fzMinX = finalRoom.minX + 1.1;
    fzMaxX = fzMinX + 3.2;
    fzMinZ = fCz - 1.8;
    fzMaxZ = fCz + 1.8;
  }

  const finishZone: FinishZone = {
    minX: fzMinX,
    minY: 0.0,
    minZ: fzMinZ,
    maxX: fzMaxX,
    maxY: 2.8,
    maxZ: fzMaxZ,
    center: {
      x: (fzMinX + fzMaxX) * 0.5,
      y: 0.0,
      z: (fzMinZ + fzMaxZ) * 0.5,
    },
  };

  // Flanking canted final chamber cover slabs & pillars clear of finish zone (20°-26°)
  const fFlip = rng() < 0.5 ? -1 : 1;
  const fYaw = rngRange(rng, 20, 26) * DEG;
  if (finalRoom.headingIn === '-z') {
    addAngledPeekSlab(b, palette, fCx - 3.1, fCz + 1.2, 2.2, 0.5, fYaw, 1.15);
    addAngledPeekSlab(b, palette, fCx + 3.1, fCz + 1.2, 2.2, 0.5, -fYaw, 1.15);
    addPillarWithCap(b, palette, fCx + fFlip * 2.1, fCz - 0.8, 0.8, 0.8, 2.85);
    b.addVisualBox(finishZone.minX - 1.0, 1.55, finalRoom.minZ + 0.02, finishZone.maxX + 1.0, 1.95, finalRoom.minZ + 0.1, palette.ochre, false);
  } else {
    const coverX = finalRoom.headingIn === '+x' ? fCx - 1.2 : fCx + 1.2;
    addAngledPeekSlab(b, palette, coverX, fCz - 3.0, 0.5, 2.2, -fYaw, 1.15);
    addAngledPeekSlab(b, palette, coverX, fCz + 3.0, 0.5, 2.2, fYaw, 1.15);
    addPillarWithCap(b, palette, fCx + (finalRoom.headingIn === '+x' ? 0.6 : -0.6), fCz + fFlip * 2.0, 0.8, 0.8, 2.85);
    const wallX = finalRoom.headingIn === '+x' ? finalRoom.maxX - 0.1 : finalRoom.minX + 0.02;
    b.addVisualBox(wallX, 1.55, finishZone.minZ - 1.0, wallX + 0.08, 1.95, finishZone.maxZ + 1.0, palette.ochre, false);
  }

  // 3 Final Chamber Sentinels (clear of finish shrine, boxes, and angled cover)
  const finalCandidates: Vec3Like[] =
    finalRoom.headingIn === '-z'
      ? [
          { x: fCx - 3.2, y: 0, z: fCz - 0.3 },
          { x: fCx + 3.2, y: 0, z: fCz - 0.3 },
          { x: fCx + fFlip * 0.6, y: 0, z: fCz + 2.4 },
        ]
      : [
          { x: fCx + (finalRoom.headingIn === '+x' ? 0.4 : -0.4), y: 0, z: fCz - 3.1 },
          { x: fCx + (finalRoom.headingIn === '+x' ? 0.4 : -0.4), y: 0, z: fCz + 3.1 },
          { x: fCx + (finalRoom.headingIn === '+x' ? -2.4 : 2.4), y: 0, z: fCz + fFlip * 0.6 },
        ];

  for (const raw of finalCandidates) {
    let pos = findSafeRoomSpawn(raw, finalRoom, b, enemySpawns, 0.52, 1.25);
    // Keep sentinels out of finish zone interior
    if (
      pos.x > finishZone.minX - 0.4 &&
      pos.x < finishZone.maxX + 0.4 &&
      pos.z > finishZone.minZ - 0.4 &&
      pos.z < finishZone.maxZ + 0.4
    ) {
      pos = findSafeRoomSpawn(
        { x: fCx, y: 0, z: fCz + (finalRoom.headingIn === '-z' ? 2.6 : 0) },
        finalRoom,
        b,
        enemySpawns,
        0.52,
        1.25,
      );
    }
    enemySpawns.push({
      position: pos,
      yaw: yawToward(pos, { x: entry.worldX, y: 0, z: entry.worldZ }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
  }

  // SNAP Ochre Finish Zone shrine (4 framing columns + animated beacon pulse)
  b.addVisualBox(finishZone.minX - 0.14, 0.005, finishZone.minZ - 0.14, finishZone.maxX + 0.14, 0.035, finishZone.minZ + 0.14, palette.ochre, false);
  b.addVisualBox(finishZone.minX - 0.14, 0.005, finishZone.maxZ - 0.14, finishZone.maxX + 0.14, 0.035, finishZone.maxZ + 0.14, palette.ochre, false);
  b.addVisualBox(finishZone.minX - 0.14, 0.005, finishZone.minZ, finishZone.minX + 0.14, 0.035, finishZone.maxZ, palette.ochre, false);
  b.addVisualBox(finishZone.maxX - 0.14, 0.005, finishZone.minZ, finishZone.maxX + 0.14, 0.035, finishZone.maxZ, palette.ochre, false);

  const colSize = 0.36;
  const colHeight = Math.min(3.5, finalRoom.height - 0.4);
  const colCoords: Array<[number, number]> = [
    [finishZone.minX - 0.12, finishZone.minZ - 0.12],
    [finishZone.maxX + 0.12, finishZone.minZ - 0.12],
    [finishZone.minX - 0.12, finishZone.maxZ + 0.12],
    [finishZone.maxX + 0.12, finishZone.maxZ + 0.12],
  ];
  for (const [cx, cz] of colCoords) {
    b.addBox(cx - colSize * 0.5, 0, cz - colSize * 0.5, cx + colSize * 0.5, colHeight, cz + colSize * 0.5, 'concrete', palette.ochre);
  }
  b.addVisualBox(finishZone.minX - 0.3, colHeight, finishZone.minZ - 0.3, finishZone.maxX + 0.3, colHeight + 0.24, finishZone.minZ + 0.1, palette.ochre);
  b.addVisualBox(finishZone.minX - 0.3, colHeight, finishZone.maxZ - 0.1, finishZone.maxX + 0.3, colHeight + 0.24, finishZone.maxZ + 0.3, palette.ochre);

  const padMaterial = new THREE.MeshBasicMaterial({
    color: OCHRE_HEX,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const padMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(finishZone.maxX - finishZone.minX, finishZone.maxZ - finishZone.minZ),
    padMaterial,
  );
  padMesh.rotation.x = -Math.PI * 0.5;
  padMesh.position.set(finishZone.center.x, 0.025, finishZone.center.z);
  padMesh.userData.disposeMaterial = true;
  b.group.add(padMesh);

  const beaconMaterial = new THREE.MeshBasicMaterial({
    color: OCHRE_HEX,
    transparent: true,
    opacity: 0.14,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const beaconMesh = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.4, 1.1), beaconMaterial);
  beaconMesh.position.set(finishZone.center.x, 1.25, finishZone.center.z);
  beaconMesh.userData.disposeMaterial = true;
  b.group.add(beaconMesh);

  const haloMaterial = new THREE.MeshBasicMaterial({
    color: OCHRE_UNLOCKED_HEX,
    transparent: true,
    opacity: 0.25,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const haloMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.8), haloMaterial);
  haloMesh.rotation.x = -Math.PI * 0.5;
  haloMesh.position.set(finishZone.center.x, 0.18, finishZone.center.z);
  haloMesh.userData.disposeMaterial = true;
  b.group.add(haloMesh);

  const beaconVisuals: KillhouseBeaconVisuals = {
    beaconMesh,
    beaconMaterial,
    padMesh,
    padMaterial,
    haloMesh,
    haloMaterial,
    baseBeaconY: 1.25,
  };
  b.group.userData.finishBeacon = beaconVisuals;

  const orbitCx = (bMinX + bMaxX) * 0.5;
  const orbitCz = (bMinZ + bMaxZ) * 0.5;
  const orbitRadius = Math.max(24, Math.hypot(bMaxX - bMinX, bMaxZ - bMinZ) * 0.55);

  return {
    group: b.group,
    boxes: b.boxes,
    ramps: b.ramps,
    obbs: b.obbs,
    jumpPads: [],
    playerSpawn,
    enemySpawns,
    startLine,
    finishZone,
    menuOrbitCenter: { x: orbitCx, y: 2.2, z: orbitCz },
    menuOrbitRadius: orbitRadius,
    seed,
  };
}

/**
 * Manages Killhouse run timing, target clearance tracking, finish unlocking, and beacon pulse visuals.
 */
export class KillhouseController {
  public timerSec = 0;
  public timerRunning = false;
  public targetsTotal = 0;
  public targetsRemaining = 0;
  public finishUnlocked = false;
  public completed = false;

  private startLine: StartLine | undefined;
  private finishZone: FinishZone | undefined;
  private beacon: KillhouseBeaconVisuals | undefined;
  private initialized = false;

  public reset(level: LevelGeometryData): void {
    this.timerSec = 0;
    this.timerRunning = false;
    this.targetsTotal = level.enemySpawns.length;
    this.targetsRemaining = level.enemySpawns.length;
    this.finishUnlocked = false;
    this.completed = false;
    this.startLine = level.startLine;
    this.finishZone = level.finishZone;
    const maybeBeacon = level.group.userData.finishBeacon as KillhouseBeaconVisuals | undefined;
    this.beacon = maybeBeacon;
    this.initialized = true;
    this.updateVisuals(0);
  }

  public update(dt: number, playerPos: Vec3Like, aliveTargets: number): void {
    if (!this.initialized || this.completed) return;

    this.targetsRemaining = Math.max(0, Math.floor(aliveTargets));

    if (!this.timerRunning && this.startLine) {
      const coord = this.startLine.axis === 'x' ? playerPos.x : playerPos.z;
      const crossed =
        this.startLine.direction === -1
          ? coord <= this.startLine.value
          : coord >= this.startLine.value;
      if (crossed) {
        this.timerRunning = true;
      }
    }

    if (this.timerRunning) {
      this.timerSec += Math.max(0, dt);
    }

    if (this.targetsTotal > 0 && this.targetsRemaining === 0) {
      this.finishUnlocked = true;
    }

    if (this.finishUnlocked && this.finishZone) {
      const fz = this.finishZone;
      const inside =
        playerPos.x >= fz.minX &&
        playerPos.x <= fz.maxX &&
        playerPos.z >= fz.minZ &&
        playerPos.z <= fz.maxZ &&
        playerPos.y >= fz.minY - 0.5 &&
        playerPos.y <= fz.maxY + 1.0;
      if (inside) {
        this.completed = true;
        this.timerRunning = false;
      }
    }
  }

  public updateVisuals(time: number): void {
    if (!this.beacon) return;
    const { beaconMesh, beaconMaterial, padMaterial, haloMesh, haloMaterial, baseBeaconY } =
      this.beacon;

    if (this.completed) {
      beaconMaterial.color.setHex(OCHRE_UNLOCKED_HEX);
      beaconMaterial.opacity = 0.08;
      padMaterial.opacity = 0.55;
      haloMaterial.opacity = 0.1;
      beaconMesh.scale.set(1, 0.2, 1);
      beaconMesh.position.y = 0.25;
      return;
    }

    if (this.finishUnlocked) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 5.2);
      const lift = Math.sin(time * 2.6) * 0.18;
      beaconMaterial.color.setHex(OCHRE_UNLOCKED_HEX);
      beaconMaterial.opacity = 0.22 + pulse * 0.22;
      padMaterial.color.setHex(OCHRE_UNLOCKED_HEX);
      padMaterial.opacity = 0.42 + pulse * 0.3;
      beaconMesh.scale.set(0.95 + pulse * 0.12, 1.0 + pulse * 0.28, 0.95 + pulse * 0.12);
      beaconMesh.position.y = baseBeaconY + lift + 0.15;
      beaconMesh.rotation.y = time * 0.9;

      const haloPhase = (time * 0.85) % 1;
      haloMesh.position.y = 0.08 + haloPhase * 2.8;
      haloMaterial.opacity = (1 - haloPhase) * 0.55;
      haloMesh.scale.setScalar(0.95 + haloPhase * 0.18);
    } else {
      const slowPulse = 0.5 + 0.5 * Math.sin(time * 1.8);
      beaconMaterial.color.setHex(OCHRE_HEX);
      beaconMaterial.opacity = 0.06 + slowPulse * 0.06;
      padMaterial.color.setHex(OCHRE_HEX);
      padMaterial.opacity = 0.14 + slowPulse * 0.08;
      beaconMesh.scale.set(0.75, 0.55, 0.75);
      beaconMesh.position.y = 0.7 + slowPulse * 0.08;
      beaconMesh.rotation.y = time * 0.22;

      haloMesh.position.y = 0.08;
      haloMaterial.opacity = 0.08;
      haloMesh.scale.setScalar(0.92);
    }
  }
}
