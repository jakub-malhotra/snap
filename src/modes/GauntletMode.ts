import * as THREE from 'three';
import type {
  ColliderBox,
  ColliderRamp,
  EnemySpawnPoint,
  JumpPad,
  LevelGeometryData,
  MaterialPalette,
  Vec3Like,
} from '../engine/types';

export interface GauntletWaveCallbacks {
  onSpawnWave: (spawns: EnemySpawnPoint[]) => void;
  onWaveClear?: (wave: number) => void;
  onHealPlayer?: () => void;
}

const ARENA_HALF = 24.0;
const WALL_THICKNESS = 0.8;
const WALL_HEIGHT = 9.0;
const MEZZ_Y = 4.0;
const MEZZ_THICKNESS = 0.42;
const WAVE_BREATH_DURATION = 2.5;
const MAX_WAVE_ENEMIES = 20;
const MIN_SPAWN_DISTANCE = 14.0;
export const GAUNTLET_SPAWN_GRACE_SEC = 1.8;

function yawToward(from: Vec3Like, to: Vec3Like): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return Math.atan2(-dx, -dz);
}

/** Builds a solid closed brutalist ramp wedge mesh matching `ColliderRamp` elevation exactly. */
function createRampMesh(ramp: ColliderRamp, material: THREE.Material): THREE.Mesh {
  const { minX, maxX, minZ, maxZ, lowY, highY, direction } = ramp;

  // Determine Y at each of the 4 XZ corners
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

  // Corners on top (0..3) and bottom (4..7)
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

  // Top sloped quad (CCW viewed from above +Y)
  pushTri(p00t, p01t, p11t);
  pushTri(p00t, p11t, p10t);

  // Bottom face (CCW viewed from below -Y)
  pushTri(p00b, p10b, p11b);
  pushTri(p00b, p11b, p01b);

  // North side (-Z face: minZ)
  pushTri(p00b, p00t, p10t);
  pushTri(p00b, p10t, p10b);

  // South side (+Z face: maxZ)
  pushTri(p11b, p11t, p01t);
  pushTri(p11b, p01t, p01b);

  // West side (-X face: minX)
  pushTri(p01b, p01t, p00t);
  pushTri(p01b, p00t, p00b);

  // East side (+X face: maxX)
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

/**
 * Generates the 48m x 48m multi-level minimalist brutalist Gauntlet arena.
 * Features a sunlit monolith courtyard, 4 wide concrete ramps, 4.0m elevated perimeter mezzanine,
 * 4 corner shader jump pads, and 16 balanced flank/marksman spawn points.
 */
export function generateGauntletArena(palette: MaterialPalette): LevelGeometryData {
  const group = new THREE.Group();
  group.name = 'gauntlet_arena';

  const boxes: ColliderBox[] = [];
  const ramps: ColliderRamp[] = [];
  const jumpPads: JumpPad[] = [];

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
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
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
    return addVisualBox(
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      material ?? (tag === 'slate' || tag === 'metal' ? palette.slate : palette.concrete),
      castShadow,
    );
  };

  // =========================================================================
  // 1. Main Courtyard Floor (48m x 48m centered at 0, 0, 0)
  // =========================================================================
  addBox(-ARENA_HALF - 0.5, -0.5, -ARENA_HALF - 0.5, ARENA_HALF + 0.5, 0, ARENA_HALF + 0.5, 'concrete', palette.floor, false);

  // Signature minimalist ochre courtyard datum lines & center square inlay
  addVisualBox(-3.0, 0.005, -3.0, 3.0, 0.015, -2.8, palette.ochre, false);
  addVisualBox(-3.0, 0.005, 2.8, 3.0, 0.015, 3.0, palette.ochre, false);
  addVisualBox(-3.0, 0.005, -2.8, -2.8, 0.015, 2.8, palette.ochre, false);
  addVisualBox(2.8, 0.005, -2.8, 3.0, 0.015, 2.8, palette.ochre, false);

  // Subtle floor sprint guide lines linking center toward the 4 corner jump pads
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addVisualBox(sx * 12.8 - 1.9, 0.005, sz * 12.8 - 1.9, sx * 12.8 + 1.9, 0.012, sz * 12.8 + 1.9, palette.slate, false);
    }
  }

  // =========================================================================
  // 2. Tall Perimeter Sunlit Brutalist Walls (player/enemy containment)
  // =========================================================================
  addBox(-ARENA_HALF - WALL_THICKNESS, 0, -ARENA_HALF - WALL_THICKNESS, ARENA_HALF + WALL_THICKNESS, WALL_HEIGHT, -ARENA_HALF, 'concrete'); // North
  addBox(-ARENA_HALF - WALL_THICKNESS, 0, ARENA_HALF, ARENA_HALF + WALL_THICKNESS, WALL_HEIGHT, ARENA_HALF + WALL_THICKNESS, 'concrete'); // South
  addBox(-ARENA_HALF - WALL_THICKNESS, 0, -ARENA_HALF, -ARENA_HALF, WALL_HEIGHT, ARENA_HALF, 'concrete'); // West
  addBox(ARENA_HALF, 0, -ARENA_HALF, ARENA_HALF + WALL_THICKNESS, WALL_HEIGHT, ARENA_HALF, 'concrete'); // East

  // Thin continuous ochre horizon band flush along the walls at mezzanine height + crisp slate coping
  addVisualBox(-ARENA_HALF, MEZZ_Y + 0.02, -ARENA_HALF + 0.02, ARENA_HALF, MEZZ_Y + 0.24, -ARENA_HALF + 0.08, palette.ochre, false);
  addVisualBox(-ARENA_HALF, MEZZ_Y + 0.02, ARENA_HALF - 0.08, ARENA_HALF, MEZZ_Y + 0.24, ARENA_HALF - 0.02, palette.ochre, false);
  addVisualBox(-ARENA_HALF + 0.02, MEZZ_Y + 0.02, -ARENA_HALF, -ARENA_HALF + 0.08, MEZZ_Y + 0.24, ARENA_HALF, palette.ochre, false);
  addVisualBox(ARENA_HALF - 0.08, MEZZ_Y + 0.02, -ARENA_HALF, ARENA_HALF - 0.02, MEZZ_Y + 0.24, ARENA_HALF, palette.ochre, false);

  // Wall top slate coping cap
  addVisualBox(-ARENA_HALF - WALL_THICKNESS, WALL_HEIGHT, -ARENA_HALF - WALL_THICKNESS, ARENA_HALF + WALL_THICKNESS, WALL_HEIGHT + 0.25, -ARENA_HALF + 0.1, palette.slate);
  addVisualBox(-ARENA_HALF - WALL_THICKNESS, WALL_HEIGHT, ARENA_HALF - 0.1, ARENA_HALF + WALL_THICKNESS, WALL_HEIGHT + 0.25, ARENA_HALF + WALL_THICKNESS, palette.slate);
  addVisualBox(-ARENA_HALF - WALL_THICKNESS, WALL_HEIGHT, -ARENA_HALF, -ARENA_HALF + 0.1, WALL_HEIGHT + 0.25, ARENA_HALF, palette.slate);
  addVisualBox(ARENA_HALF - 0.1, WALL_HEIGHT, -ARENA_HALF, ARENA_HALF + WALL_THICKNESS, WALL_HEIGHT + 0.25, ARENA_HALF, palette.slate);

  // Architectural buttress pilasters along perimeter walls for rich angled sun shadows
  for (const offset of [-14, -6, 6, 14]) {
    addVisualBox(offset - 0.45, 0, -ARENA_HALF, offset + 0.45, WALL_HEIGHT, -ARENA_HALF + 0.45, palette.concrete);
    addVisualBox(offset - 0.45, 0, ARENA_HALF - 0.45, offset + 0.45, WALL_HEIGHT, ARENA_HALF, palette.concrete);
    addVisualBox(-ARENA_HALF, 0, offset - 0.45, -ARENA_HALF + 0.45, WALL_HEIGHT, offset + 0.45, palette.concrete);
    addVisualBox(ARENA_HALF - 0.45, 0, offset - 0.45, ARENA_HALF, WALL_HEIGHT, offset + 0.45, palette.concrete);
  }

  // =========================================================================
  // 3. Elevated 4.0m Perimeter Mezzanine Deck & Corner Platforms
  // =========================================================================
  const deckMinY = MEZZ_Y - MEZZ_THICKNESS;
  // 4 generous corner decks (8m x 8m: ±16..±24)
  addBox(-24, deckMinY, -24, -16, MEZZ_Y, -16, 'concrete'); // NW
  addBox(16, deckMinY, -24, 24, MEZZ_Y, -16, 'concrete'); // NE
  addBox(16, deckMinY, 16, 24, MEZZ_Y, 24, 'concrete'); // SE
  addBox(-24, deckMinY, 16, -16, MEZZ_Y, 24, 'concrete'); // SW

  // 4 connecting side walkways (4.5m deep: ±19.5..±24)
  addBox(-16, deckMinY, -24, 16, MEZZ_Y, -19.5, 'concrete'); // North
  addBox(-16, deckMinY, 19.5, 16, MEZZ_Y, 24, 'concrete'); // South
  addBox(-24, deckMinY, -16, -19.5, MEZZ_Y, 16, 'concrete'); // West
  addBox(19.5, deckMinY, -16, 24, MEZZ_Y, 16, 'concrete'); // East

  // Underside structural support columns flanking the walkways (leaves all flank spawn lanes wide open)
  const colPositions: Array<[number, number]> = [
    [-16.45, -16.45],
    [16.45, -16.45],
    [16.45, 16.45],
    [-16.45, 16.45],
    [-5.2, -19.95],
    [5.2, -19.95],
    [-5.2, 19.95],
    [5.2, 19.95],
    [-19.95, -5.2],
    [-19.95, 5.2],
    [19.95, -5.2],
    [19.95, 5.2],
  ];
  for (const [cx, cz] of colPositions) {
    addBox(cx - 0.42, 0, cz - 0.42, cx + 0.42, deckMinY, cz + 0.42, 'slate');
  }

  // Minimalist brutalist waist-high shooting parapets along mezzanine walkways (wide sightline gaps)
  addBox(-4.2, MEZZ_Y, -19.9, 4.2, MEZZ_Y + 0.95, -19.5, 'cover'); // North center parapet
  addBox(-4.2, MEZZ_Y, 19.5, 4.2, MEZZ_Y + 0.95, 19.9, 'cover'); // South center parapet
  addBox(-19.9, MEZZ_Y, -4.2, -19.5, MEZZ_Y + 0.95, 4.2, 'cover'); // West center parapet
  addBox(19.5, MEZZ_Y, -4.2, 19.9, MEZZ_Y + 0.95, 4.2, 'cover'); // East center parapet

  // Minimalist overhead brutalist pergola frames along outer walls above corner decks (keeps ramps & perches clear)
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const innerX = sx * 16.45;
      const outerX = sx * 23.6;
      const beamZ = sz * 23.35;
      addVisualBox(innerX - 0.3, MEZZ_Y, beamZ - 0.3, innerX + 0.3, MEZZ_Y + 3.4, beamZ + 0.3, palette.concrete);
      addVisualBox(Math.min(outerX, innerX) - 0.3, MEZZ_Y + 3.0, beamZ - 0.32, Math.max(outerX, innerX) + 0.3, MEZZ_Y + 3.4, beamZ + 0.32, palette.concrete);
      addVisualBox(innerX - 0.32, MEZZ_Y + 3.4, beamZ - 0.32, innerX + 0.32, MEZZ_Y + 3.52, beamZ + 0.32, palette.ochre, false);
    }
  }

  // =========================================================================
  // 4. 4 Wide Smooth Concrete Ramps (Pinwheel rotational symmetry)
  //    Rise 4.0m / Run 11.0m (~20° slope), Width 3.5m — flush into corner decks
  // =========================================================================
  const rampDefs: ColliderRamp[] = [
    // NW Ramp: climbs -X onto NW corner deck (x = -16)
    { minX: -16.0, maxX: -5.0, minZ: -19.5, maxZ: -16.0, lowY: 0, highY: MEZZ_Y, direction: '-x' },
    // NE Ramp: climbs -Z onto NE corner deck (z = -16)
    { minX: 16.0, maxX: 19.5, minZ: -16.0, maxZ: -5.0, lowY: 0, highY: MEZZ_Y, direction: '-z' },
    // SE Ramp: climbs +X onto SE corner deck (x = 16)
    { minX: 5.0, maxX: 16.0, minZ: 16.0, maxZ: 19.5, lowY: 0, highY: MEZZ_Y, direction: '+x' },
    // SW Ramp: climbs +Z onto SW corner deck (z = 16)
    { minX: -19.5, maxX: -16.0, minZ: 5.0, maxZ: 16.0, lowY: 0, highY: MEZZ_Y, direction: '+z' },
  ];
  for (const ramp of rampDefs) {
    ramps.push(ramp);
    group.add(createRampMesh(ramp, palette.concrete));
    // Crisp dark slate top landing strip visual trim
    if (ramp.direction === '-x') {
      addVisualBox(ramp.minX - 0.05, MEZZ_Y - 0.01, ramp.minZ, ramp.minX + 0.25, MEZZ_Y + 0.018, ramp.maxZ, palette.ochre, false);
    } else if (ramp.direction === '+x') {
      addVisualBox(ramp.maxX - 0.25, MEZZ_Y - 0.01, ramp.minZ, ramp.maxX + 0.05, MEZZ_Y + 0.018, ramp.maxZ, palette.ochre, false);
    } else if (ramp.direction === '-z') {
      addVisualBox(ramp.minX, MEZZ_Y - 0.01, ramp.minZ - 0.05, ramp.maxX, MEZZ_Y + 0.018, ramp.minZ + 0.25, palette.ochre, false);
    } else {
      addVisualBox(ramp.minX, MEZZ_Y - 0.01, ramp.maxZ - 0.25, ramp.maxX, MEZZ_Y + 0.018, ramp.maxZ + 0.05, palette.ochre, false);
    }
  }

  // =========================================================================
  // 5. 4 Recessed Corner Jump Pads (`palette.jumpPad` shader material)
  // =========================================================================
  const padOffset = 12.8;
  const padRadius = 1.65;
  const padCoords: Array<[number, number]> = [
    [-padOffset, -padOffset],
    [padOffset, -padOffset],
    [padOffset, padOffset],
    [-padOffset, padOffset],
  ];
  for (const [px, pz] of padCoords) {
    const sx = px > 0 ? -1 : 1;
    const sz = pz > 0 ? -1 : 1;
    // Launches diagonally up and inward across central monoliths toward upper ledges & aerial sightlines
    jumpPads.push({
      x: px,
      y: 0.0,
      z: pz,
      radius: padRadius,
      launchVelocity: { x: sx * 7.4, y: 15.8, z: sz * 7.4 },
    });

    const padMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(padRadius * 1.9, padRadius * 1.9),
      palette.jumpPad,
    );
    padMesh.rotation.x = -Math.PI * 0.5;
    // Rotate shader chevron orientation diagonally toward arena center
    padMesh.rotation.z = Math.atan2(sz, sx) - Math.PI * 0.5;
    padMesh.position.set(px, 0.035, pz);
    group.add(padMesh);

    // Recessed corner ochre chevron accents framing the jump pad
    addVisualBox(px - 1.95, 0.008, pz - 1.95, px + 1.95, 0.04, pz - 1.82, palette.ochre, false);
    addVisualBox(px - 1.95, 0.008, pz + 1.82, px + 1.95, 0.04, pz + 1.95, palette.ochre, false);
  }

  // =========================================================================
  // 6. Central Sunlit Monolith Courtyard Cover Slabs (1.1m–2.6m)
  // =========================================================================
  // Inner cloister waist-high slide-peek slabs (4 symmetrical slabs framing (0,0,0))
  addBox(-2.2, 0, -5.8, 2.2, 1.2, -5.15, 'cover'); // North
  addBox(-2.2, 0, 5.15, 2.2, 1.2, 5.8, 'cover'); // South
  addBox(-5.8, 0, -2.2, -5.15, 1.2, 2.2, 'cover'); // West
  addBox(5.15, 0, -2.2, 5.8, 1.2, 2.2, 'cover'); // East
  // Slate coping trim on inner cloister slabs
  addVisualBox(-2.22, 1.18, -5.82, 2.22, 1.24, -5.13, palette.slate);
  addVisualBox(-2.22, 1.18, 5.13, 2.22, 1.24, 5.82, palette.slate);
  addVisualBox(-5.82, 1.18, -2.22, -5.13, 1.24, 2.22, palette.slate);
  addVisualBox(5.13, 1.18, -2.22, 5.82, 1.24, 2.22, palette.slate);

  // Mid-ring monumental brutalist cover fins (2.55m tall) inviting slide-peeks & lateral breaks
  addBox(-9.0, 0, -4.6, -8.1, 2.55, -2.0, 'cover');
  addBox(8.1, 0, 2.0, 9.0, 2.55, 4.6, 'cover');
  addBox(2.0, 0, -9.0, 4.6, 2.55, -8.1, 'cover');
  addBox(-4.6, 0, 8.1, -2.0, 2.55, 9.0, 'cover');

  // Subtle low outer perimeter peek blocks (1.1m tall) near courtyard mid-axes
  addBox(-1.6, 0, -13.6, 1.6, 1.1, -12.9, 'cover');
  addBox(-1.6, 0, 12.9, 1.6, 1.1, 13.6, 'cover');
  addBox(-13.6, 0, -1.6, -12.9, 1.1, 1.6, 'cover');
  addBox(12.9, 0, -1.6, 13.6, 1.1, 1.6, 'cover');

  // =========================================================================
  // 7. Rich Enemy Spawn Pool (8 Ground Flankers + 8 Elevated Marksman Perches)
  // =========================================================================
  const origin: Vec3Like = { x: 0, y: 0, z: 0 };
  const enemySpawns: EnemySpawnPoint[] = [
    // Ground flankers (rusher)
    { position: { x: 0.0, y: 0, z: -21.5 }, yaw: yawToward({ x: 0, y: 0, z: -21.5 }, origin), archetype: 'rusher', patrolOffset: { x: 3.0, y: 0, z: 2.0 } },
    { position: { x: 0.0, y: 0, z: 21.5 }, yaw: yawToward({ x: 0, y: 0, z: 21.5 }, origin), archetype: 'rusher', patrolOffset: { x: -3.0, y: 0, z: -2.0 } },
    { position: { x: -21.5, y: 0, z: 0.0 }, yaw: yawToward({ x: -21.5, y: 0, z: 0 }, origin), archetype: 'rusher', patrolOffset: { x: 2.0, y: 0, z: -3.0 } },
    { position: { x: 21.5, y: 0, z: 0.0 }, yaw: yawToward({ x: 21.5, y: 0, z: 0 }, origin), archetype: 'rusher', patrolOffset: { x: -2.0, y: 0, z: 3.0 } },
    { position: { x: -21.5, y: 0, z: -11.0 }, yaw: yawToward({ x: -21.5, y: 0, z: -11.0 }, origin), archetype: 'rusher', patrolOffset: { x: 4.0, y: 0, z: 2.0 } },
    { position: { x: 11.0, y: 0, z: -21.5 }, yaw: yawToward({ x: 11.0, y: 0, z: -21.5 }, origin), archetype: 'rusher', patrolOffset: { x: -2.0, y: 0, z: 4.0 } },
    { position: { x: 21.5, y: 0, z: 11.0 }, yaw: yawToward({ x: 21.5, y: 0, z: 11.0 }, origin), archetype: 'rusher', patrolOffset: { x: -4.0, y: 0, z: -2.0 } },
    { position: { x: -11.0, y: 0, z: 21.5 }, yaw: yawToward({ x: -11.0, y: 0, z: 21.5 }, origin), archetype: 'rusher', patrolOffset: { x: 2.0, y: 0, z: -4.0 } },

    // Elevated mezzanine marksman perches (y = 4.0m)
    { position: { x: -20.0, y: MEZZ_Y, z: -20.0 }, yaw: yawToward({ x: -20, y: MEZZ_Y, z: -20 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: 20.0, y: MEZZ_Y, z: -20.0 }, yaw: yawToward({ x: 20, y: MEZZ_Y, z: -20 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: 20.0, y: MEZZ_Y, z: 20.0 }, yaw: yawToward({ x: 20, y: MEZZ_Y, z: 20 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: -20.0, y: MEZZ_Y, z: 20.0 }, yaw: yawToward({ x: -20, y: MEZZ_Y, z: 20 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: 0.0, y: MEZZ_Y, z: -21.2 }, yaw: yawToward({ x: 0, y: MEZZ_Y, z: -21.2 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: 0.0, y: MEZZ_Y, z: 21.2 }, yaw: yawToward({ x: 0, y: MEZZ_Y, z: 21.2 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: -21.2, y: MEZZ_Y, z: 0.0 }, yaw: yawToward({ x: -21.2, y: MEZZ_Y, z: 0 }, origin), archetype: 'marksman', coverHeight: 0.95 },
    { position: { x: 21.2, y: MEZZ_Y, z: 0.0 }, yaw: yawToward({ x: 21.2, y: MEZZ_Y, z: 0 }, origin), archetype: 'marksman', coverHeight: 0.95 },
  ];

  // Spawn slightly south of the center square with a crisp framed view across the courtyard
  const playerSpawn = { position: { x: 0, y: 0, z: 8.5 }, yaw: 0 };

  return {
    group,
    boxes,
    ramps,
    jumpPads,
    playerSpawn,
    enemySpawns,
    menuOrbitCenter: { x: 0, y: 2.5, z: 0 },
    menuOrbitRadius: 26.0,
  };
}

function isSpawnPosClear(
  x: number,
  y: number,
  z: number,
  boxes: readonly ColliderBox[],
  margin = 0.45,
): boolean {
  if (Math.abs(x) > ARENA_HALF - 0.8 || Math.abs(z) > ARENA_HALF - 0.8) {
    return false;
  }

  let hasDeckSupport = y < 1.5 || boxes.length === 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (
      !hasDeckSupport &&
      x >= b.minX + 0.35 &&
      x <= b.maxX - 0.35 &&
      z >= b.minZ + 0.35 &&
      z <= b.maxZ - 0.35 &&
      Math.abs(b.maxY - y) <= 0.25
    ) {
      hasDeckSupport = true;
    }

    if (b.maxY <= y + 0.1 || b.minY >= y + 1.75) continue;
    if (
      x + margin > b.minX &&
      x - margin < b.maxX &&
      z + margin > b.minZ &&
      z - margin < b.maxZ
    ) {
      return false;
    }
  }

  return hasDeckSupport;
}

export function selectOutOfFovSpawns(
  candidates: EnemySpawnPoint[],
  count: number,
  playerPos: Vec3Like,
  playerForward: Vec3Like,
  targetArchetype: 'rusher' | 'marksman',
  boxes: readonly ColliderBox[] = [],
): EnemySpawnPoint[] {
  if (candidates.length === 0 || count <= 0) return [];

  const fwdLen = Math.hypot(playerForward.x, playerForward.z);
  const fx = fwdLen > 1e-4 ? playerForward.x / fwdLen : 0;
  const fz = fwdLen > 1e-4 ? playerForward.z / fwdLen : -1;

  const evaluated = candidates.map((sp, idx) => {
    const dx = sp.position.x - playerPos.x;
    const dz = sp.position.z - playerPos.z;
    const dist = Math.hypot(dx, dz);
    const inv = dist > 1e-4 ? 1 / dist : 0;
    const dot = (dx * fx + dz * fz) * inv; // -1 = directly behind, +1 = directly ahead
    // Favor flanking / side-forward angles (dot ~= 0.15); avoid directly behind and dead-center front
    const behindPenalty = dot < -0.45 ? (-0.45 - dot) * 3.5 : 0;
    const frontCenterPenalty = dot > 0.75 ? (dot - 0.75) * 4.0 : 0;
    const angleScore = Math.abs(dot - 0.15) * 1.4 + behindPenalty + frontCenterPenalty + (idx % 3) * 0.01;
    return { sp, dist, angleScore };
  });

  const farPool = evaluated.filter((c) => c.dist >= MIN_SPAWN_DISTANCE);
  const scored = farPool.length > 0 ? farPool : evaluated;

  if (farPool.length > 0) {
    scored.sort((a, b) => a.angleScore - b.angleScore);
  } else {
    scored.sort((a, b) => b.dist - a.dist || a.angleScore - b.angleScore);
  }

  const chosen: EnemySpawnPoint[] = [];
  for (let i = 0; i < count; i++) {
    const base = scored[i % scored.length].sp;
    const cycle = Math.floor(i / scored.length);
    let pos: Vec3Like = {
      x: base.position.x,
      y: base.position.y,
      z: base.position.z,
    };

    if (cycle >= 1) {
      const baseAngle = cycle * 2.1 + i;
      const radii = [Math.min(1.6, cycle * 0.85), 1.2, 2.0];
      let found: Vec3Like | null = null;
      let clearFallback: Vec3Like | null = null;

      for (let ri = 0; ri < radii.length && !found; ri++) {
        const radius = radii[ri];
        for (let k = 0; k < 8; k++) {
          const ang = baseAngle + (k / 8) * Math.PI * 2;
          const nx = base.position.x + Math.cos(ang) * radius;
          const nz = base.position.z + Math.sin(ang) * radius;
          if (!isSpawnPosClear(nx, base.position.y, nz, boxes, 0.45)) continue;
          if (!clearFallback) {
            clearFallback = { x: nx, y: base.position.y, z: nz };
          }
          if (Math.hypot(nx - playerPos.x, nz - playerPos.z) >= MIN_SPAWN_DISTANCE) {
            found = { x: nx, y: base.position.y, z: nz };
            break;
          }
        }
      }

      if (found) {
        pos = found;
      } else if (clearFallback) {
        pos = clearFallback;
      }
    }

    chosen.push({
      position: pos,
      yaw: yawToward(pos, playerPos),
      archetype: targetArchetype,
      patrolOffset: base.patrolOffset ? { ...base.patrolOffset } : undefined,
      coverHeight: base.coverHeight,
      spawnGraceSec: GAUNTLET_SPAWN_GRACE_SEC,
    });
  }
  return chosen;
}

/**
 * Endless escalating wave director for Gauntlet mode.
 * Pure TypeScript state machine safe for unit tests and seamless pause/replay resume.
 */
export class GauntletWaveDirector {
  public wave = 1;

  private waveBreathTimer = 0;
  private pendingSpawn = true;
  private waveActive = false;

  public reset(): void {
    this.wave = 1;
    this.waveBreathTimer = 0;
    this.pendingSpawn = true;
    this.waveActive = false;
  }

  public isWaveBreathActive(): boolean {
    return this.waveBreathTimer > 0;
  }

  public getWaveBreathRemaining(): number {
    return Math.max(0, this.waveBreathTimer);
  }

  /**
   * Consumes a pending wave flag (or forces wave breath completion cleanly on replay/resume transitions).
   * Returns true if a wave was pending and is ready to spawn.
   */
  public consumePendingWave(): boolean {
    if (this.waveBreathTimer > 0) {
      this.waveBreathTimer = 0;
      this.wave += 1;
      this.pendingSpawn = true;
      return true;
    }
    if (this.pendingSpawn) {
      return true;
    }
    return false;
  }

  public update(
    dt: number,
    aliveEnemies: number,
    playerPos: Vec3Like,
    playerForward: Vec3Like,
    spawnPool: EnemySpawnPoint[],
    callbacks: GauntletWaveCallbacks,
    boxes: readonly ColliderBox[] = [],
  ): void {
    const safeDt = Math.max(0, dt);

    // Handle calm inter-wave breath countdown
    if (this.waveBreathTimer > 0) {
      this.waveBreathTimer = Math.max(0, this.waveBreathTimer - safeDt);
      if (this.waveBreathTimer === 0) {
        this.wave += 1;
        this.pendingSpawn = true;
      } else {
        return;
      }
    }

    // Spawn current wave when flagged
    if (this.pendingSpawn) {
      this.pendingSpawn = false;
      this.waveActive = true;
      const spawns = this.buildWaveSpawns(playerPos, playerForward, spawnPool, boxes);
      callbacks.onSpawnWave(spawns);
      return;
    }

    // Detect wave clear -> initiate 2.5s calm inter-wave breath & flow-state sustain heal
    if (this.waveActive && aliveEnemies <= 0) {
      this.waveActive = false;
      this.waveBreathTimer = WAVE_BREATH_DURATION;
      callbacks.onHealPlayer?.();
      callbacks.onWaveClear?.(this.wave);
    }
  }

  private buildWaveSpawns(
    playerPos: Vec3Like,
    playerForward: Vec3Like,
    spawnPool: EnemySpawnPoint[],
    boxes: readonly ColliderBox[] = [],
  ): EnemySpawnPoint[] {
    if (spawnPool.length === 0) return [];

    const totalCount = Math.min(MAX_WAVE_ENEMIES, 4 + this.wave * 2);

    const groundPool = spawnPool.filter((sp) => sp.archetype === 'rusher' || sp.position.y < 1.5);
    const perchPool = spawnPool.filter((sp) => sp.archetype === 'marksman' || sp.position.y >= 2.0);

    const effectiveGround = groundPool.length > 0 ? groundPool : spawnPool;
    const effectivePerch = perchPool.length > 0 ? perchPool : spawnPool;

    // Early waves: mostly rushers + 1 marksman; higher waves: escalating aggressive flanker + marksman mix
    let marksmanCount: number;
    if (this.wave === 1) {
      marksmanCount = 1;
    } else if (this.wave === 2) {
      marksmanCount = 2;
    } else if (this.wave === 3) {
      marksmanCount = 2;
    } else {
      marksmanCount = Math.min(
        Math.max(1, effectivePerch.length),
        Math.min(Math.floor(totalCount * 0.4), 1 + Math.floor(this.wave * 0.75)),
      );
    }
    marksmanCount = Math.min(marksmanCount, totalCount);
    const rusherCount = Math.max(0, totalCount - marksmanCount);

    const rushers = selectOutOfFovSpawns(
      effectiveGround,
      rusherCount,
      playerPos,
      playerForward,
      'rusher',
      boxes,
    );
    const marksmen = selectOutOfFovSpawns(
      effectivePerch,
      marksmanCount,
      playerPos,
      playerForward,
      'marksman',
      boxes,
    );

    return [...rushers, ...marksmen];
  }
}
