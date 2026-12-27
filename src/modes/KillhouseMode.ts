import * as THREE from 'three';
import type {
  ColliderBox,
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

const WALL_THICKNESS = 0.4;
const WALL_HEIGHT = 4.4;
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
      return palette.slate;
    case 'metal':
      return palette.slate;
    case 'cover':
      return palette.concrete;
    case 'concrete':
    default:
      return palette.concrete;
  }
}

interface LevelBuilder {
  group: THREE.Group;
  boxes: ColliderBox[];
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
  addZWallWithDoor: (
    xMin: number,
    xMax: number,
    zCenter: number,
    doorCenterX: number,
    doorWidth: number,
    doorHeight?: number,
    height?: number,
  ) => void;
  addXWallWithDoor: (
    zMin: number,
    zMax: number,
    xCenter: number,
    doorCenterZ: number,
    doorWidth: number,
    doorHeight?: number,
    height?: number,
  ) => void;
}

function createLevelBuilder(palette: MaterialPalette): LevelBuilder {
  const group = new THREE.Group();
  group.name = 'killhouse_level';
  const boxes: ColliderBox[] = [];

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

  const addZWallWithDoor = (
    xMin: number,
    xMax: number,
    zCenter: number,
    doorCenterX: number,
    doorWidth: number,
    doorHeight = DOOR_HEIGHT,
    height = WALL_HEIGHT,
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
    // Crisp dark slate doorway jamb frame trim (visual only, flush)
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
    doorHeight = DOOR_HEIGHT,
    height = WALL_HEIGHT,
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

  return { group, boxes, addBox, addVisualBox, addZWallWithDoor, addXWallWithDoor };
}

function addPillarWithCap(
  b: LevelBuilder,
  palette: MaterialPalette,
  cx: number,
  cz: number,
  sizeX: number,
  sizeZ: number,
  height = 2.85,
): void {
  const hx = sizeX * 0.5;
  const hz = sizeZ * 0.5;
  b.addBox(cx - hx, 0, cz - hz, cx + hx, height, cz + hz, 'cover');
  // Visual slate cap & base plinth for brutalist material contrast
  b.addVisualBox(cx - hx - 0.03, height, cz - hz - 0.03, cx + hx + 0.03, height + 0.09, cz + hz + 0.03, palette.slate);
  b.addVisualBox(cx - hx - 0.02, 0, cz - hz - 0.02, cx + hx + 0.02, 0.12, cz + hz + 0.02, palette.slate, false);
}

function addPeekSlab(
  b: LevelBuilder,
  palette: MaterialPalette,
  cx: number,
  cz: number,
  sizeX: number,
  sizeZ: number,
  height = 1.15,
): void {
  const hx = sizeX * 0.5;
  const hz = sizeZ * 0.5;
  b.addBox(cx - hx, 0, cz - hz, cx + hx, height, cz + hz, 'cover');
  // Crisp thin top slate coping
  b.addVisualBox(cx - hx - 0.02, height - 0.04, cz - hz - 0.02, cx + hx + 0.02, height + 0.04, cz + hz + 0.02, palette.slate);
}

function isPointClearOfSolids(
  x: number,
  z: number,
  boxes: ColliderBox[],
  margin: number,
): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    // Ignore floor and overhead ceiling slabs
    if (box.maxY <= 0.25 || box.minY >= 2.2) continue;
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

export function nudgeToClearSpot(
  preferred: Vec3Like,
  boxes: ColliderBox[],
  margin = 0.52,
): Vec3Like {
  if (isPointClearOfSolids(preferred.x, preferred.z, boxes, margin)) {
    return preferred;
  }

  // Stage 1: Initial 24 probes
  const radii = [0.45, 0.85, 1.3];
  for (const r of radii) {
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const nx = preferred.x + Math.cos(ang) * r;
      const nz = preferred.z + Math.sin(ang) * r;
      if (isPointClearOfSolids(nx, nz, boxes, margin)) {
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
      if (isPointClearOfSolids(nx, nz, boxes, margin)) {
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
      if (isPointClearOfSolids(nx, nz, boxes, tightMargin)) {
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
      if (box.maxY <= 0.25 || box.minY >= 2.2) continue;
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

/**
 * Generates the connected 6-module Zen-Brutalist CQB Killhouse course.
 * Safe to call in Node/Vitest (does not touch window or document).
 */
export function generateKillhouse(palette: MaterialPalette, seed = 1337): LevelGeometryData {
  const rng = createSeededRng(seed);
  const b = createLevelBuilder(palette);
  const enemySpawns: EnemySpawnPoint[] = [];

  // Continuous solid floor slab spanning the whole compound so zero module seams exist.
  b.addBox(-6.6, -FLOOR_THICKNESS, -46.2, 28.6, 0, 8.6, 'concrete', palette.floor, false);

  // Subtle architectural base datum strip along the perimeter exterior
  b.addVisualBox(-6.5, -0.05, -46.1, 28.5, 0.02, -45.75, palette.slate, false);

  // =========================================================================
  // MODULE 1: Start Staging Bay  x ∈ [-4.0, 4.0], z ∈ [0.0, 8.0]
  // =========================================================================
  b.addBox(-4.4, 0, 0.0, -4.0, WALL_HEIGHT, 8.4, 'concrete'); // West wall
  b.addBox(4.0, 0, 0.0, 4.4, WALL_HEIGHT, 8.4, 'concrete'); // East wall
  b.addBox(-4.4, 0, 8.0, 4.4, WALL_HEIGHT, 8.4, 'concrete'); // South back wall

  // Overhead skylight aperture (two side ceiling bands + center framing beams)
  b.addBox(-4.4, WALL_HEIGHT, 0.0, -1.8, WALL_HEIGHT + CEILING_THICKNESS, 8.4, 'concrete');
  b.addBox(1.8, WALL_HEIGHT, 0.0, 4.4, WALL_HEIGHT + CEILING_THICKNESS, 8.4, 'concrete');
  b.addBox(-1.8, WALL_HEIGHT, 0.0, 1.8, WALL_HEIGHT + CEILING_THICKNESS, 1.6, 'concrete');
  b.addBox(-1.8, WALL_HEIGHT, 6.4, 1.8, WALL_HEIGHT + CEILING_THICKNESS, 8.4, 'concrete');
  // Subtle overhead louver beam
  b.addVisualBox(-1.8, WALL_HEIGHT - 0.12, 3.85, 1.8, WALL_HEIGHT + 0.18, 4.15, palette.slate);

  // Subtle SNAP Ochre starting threshold strip & floor sightline runner
  b.addVisualBox(-0.18, 0.004, -0.35, 0.18, 0.016, 4.6, palette.ochre, false);
  b.addVisualBox(-1.45, 0.005, -0.42, 1.45, 0.018, -0.28, palette.ochre, false);
  // Subtle flanking architectural pilasters on the staging bay back wall
  b.addVisualBox(-3.1, 0, 7.75, -2.5, WALL_HEIGHT, 8.0, palette.slate);
  b.addVisualBox(2.5, 0, 7.75, 3.1, WALL_HEIGHT, 8.0, palette.slate);

  // Doorway 1 (z = -0.2, center x = 0, wide 3.0m x 3.2m opening)
  b.addZWallWithDoor(-5.4, 5.4, -0.2, 0.0, 3.0, DOOR_HEIGHT);

  const playerSpawn = { position: { x: 0, y: 0, z: 5.2 }, yaw: 0 };
  const startLine: StartLine = { axis: 'z', value: -0.35, direction: -1 };

  // =========================================================================
  // MODULE 2: Breaching Room  x ∈ [-5.0, 5.0], z ∈ [-10.0, -0.4]
  // =========================================================================
  b.addBox(-5.4, 0, -10.0, -5.0, WALL_HEIGHT, -0.4, 'concrete'); // West wall
  b.addBox(5.0, 0, -10.0, 5.4, WALL_HEIGHT, -0.4, 'concrete'); // East wall

  // Skylight ceiling with twin dramatic sunlight slits
  b.addBox(-5.4, WALL_HEIGHT, -10.0, -3.2, WALL_HEIGHT + CEILING_THICKNESS, -0.4, 'concrete');
  b.addBox(3.2, WALL_HEIGHT, -10.0, 5.4, WALL_HEIGHT + CEILING_THICKNESS, -0.4, 'concrete');
  b.addBox(-3.2, WALL_HEIGHT, -5.6, 3.2, WALL_HEIGHT + CEILING_THICKNESS, -4.2, 'concrete');
  b.addVisualBox(-3.2, WALL_HEIGHT - 0.14, -7.8, 3.2, WALL_HEIGHT + 0.12, -7.5, palette.slate);
  b.addVisualBox(-3.2, WALL_HEIGHT - 0.14, -2.5, 3.2, WALL_HEIGHT + 0.12, -2.2, palette.slate);

  const m2Bias = rng() < 0.5 ? -1 : 1;
  const m2CenterShift = (rng() - 0.5) * 0.8;
  // Central breach waist-high peek slab
  addPeekSlab(b, palette, m2CenterShift, -4.6, 2.3, 0.5, 1.15);
  // Secondary flanking cover on opposite side from breach sentinel
  addPeekSlab(b, palette, -m2Bias * 2.95, -7.5, 2.0, 0.5, 1.15);
  // Tall lean accent pillar on the other flank for vertical framing
  addPillarWithCap(b, palette, m2Bias * 3.25, -6.2, 0.75, 0.75, 2.9);

  // Module 2 Sentinels (2)
  {
    const s1 = nudgeToClearSpot({ x: m2CenterShift, y: 0, z: -5.75 }, b.boxes);
    enemySpawns.push({
      position: s1,
      yaw: yawToward(s1, { x: 0, y: 0, z: -0.2 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
    const s2 = nudgeToClearSpot({ x: -m2Bias * 2.95, y: 0, z: -8.6 }, b.boxes);
    enemySpawns.push({
      position: s2,
      yaw: yawToward(s2, { x: 0, y: 0, z: -2.0 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
  }

  // Doorway 2 (z = -10.2, width 2.8m, slight seeded shift)
  const d2CenterX = (rng() - 0.5) * 1.6;
  b.addZWallWithDoor(-6.4, 6.4, -10.2, d2CenterX, 2.8, DOOR_HEIGHT);

  // =========================================================================
  // MODULE 3: Pillar Gallery  x ∈ [-6.0, 6.0], z ∈ [-22.0, -10.4]
  // =========================================================================
  b.addBox(-6.4, 0, -22.0, -6.0, WALL_HEIGHT, -10.4, 'concrete');
  b.addBox(6.0, 0, -22.0, 6.4, WALL_HEIGHT, -10.4, 'concrete');

  // Coffered skylight atrium down center of gallery
  b.addBox(-6.4, WALL_HEIGHT, -22.0, -2.5, WALL_HEIGHT + CEILING_THICKNESS, -10.4, 'concrete');
  b.addBox(2.5, WALL_HEIGHT, -22.0, 6.4, WALL_HEIGHT + CEILING_THICKNESS, -10.4, 'concrete');
  for (const bz of [-12.6, -15.6, -18.6, -21.0]) {
    b.addVisualBox(-2.5, WALL_HEIGHT - 0.16, bz - 0.18, 2.5, WALL_HEIGHT + 0.18, bz + 0.18, palette.concrete);
  }

  // Twin rows of tall brutalist lean pillars flanking a wide 4.2m central lane
  const pillarJitter = (rng() - 0.5) * 0.6;
  addPillarWithCap(b, palette, -2.6, -14.0 + pillarJitter, 0.85, 0.85, 2.95);
  addPillarWithCap(b, palette, 2.6, -14.0 - pillarJitter, 0.85, 0.85, 2.95);
  addPillarWithCap(b, palette, -2.6, -18.5 - pillarJitter * 0.5, 0.85, 0.85, 2.95);
  addPillarWithCap(b, palette, 2.6, -18.5 + pillarJitter * 0.5, 0.85, 0.85, 2.95);

  // Subtle waist-high outer flank peek slabs
  const m3Side = rng() < 0.5 ? -1 : 1;
  addPeekSlab(b, palette, -4.45, -16.1, 1.8, 0.45, 1.15);
  addPeekSlab(b, palette, 4.45, -16.9, 1.8, 0.45, 1.15);

  // Module 3 Sentinels (2) — crisp Q/E pillar lean peeks
  {
    const s3 = nudgeToClearSpot({ x: m3Side * 2.6, y: 0, z: -15.35 - m3Side * pillarJitter }, b.boxes);
    enemySpawns.push({
      position: s3,
      yaw: yawToward(s3, { x: d2CenterX, y: 0, z: -10.5 }),
      archetype: 'sentinel',
    });
    const s4 = nudgeToClearSpot({ x: -m3Side * 3.85, y: 0, z: -19.7 }, b.boxes);
    enemySpawns.push({
      position: s4,
      yaw: yawToward(s4, { x: 0, y: 0, z: -14.0 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
  }

  // Doorway 3 (z = -22.2, width 2.8m)
  const d3CenterX = (rng() - 0.5) * 1.2;
  b.addZWallWithDoor(-6.4, 6.4, -22.2, d3CenterX, 2.8, DOOR_HEIGHT);

  // =========================================================================
  // MODULE 4: Split-Cover Chokepoint  x ∈ [-4.5, 4.5], z ∈ [-33.0, -22.4]
  // =========================================================================
  b.addBox(-4.9, 0, -33.0, -4.5, WALL_HEIGHT, -22.4, 'concrete');
  b.addBox(4.5, 0, -33.0, 4.9, WALL_HEIGHT, -22.4, 'concrete');

  // High side clerestory skylight slashing sharply across the split baffles
  const m4Flip = rng() < 0.5 ? 1 : -1;
  if (m4Flip > 0) {
    b.addBox(-4.9, WALL_HEIGHT, -33.0, 1.0, WALL_HEIGHT + CEILING_THICKNESS, -22.4, 'concrete');
    b.addBox(3.4, WALL_HEIGHT, -33.0, 4.9, WALL_HEIGHT + CEILING_THICKNESS, -22.4, 'concrete');
  } else {
    b.addBox(-4.9, WALL_HEIGHT, -33.0, -3.4, WALL_HEIGHT + CEILING_THICKNESS, -22.4, 'concrete');
    b.addBox(-1.0, WALL_HEIGHT, -33.0, 4.9, WALL_HEIGHT + CEILING_THICKNESS, -22.4, 'concrete');
  }
  b.addVisualBox(-4.5, WALL_HEIGHT - 0.14, -27.8, 4.5, WALL_HEIGHT + 0.14, -27.45, palette.slate);

  // Near tall monolith baffle (leaving >= 2.8m clear lane on opposite side)
  addPillarWithCap(b, palette, m4Flip * 2.55, -25.8, 2.5, 0.55, 2.8);
  // Mid waist-high peek slab on opposite flank
  addPeekSlab(b, palette, -m4Flip * 2.2, -28.9, 2.4, 0.5, 1.15);
  // Subtle ochre tactical sightline chevron bar along floor floor-edge
  b.addVisualBox(-0.14, 0.005, -33.3, 0.14, 0.015, -30.5, palette.ochre, false);

  // Module 4 Sentinels (2)
  {
    const s5 = nudgeToClearSpot({ x: -m4Flip * 2.2, y: 0, z: -29.95 }, b.boxes);
    enemySpawns.push({
      position: s5,
      yaw: yawToward(s5, { x: m4Flip * 0.5, y: 0, z: -23.0 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
    const s6 = nudgeToClearSpot({ x: m4Flip * 2.4, y: 0, z: -31.55 }, b.boxes);
    enemySpawns.push({
      position: s6,
      yaw: yawToward(s6, { x: 0, y: 0, z: -26.5 }),
      archetype: 'sentinel',
    });
  }

  // Doorway 4 (z = -33.2, wide 3.0m)
  b.addZWallWithDoor(-4.9, 13.9, -33.2, 0.0, 3.0, DOOR_HEIGHT);

  // =========================================================================
  // MODULE 5: L-Turn Sightline  x ∈ [-4.5, 13.5], z ∈ [-42.4, -33.4]
  // =========================================================================
  b.addBox(-4.9, 0, -42.8, -4.5, WALL_HEIGHT, -33.4, 'concrete'); // West wall
  b.addBox(-4.9, 0, -42.8, 13.9, WALL_HEIGHT, -42.4, 'concrete'); // North long wall

  // Linear E-W skylight guiding the player's eye naturally toward Doorway 5
  b.addBox(-4.9, WALL_HEIGHT, -42.8, 13.9, WALL_HEIGHT + CEILING_THICKNESS, -39.6, 'concrete');
  b.addBox(-4.9, WALL_HEIGHT, -36.4, 13.9, WALL_HEIGHT + CEILING_THICKNESS, -33.2, 'concrete');
  for (const bx of [0.2, 4.2, 8.2, 11.8]) {
    b.addVisualBox(bx - 0.16, WALL_HEIGHT - 0.15, -39.6, bx + 0.16, WALL_HEIGHT + 0.15, -36.4, palette.concrete);
  }

  // Monumental corner pivot pillar with wide clearance all around
  addPillarWithCap(b, palette, 2.7, -36.4, 0.9, 0.9, 2.95);
  // Mid-corridor low peek slab framing the deep right-hand sightline
  const m5SlabX = 8.4 + (rng() - 0.5) * 1.2;
  addPeekSlab(b, palette, m5SlabX, -38.9, 0.5, 2.3, 1.15);
  // Far wall secondary vertical fin for clean depth separation
  b.addVisualBox(12.2, 0, -42.4, 12.6, WALL_HEIGHT, -41.7, palette.slate);
  // Subtle ochre guiding floor stripe leading into Doorway 5
  b.addVisualBox(4.0, 0.005, -38.05, 13.8, 0.016, -37.75, palette.ochre, false);

  // Module 5 Sentinels (2)
  {
    const s7 = nudgeToClearSpot({ x: -1.9, y: 0, z: -40.2 }, b.boxes);
    enemySpawns.push({
      position: s7,
      yaw: yawToward(s7, { x: 0, y: 0, z: -33.4 }),
      archetype: 'sentinel',
    });
    const s8 = nudgeToClearSpot({ x: m5SlabX + 1.25, y: 0, z: -38.9 }, b.boxes);
    enemySpawns.push({
      position: s8,
      yaw: yawToward(s8, { x: 1.5, y: 0, z: -38.2 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
  }

  // Doorway 5 (x = 13.7, centered at z = -37.9, wide 3.2m x 3.2m)
  b.addXWallWithDoor(-45.8, -30.0, 13.7, -37.9, 3.2, DOOR_HEIGHT);

  // =========================================================================
  // MODULE 6: Final Clearing Chamber & SNAP Ochre Finish Zone
  //           x ∈ [13.9, 27.9], z ∈ [-45.4, -30.4]
  // =========================================================================
  b.addBox(13.9, 0, -45.8, 28.3, WALL_HEIGHT, -45.4, 'concrete'); // North wall
  b.addBox(13.9, 0, -30.4, 28.3, WALL_HEIGHT, -30.0, 'concrete'); // South wall
  b.addBox(27.9, 0, -45.8, 28.3, WALL_HEIGHT, -30.0, 'concrete'); // East wall

  // Grand skylight atrium illuminating the clearing chamber & ochre shrine
  b.addBox(13.9, WALL_HEIGHT, -45.8, 28.3, WALL_HEIGHT + CEILING_THICKNESS, -42.2, 'concrete');
  b.addBox(13.9, WALL_HEIGHT, -33.6, 28.3, WALL_HEIGHT + CEILING_THICKNESS, -30.0, 'concrete');
  b.addBox(13.9, WALL_HEIGHT, -42.2, 16.8, WALL_HEIGHT + CEILING_THICKNESS, -33.6, 'concrete');
  b.addBox(25.4, WALL_HEIGHT, -42.2, 28.3, WALL_HEIGHT + CEILING_THICKNESS, -33.6, 'concrete');
  // Floating central concrete sun-baffle crossbars
  b.addVisualBox(20.6, WALL_HEIGHT - 0.14, -42.2, 21.0, WALL_HEIGHT + 0.16, -33.6, palette.slate);

  // Symmetrical flanking waist-high peek slabs & tall lean pillars
  addPeekSlab(b, palette, 18.6, -42.0, 0.5, 2.4, 1.15);
  addPeekSlab(b, palette, 18.6, -33.8, 0.5, 2.4, 1.15);
  addPillarWithCap(b, palette, 17.5, -39.9, 0.78, 0.78, 2.85);
  addPillarWithCap(b, palette, 17.5, -35.9, 0.78, 0.78, 2.85);

  // Slight seeded variation on anchor sentinel side
  const finalAnchorZOffset = (rng() - 0.5) * 1.1;

  // Module 6 Sentinels (3) -> Total across Killhouse: 11 Sentinels
  {
    const s9 = nudgeToClearSpot({ x: 20.1, y: 0, z: -42.2 }, b.boxes);
    enemySpawns.push({
      position: s9,
      yaw: yawToward(s9, { x: 14.5, y: 0, z: -38.5 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
    const s10 = nudgeToClearSpot({ x: 20.1, y: 0, z: -33.6 }, b.boxes);
    enemySpawns.push({
      position: s10,
      yaw: yawToward(s10, { x: 14.5, y: 0, z: -37.3 }),
      archetype: 'sentinel',
      coverHeight: 1.15,
    });
    const s11 = nudgeToClearSpot({ x: 22.7, y: 0, z: -37.9 + finalAnchorZOffset }, b.boxes);
    enemySpawns.push({
      position: s11,
      yaw: yawToward(s11, { x: 13.9, y: 0, z: -37.9 }),
      archetype: 'sentinel',
    });
  }

  // SNAP Ochre Finish Zone shrine (framed by 4 ochre columns + animated beacon pulse)
  const finishZone: FinishZone = {
    minX: 23.8,
    minY: 0.0,
    minZ: -39.9,
    maxX: 26.8,
    maxY: 2.8,
    maxZ: -35.9,
    center: { x: 25.3, y: 0.0, z: -37.9 },
  };

  // Subtle ochre floor frame collar
  b.addVisualBox(finishZone.minX - 0.14, 0.005, finishZone.minZ - 0.14, finishZone.maxX + 0.14, 0.035, finishZone.minZ + 0.14, palette.ochre, false);
  b.addVisualBox(finishZone.minX - 0.14, 0.005, finishZone.maxZ - 0.14, finishZone.maxX + 0.14, 0.035, finishZone.maxZ + 0.14, palette.ochre, false);
  b.addVisualBox(finishZone.minX - 0.14, 0.005, finishZone.minZ, finishZone.minX + 0.14, 0.035, finishZone.maxZ, palette.ochre, false);
  b.addVisualBox(finishZone.maxX - 0.14, 0.005, finishZone.minZ, finishZone.maxX + 0.14, 0.035, finishZone.maxZ, palette.ochre, false);

  // 4 SNAP Ochre concrete columns framing the Finish Zone (outside trigger interior so clean sprint-in)
  const colSize = 0.36;
  const colHeight = 3.6;
  const colCoords: Array<[number, number]> = [
    [finishZone.minX - 0.12, finishZone.minZ - 0.12],
    [finishZone.maxX + 0.12, finishZone.minZ - 0.12],
    [finishZone.minX - 0.12, finishZone.maxZ + 0.12],
    [finishZone.maxX + 0.12, finishZone.maxZ + 0.12],
  ];
  for (const [cx, cz] of colCoords) {
    b.addBox(
      cx - colSize * 0.5,
      0,
      cz - colSize * 0.5,
      cx + colSize * 0.5,
      colHeight,
      cz + colSize * 0.5,
      'concrete',
      palette.ochre,
    );
  }
  // Overhead ochre shrine lintel beam framing the finish volume
  b.addVisualBox(finishZone.minX - 0.3, colHeight, finishZone.minZ - 0.3, finishZone.maxX + 0.3, colHeight + 0.24, finishZone.minZ + 0.1, palette.ochre);
  b.addVisualBox(finishZone.minX - 0.3, colHeight, finishZone.maxZ - 0.1, finishZone.maxX + 0.3, colHeight + 0.24, finishZone.maxZ + 0.3, palette.ochre);

  // Animated Finish Zone pad + vertical beacon column + floating halo ring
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
  const haloMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 3.8), haloMaterial);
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

  // Back wall SNAP Ochre architectural horizon bar for unmistakable climax landmark
  b.addVisualBox(27.82, 1.55, -40.8, 27.9, 1.95, -35.0, palette.ochre, false);

  return {
    group: b.group,
    boxes: b.boxes,
    ramps: [],
    jumpPads: [],
    playerSpawn,
    enemySpawns,
    startLine,
    finishZone,
    menuOrbitCenter: { x: 8.5, y: 2.2, z: -22.0 },
    menuOrbitRadius: 30.0,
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

    // Auto-start timer when player crosses startLine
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

    // Unlock finish shrine as soon as all targets are eliminated
    if (this.targetsTotal > 0 && this.targetsRemaining === 0) {
      this.finishUnlocked = true;
    }

    // Complete run when standing inside unlocked finish zone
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

  /** Animates the ochre finish beacon gently while locked, strongly pulsing when unlocked. */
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
