import * as THREE from 'three';
import { STEP_HEIGHT, getRampHeight } from '../engine/Physics';
import type {
  ColliderBox,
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
  | 'elevated_dais';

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
  return Math.atan2(-dx, -dz);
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

  return { group, boxes, ramps, addBox, addVisualBox, addRamp, addZWallWithDoor, addXWallWithDoor };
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

function isPointClearOfSolids(
  x: number,
  z: number,
  boxes: ColliderBox[],
  margin: number,
  baseY = 0,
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
  boxes: ColliderBox[],
  margin = 0.52,
): Vec3Like {
  if (isPointClearOfSolids(preferred.x, preferred.z, boxes, margin, preferred.y)) {
    return preferred;
  }

  // Stage 1: Initial 24 probes
  const radii = [0.45, 0.85, 1.3];
  for (const r of radii) {
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const nx = preferred.x + Math.cos(ang) * r;
      const nz = preferred.z + Math.sin(ang) * r;
      if (isPointClearOfSolids(nx, nz, boxes, margin, preferred.y)) {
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
      if (isPointClearOfSolids(nx, nz, boxes, margin, preferred.y)) {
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
      if (isPointClearOfSolids(nx, nz, boxes, tightMargin, preferred.y)) {
        return { x: nx, y: preferred.y, z: nz };
      }
    }
  }

  // Stage 4: Final iterative minimum-penetration XZ push-out so spawn never stays embedded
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
    const shift = rngRange(rng, -maxShift * 0.85, maxShift * 0.85);
    const cx = prevCx + shift;
    minX = cx - width * 0.5;
    maxX = cx + width * 0.5;
    maxZ = prev.minZ - WALL_THICKNESS;
    minZ = maxZ - depth;
  } else if (heading === '+x') {
    const maxShift = Math.max(0, (prev.maxZ - prev.minZ + depth) * 0.5 - minOverlap);
    const shift = rngRange(rng, -maxShift * 0.85, maxShift * 0.85);
    const cz = prevCz + shift;
    minZ = cz - depth * 0.5;
    maxZ = cz + depth * 0.5;
    minX = prev.maxX + WALL_THICKNESS;
    maxX = minX + width;
  } else {
    // '-x'
    const maxShift = Math.max(0, (prev.maxZ - prev.minZ + depth) * 0.5 - minOverlap);
    const shift = rngRange(rng, -maxShift * 0.85, maxShift * 0.85);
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

  let daisTopPos: Vec3Like | null = null;

  switch (room.archetype) {
    case 'breach_slabs': {
      const offX = rngRange(rng, -0.7, 0.7);
      const offZ = rngRange(rng, -0.7, 0.7);
      if (alongZ) {
        safeAddSlab(cx + offX, cz + offZ, 2.3, 0.5, 1.15);
        safeAddSlab(cx - sideFlip * (w * 0.27), cz - d * 0.18, 2.0, 0.5, 1.15);
        safeAddPillar(cx + sideFlip * (w * 0.29), cz + d * 0.08, 0.8, 0.8, 2.9);
      } else {
        safeAddSlab(cx + offX, cz + offZ, 0.5, 2.3, 1.15);
        safeAddSlab(cx + d * 0.15, cz - sideFlip * (d * 0.27), 0.5, 2.0, 1.15);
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
      if (rng() < 0.75) {
        safeAddSlab(cx + sideFlip * (w * 0.1), cz, 1.7, 0.45, 1.15);
      }
      break;
    }
    case 'split_baffle': {
      if (alongZ) {
        safeAddPillar(cx + sideFlip * 1.15, cz + rngRange(rng, -0.5, 0.5), 2.2, 0.55, 2.8);
        safeAddSlab(cx - sideFlip * (w * 0.24), cz - d * 0.18, 2.0, 0.5, 1.15);
      } else {
        safeAddPillar(cx + rngRange(rng, -0.5, 0.5), cz + sideFlip * 1.15, 0.55, 2.2, 2.8);
        safeAddSlab(cx + w * 0.16, cz - sideFlip * (d * 0.24), 0.5, 2.0, 1.15);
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
        safeAddSlab(cx - sideFlip * (w * 0.26), cz - d * 0.22, 1.8, 0.48, 1.15);
      } else {
        const winCz = cz + sideFlip * (d * 0.14);
        const winD = 2.6;
        if (isRectInsideRoomClear(cx - 0.4, winCz - winD * 0.5 - 0.5, cx + 0.4, winCz + winD * 0.5 + 0.5, room, 0.7)) {
          b.addBox(cx - 0.22, 0, winCz - winD * 0.5, cx + 0.22, 1.05, winCz + winD * 0.5, 'cover');
          b.addBox(cx - 0.22, 2.45, winCz - winD * 0.5, cx + 0.22, room.height, winCz + winD * 0.5, 'concrete');
          b.addBox(cx - 0.24, 0, winCz - winD * 0.5 - 0.45, cx + 0.24, room.height, winCz - winD * 0.5, 'slate');
          b.addBox(cx - 0.24, 0, winCz + winD * 0.5, cx + 0.24, room.height, winCz + winD * 0.5 + 0.45, 'slate');
        }
        safeAddSlab(cx + w * 0.2, cz - sideFlip * (d * 0.24), 0.48, 1.8, 1.15);
      }
      break;
    }
    case 'flank_alcoves': {
      // Side monolith lean fins + offset center peek slab
      if (alongZ) {
        safeAddPillar(room.minX + 1.55, cz + d * 0.1, 1.6, 0.5, 2.7);
        safeAddPillar(room.maxX - 1.55, cz - d * 0.1, 1.6, 0.5, 2.7);
        safeAddSlab(cx + rngRange(rng, -0.8, 0.8), cz, 1.9, 0.48, 1.15);
      } else {
        safeAddPillar(cx + w * 0.1, room.minZ + 1.55, 0.5, 1.6, 2.7);
        safeAddPillar(cx - w * 0.1, room.maxZ - 1.55, 0.5, 1.6, 2.7);
        safeAddSlab(cx, cz + rngRange(rng, -0.8, 0.8), 0.48, 1.9, 1.15);
      }
      break;
    }
    case 'elevated_dais': {
      // Raised tactical platform (0.30m step OR 0.60m platform with smooth ramp!)
      const useRamp = rng() < 0.65 && Math.min(w, d) >= 8.2;
      if (useRamp) {
        const platH = 0.6;
        const pw = 3.2;
        const pd = 3.2;
        const pCx = cx + sideFlip * Math.max(0, (w - 6.8) * 0.22);
        const pCz = cz;
        if (
          isRectInsideRoomClear(pCx - pw * 0.5, pCz - pd * 0.5, pCx + pw * 0.5, pCz + pd * 0.5, room, 0.8)
        ) {
          b.addBox(pCx - pw * 0.5, 0, pCz - pd * 0.5, pCx + pw * 0.5, platH, pCz + pd * 0.5, 'concrete');
          b.addVisualBox(pCx - pw * 0.5, platH - 0.01, pCz - pd * 0.5, pCx + pw * 0.5, platH + 0.02, pCz - pd * 0.5 + 0.14, palette.ochre, false);
          // Attach smooth ramp flush on the side facing entry or open center
          const rampRun = 1.9;
          if (alongZ && pCz + pd * 0.5 + rampRun < room.maxZ - 0.9) {
            b.addRamp({
              minX: pCx - 1.1,
              maxX: pCx + 1.1,
              minZ: pCz + pd * 0.5,
              maxZ: pCz + pd * 0.5 + rampRun,
              lowY: 0,
              highY: platH,
              direction: '-z',
            });
          } else if (room.headingIn === '+x' && pCx - pw * 0.5 - rampRun > room.minX + 0.9) {
            b.addRamp({
              minX: pCx - pw * 0.5 - rampRun,
              maxX: pCx - pw * 0.5,
              minZ: pCz - 1.1,
              maxZ: pCz + 1.1,
              lowY: 0,
              highY: platH,
              direction: '+x',
            });
          } else if (room.headingIn === '-x' && pCx + pw * 0.5 + rampRun < room.maxX - 0.9) {
            b.addRamp({
              minX: pCx + pw * 0.5,
              maxX: pCx + pw * 0.5 + rampRun,
              minZ: pCz - 1.1,
              maxZ: pCz + 1.1,
              lowY: 0,
              highY: platH,
              direction: '-x',
            });
          }
          // Low parapet on far edge of platform + flat perch position for sentinel
          addPeekSlab(b, palette, pCx, pCz - (alongZ ? 1.1 : 0), alongZ ? 1.8 : 0.42, alongZ ? 0.42 : 1.8, 1.0, platH);
          daisTopPos = { x: pCx, y: platH, z: pCz + (alongZ ? 0.55 : 0) };
        }
      } else {
        // Stepped 0.30m brutalist slab (<= STEP_HEIGHT) so player can sprint right across it
        const stepH = Math.min(0.3, STEP_HEIGHT - 0.01);
        const sw = Math.min(4.6, w * 0.45);
        const sd = Math.min(3.8, d * 0.36);
        b.addBox(cx - sw * 0.5, 0, cz - sd * 0.5, cx + sw * 0.5, stepH, cz + sd * 0.5, 'concrete');
        b.addVisualBox(cx - sw * 0.5, stepH - 0.02, cz - sd * 0.5, cx + sw * 0.5, stepH + 0.015, cz + sd * 0.5, palette.slate, false);
        addPeekSlab(b, palette, cx - sideFlip * 1.1, cz - sd * 0.25, 1.8, 0.45, 1.1, stepH);
      }
      safeAddPillar(cx - sideFlip * (w * 0.31), cz + (alongZ ? -d * 0.22 : 0), 0.78, 0.78, 2.8);
      break;
    }
  }

  // Secondary mixed cover accent to maximize room-to-room silhouette variety
  if (rng() < 0.65) {
    safeAddSlab(
      cx + (alongZ ? -sideFlip * (w * 0.22) : rngRange(rng, -w * 0.15, w * 0.15)),
      cz + (alongZ ? rngRange(rng, -d * 0.15, d * 0.15) : sideFlip * (d * 0.22)),
      alongZ ? 1.4 : 0.45,
      alongZ ? 0.45 : 1.4,
      1.15,
    );
  }

  // Place 2 sentinels in each combat chamber, clear of cover & ramp footprints
  const clampInRoom = (x: number, z: number, margin = 1.0): Vec3Like => ({
    x: Math.max(room.minX + margin, Math.min(room.maxX - margin, x)),
    y: 0,
    z: Math.max(room.minZ + margin, Math.min(room.maxZ - margin, z)),
  });

  const rawA: Vec3Like =
    daisTopPos !== null
      ? daisTopPos
      : clampInRoom(cx + sideFlip * (w * 0.24), cz - d * 0.24, 1.15);
  const rawB: Vec3Like = clampInRoom(cx - sideFlip * (w * 0.26), cz + (daisTopPos ? -d * 0.24 : d * 0.18), 1.15);

  const candidates = [rawA, rawB];
  for (let sIdx = 0; sIdx < candidates.length; sIdx++) {
    const raw = candidates[sIdx];
    let pos = raw.y > 0.1 ? raw : nudgeToClearSpot(raw, b.boxes, 0.52);
    if (pos.y < 0.1 && overlapsRamp(pos.x, pos.z, 0.6, b.ramps)) {
      pos = nudgeToClearSpot(clampInRoom(cx - sideFlip * 1.4, room.minZ + 1.4), b.boxes, 0.52);
    }
    // Enforce pairwise separation across already-placed sentinels
    if (
      enemySpawns.some((other) => Math.hypot(other.position.x - pos.x, other.position.z - pos.z) < 1.25)
    ) {
      const alt = clampInRoom(
        cx + (sIdx === 0 ? -1 : 1) * (w * 0.3),
        room.minZ + 1.6,
        1.0,
      );
      pos = nudgeToClearSpot(alt, b.boxes, 0.52);
    }
    const patrol =
      pos.y < 0.1 && rng() < 0.45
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

    // Check headroom clearance (blocking walls/pillars/cover above step height)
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
  const archetypes: CoverArchetype[] = [
    'breach_slabs',
    'pillar_gallery',
    'split_baffle',
    'window_wall',
    'flank_alcoves',
    'elevated_dais',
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

  // Pick at least one room in 2..5 to guarantee verticality (ramp dais or stepped platform)
  const guaranteedVerticalRoom = 1 + Math.floor(rng() * 4);

  // Build rooms 2..6 sequentially with guaranteed non-overlapping floorplans
  for (let idx = 1; idx < 6; idx++) {
    const prev = rooms[idx - 1];
    const isFinal = idx === 5;

    let headingOptions: Heading[];
    if (idx === 1) {
      headingOptions = ['-z'];
    } else if (prev.headingIn === '-z') {
      headingOptions = ['-z', '+x', '-x'];
    } else if (prev.headingIn === '+x') {
      headingOptions = ['-z', '+x'];
    } else {
      headingOptions = ['-z', '-x'];
    }

    const pickHeading = headingOptions[Math.floor(rng() * headingOptions.length)];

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
      : idx === guaranteedVerticalRoom
        ? 'elevated_dais'
        : archetypes[Math.floor(rng() * archetypes.length)];

    let candidate = buildCandidateRoom(idx, prev, pickHeading, width, depth, height, skylight, archetype, rng);

    // Fallback to straight North if double-turn ever gets close to an earlier room
    if (roomsOverlap(candidate.minX, candidate.minZ, candidate.maxX, candidate.maxZ, rooms.slice(0, idx))) {
      candidate = buildCandidateRoom(idx, prev, '-z', width, depth, height, skylight, archetype, rng);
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

  // Record room footprints for enclosure auditing / testing
  b.group.userData.rooms = rooms.map((r) => ({
    minX: r.minX,
    maxX: r.maxX,
    minZ: r.minZ,
    maxZ: r.maxZ,
    height: r.height,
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

  // Flanking final chamber cover slabs & pillars clear of finish zone
  const fFlip = rng() < 0.5 ? -1 : 1;
  if (finalRoom.headingIn === '-z') {
    addPeekSlab(b, palette, fCx - 3.1, fCz + 1.2, 2.2, 0.5, 1.15);
    addPeekSlab(b, palette, fCx + 3.1, fCz + 1.2, 2.2, 0.5, 1.15);
    addPillarWithCap(b, palette, fCx + fFlip * 2.1, fCz - 0.8, 0.8, 0.8, 2.85);
    b.addVisualBox(finishZone.minX - 1.0, 1.55, finalRoom.minZ + 0.02, finishZone.maxX + 1.0, 1.95, finalRoom.minZ + 0.1, palette.ochre, false);
  } else {
    const coverX = finalRoom.headingIn === '+x' ? fCx - 1.2 : fCx + 1.2;
    addPeekSlab(b, palette, coverX, fCz - 3.0, 0.5, 2.2, 1.15);
    addPeekSlab(b, palette, coverX, fCz + 3.0, 0.5, 2.2, 1.15);
    addPillarWithCap(b, palette, fCx + (finalRoom.headingIn === '+x' ? 0.6 : -0.6), fCz + fFlip * 2.0, 0.8, 0.8, 2.85);
    const wallX = finalRoom.headingIn === '+x' ? finalRoom.maxX - 0.1 : finalRoom.minX + 0.02;
    b.addVisualBox(wallX, 1.55, finishZone.minZ - 1.0, wallX + 0.08, 1.95, finishZone.maxZ + 1.0, palette.ochre, false);
  }

  // 3 Final Chamber Sentinels (clear of finish shrine & cover)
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
    let pos = nudgeToClearSpot(raw, b.boxes, 0.52);
    // Keep sentinels out of finish zone interior
    if (
      pos.x > finishZone.minX - 0.4 &&
      pos.x < finishZone.maxX + 0.4 &&
      pos.z > finishZone.minZ - 0.4 &&
      pos.z < finishZone.maxZ + 0.4
    ) {
      pos = nudgeToClearSpot({ x: fCx, y: 0, z: fCz + (finalRoom.headingIn === '-z' ? 2.6 : 0) }, b.boxes, 0.52);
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
