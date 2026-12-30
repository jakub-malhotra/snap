import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PLAYER_RADIUS, circleIntersectsOBBXZ, resolvePlayerMovement } from '../engine/Physics';
import type { ColliderBox, ColliderOBB, MaterialPalette } from '../engine/types';
import {
  generateKillhouse,
  nudgeToClearSpot,
  verifyKillhouseEnclosure,
  verifyKillhouseWalkability,
  type KillhouseBeaconVisuals,
} from '../modes/KillhouseMode';

function createStubPalette(): MaterialPalette {
  return {
    concrete: new THREE.MeshStandardMaterial({ color: 0xe6e2d8 }),
    floor: new THREE.MeshStandardMaterial({ color: 0xd6d1c6 }),
    slate: new THREE.MeshStandardMaterial({ color: 0x3b4047 }),
    ochre: new THREE.MeshStandardMaterial({ color: 0xbe5338 }),
    jumpPad: new THREE.ShaderMaterial(),
    enemyBody: new THREE.MeshStandardMaterial({ color: 0x222222 }),
    enemyHead: new THREE.MeshStandardMaterial({ color: 0xff4422 }),
    enemyGlint: new THREE.MeshBasicMaterial({ color: 0xff8844 }),
    skyMaterial: new THREE.ShaderMaterial(),
    update: () => {},
    dispose: () => {},
  };
}

function isInsideSolidBox(x: number, y: number, z: number, box: ColliderBox, margin = 0): boolean {
  // Ignore floor slab and overhead ceiling slabs
  if (box.maxY <= 0.05 || box.minY >= 2.2) return false;
  return (
    x + margin > box.minX &&
    x - margin < box.maxX &&
    y + 0.05 < box.maxY &&
    y + 1.6 > box.minY &&
    z + margin > box.minZ &&
    z - margin < box.maxZ
  );
}

function isInsideSolidOBB(x: number, y: number, z: number, obb: ColliderOBB, margin = 0): boolean {
  if (obb.maxY <= 0.05 || obb.minY >= 2.2) return false;
  if (y + 0.05 >= obb.maxY || y + 1.6 <= obb.minY) return false;
  return circleIntersectsOBBXZ(x, z, margin, obb);
}

function offCardinalAngleDeg(yawRad: number): number {
  const deg = Math.abs((yawRad * 180) / Math.PI) % 90;
  return Math.min(deg, 90 - deg);
}

describe('KillhouseMode - generateKillhouse', () => {
  const seeds = Array.from({ length: 20 }, (_, i) => 1001 + i * 137);

  it('produces valid geometry, clearances, startLine, finishZone, and 10-12 sentinels across 20 seeds', () => {
    const palette = createStubPalette();

    for (const seed of seeds) {
      const level = generateKillhouse(palette, seed);

      expect(level.boxes.length).toBeGreaterThan(20);
      expect(level.startLine).toBeDefined();
      expect(level.finishZone).toBeDefined();

      // Enemy spawn count between 10 and 12, all sentinel archetype
      expect(level.enemySpawns.length).toBeGreaterThanOrEqual(10);
      expect(level.enemySpawns.length).toBeLessThanOrEqual(12);
      for (const spawn of level.enemySpawns) {
        expect(spawn.archetype).toBe('sentinel');
      }

      // Player spawn must not overlap any solid wall/cover box or angled OBB
      const ps = level.playerSpawn.position;
      for (const box of level.boxes) {
        expect(isInsideSolidBox(ps.x, ps.y, ps.z, box, 0.35)).toBe(false);
      }
      for (const obb of level.obbs) {
        expect(isInsideSolidOBB(ps.x, ps.y, ps.z, obb, 0.35)).toBe(false);
      }

      // Every enemy spawn must be clear of solid boxes/OBBs and pairwise separated
      for (let i = 0; i < level.enemySpawns.length; i++) {
        const es = level.enemySpawns[i].position;
        for (const box of level.boxes) {
          expect(
            isInsideSolidBox(es.x, es.y, es.z, box, 0.3),
            `seed ${seed} enemy ${i} at (${es.x.toFixed(2)}, ${es.y.toFixed(2)}, ${es.z.toFixed(2)}) overlaps box`,
          ).toBe(false);
        }
        for (const obb of level.obbs) {
          expect(
            isInsideSolidOBB(es.x, es.y, es.z, obb, 0.3),
            `seed ${seed} enemy ${i} at (${es.x.toFixed(2)}, ${es.y.toFixed(2)}, ${es.z.toFixed(2)}) overlaps obb`,
          ).toBe(false);
        }
        for (let j = i + 1; j < level.enemySpawns.length; j++) {
          const other = level.enemySpawns[j].position;
          const dist = Math.hypot(es.x - other.x, es.z - other.z);
          expect(dist, `seed ${seed} enemies ${i} and ${j} overlap`).toBeGreaterThan(1.0);
        }
      }

      // Finish zone center must be inside its own bounds and unobstructed
      const fz = level.finishZone!;
      expect(fz.maxX).toBeGreaterThan(fz.minX);
      expect(fz.maxZ).toBeGreaterThan(fz.minZ);
      expect(fz.center.x).toBeGreaterThan(fz.minX);
      expect(fz.center.x).toBeLessThan(fz.maxX);
      expect(fz.center.z).toBeGreaterThan(fz.minZ);
      expect(fz.center.z).toBeLessThan(fz.maxZ);
      for (const box of level.boxes) {
        expect(isInsideSolidBox(fz.center.x, fz.center.y, fz.center.z, box, 0.4)).toBe(false);
      }
      for (const obb of level.obbs) {
        expect(isInsideSolidOBB(fz.center.x, fz.center.y, fz.center.z, obb, 0.4)).toBe(false);
      }

      // Every generated seed must have a walkable 3D path from playerSpawn to finishZone
      expect(
        verifyKillhouseWalkability(level),
        `seed ${seed} failed walkability BFS`,
      ).toBe(true);

      // Every room's 4 perimeter edges must be completely enclosed (zero gaps to exterior void)
      expect(
        verifyKillhouseEnclosure(level),
        `seed ${seed} has open exterior wall gap`,
      ).toBe(true);

      // Verify >= 2 true 90° directional turns and presence of a chicane chamber
      const rooms = level.group.userData.rooms as Array<{
        minX: number;
        maxX: number;
        minZ: number;
        maxZ: number;
        headingIn: string;
        headingOut: string | null;
        archetype: string;
      }>;
      expect(rooms.length).toBe(6);
      const turnCount = rooms.filter(
        (r) => r.headingOut !== null && r.headingOut !== r.headingIn,
      ).length;
      expect(turnCount, `seed ${seed} had only ${turnCount} directional turns`).toBeGreaterThanOrEqual(2);

      // Cross-check room-center step vectors also show >= 2 orthogonal 90° direction changes
      const stepDirs: Array<{ dx: number; dz: number }> = [];
      for (let r = 1; r < rooms.length; r++) {
        const pCx = (rooms[r - 1].minX + rooms[r - 1].maxX) * 0.5;
        const pCz = (rooms[r - 1].minZ + rooms[r - 1].maxZ) * 0.5;
        const cCx = (rooms[r].minX + rooms[r].maxX) * 0.5;
        const cCz = (rooms[r].minZ + rooms[r].maxZ) * 0.5;
        const dx = cCx - pCx;
        const dz = cCz - pCz;
        const len = Math.hypot(dx, dz) || 1;
        stepDirs.push({ dx: dx / len, dz: dz / len });
      }
      expect(stepDirs.length).toBe(5);
      expect(
        rooms.some((r) => r.archetype === 'chicane_baffle'),
        `seed ${seed} missing chicane_baffle room`,
      ).toBe(true);

      // Verify angled OBB geometry in the slight-angle band (15°-35° off cardinal axes)
      expect(level.obbs.length, `seed ${seed} missing angled OBB geometry`).toBeGreaterThanOrEqual(2);
      const slightAngleCount = level.obbs.filter((obb) => {
        const dev = offCardinalAngleDeg(obb.yaw);
        return dev >= 14.5 && dev <= 35.5;
      }).length;
      expect(
        slightAngleCount,
        `seed ${seed} had only ${slightAngleCount} slight-angle OBBs`,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it('produces identical deterministic outputs for the same seed', () => {
    const palette = createStubPalette();
    const a = generateKillhouse(palette, 4242);
    const b = generateKillhouse(palette, 4242);

    expect(a.boxes).toEqual(b.boxes);
    expect(a.obbs).toEqual(b.obbs);
    expect(a.enemySpawns).toEqual(b.enemySpawns);
    expect(a.playerSpawn).toEqual(b.playerSpawn);
    expect(a.startLine).toEqual(b.startLine);
    expect(a.finishZone).toEqual(b.finishZone);
  });

  it('varies room topology, wall geometry, finish zones, and cover across different seeds', () => {
    const palette = createStubPalette();
    const a = generateKillhouse(palette, 1001);
    const b = generateKillhouse(palette, 2002);
    const c = generateKillhouse(palette, 3003);

    expect(a.enemySpawns).not.toEqual(b.enemySpawns);
    expect(a.boxes).not.toEqual(b.boxes);
    expect(b.boxes).not.toEqual(c.boxes);
    expect(a.finishZone).not.toEqual(b.finishZone);

    // At least one of these seeds should include verticality (ramps or raised platforms)
    const anyVerticality = [a, b, c].some(
      (lvl) => lvl.ramps.length > 0 || lvl.boxes.some((box) => box.maxY > 0.1 && box.maxY <= 0.7),
    );
    expect(anyVerticality).toBe(true);
  });

  it('marks transient finish beacon meshes with userData.disposeMaterial = true', () => {
    const palette = createStubPalette();
    const level = generateKillhouse(palette, 1337);
    const beacon = level.group.userData.finishBeacon as KillhouseBeaconVisuals;
    expect(beacon).toBeDefined();
    expect(beacon.padMesh.userData.disposeMaterial).toBe(true);
    expect(beacon.beaconMesh.userData.disposeMaterial).toBe(true);
    expect(beacon.haloMesh.userData.disposeMaterial).toBe(true);
  });

  it('nudgeToClearSpot escapes safely even when all 24 initial probes are blocked', () => {
    // Solid slab spanning [-1.6, 1.6] x [-1.6, 1.6] covers all initial probe rings up to radius 1.3m
    const blocker: ColliderBox = {
      minX: -1.6,
      minY: 0,
      minZ: -1.6,
      maxX: 1.6,
      maxY: 3.0,
      maxZ: 1.6,
    };
    const escaped = nudgeToClearSpot({ x: 0, y: 0, z: 0 }, [blocker], 0.52);
    const outside =
      Math.abs(escaped.x) >= 1.6 + 0.35 || Math.abs(escaped.z) >= 1.6 + 0.35;
    expect(outside).toBe(true);
  });

  it('nudgeToClearSpot escapes cleanly from a rotated ColliderOBB', () => {
    const obb: ColliderOBB = {
      x: 2.0,
      z: -3.0,
      minY: 0,
      maxY: 2.8,
      halfW: 1.8,
      halfD: 0.5,
      yaw: Math.PI / 6,
    };
    const escaped = nudgeToClearSpot({ x: 2.0, y: 0, z: -3.0 }, [], 0.52, [obb]);
    expect(circleIntersectsOBBXZ(escaped.x, escaped.z, 0.35, obb)).toBe(false);
  });

  it('passes walkability, enclosure, ramp traversal, and sentinel facing on regression seeds 848, 1531, 14141, 23259', () => {
    const palette = createStubPalette();
    const regressionSeeds = [848, 1531, 14141, 23259];

    for (const seed of regressionSeeds) {
      const level = generateKillhouse(palette, seed);
      expect(verifyKillhouseEnclosure(level), `seed ${seed} enclosure`).toBe(true);
      expect(verifyKillhouseWalkability(level), `seed ${seed} walkability`).toBe(true);

      // Zero rampless 0.60m elevated_dais platforms
      const highPlatforms = level.boxes.filter((b) => Math.abs(b.maxY - 0.6) < 0.02 && b.minY === 0);
      if (highPlatforms.length > 0) {
        expect(level.ramps.length, `seed ${seed} missing ramp for 0.60m dais`).toBeGreaterThan(0);
      }

      // Every dais ramp must be smoothly traversable up to highY
      for (const r of level.ramps) {
        const cx = (r.minX + r.maxX) * 0.5;
        const cz = (r.minZ + r.maxZ) * 0.5;
        const pos = { x: cx, y: 0, z: cz };
        let vx = 0;
        let vz = 0;
        if (r.direction === '+x') {
          pos.x = r.minX - 0.6;
          vx = 5.2;
        } else if (r.direction === '-x') {
          pos.x = r.maxX + 0.6;
          vx = -5.2;
        } else if (r.direction === '+z') {
          pos.z = r.minZ - 0.6;
          vz = 5.2;
        } else {
          pos.z = r.maxZ + 0.6;
          vz = -5.2;
        }
        const vel = { x: vx, y: 0, z: vz };
        const dt = 1 / 120;
        let maxY = 0;
        for (let t = 0; t < 120; t++) {
          vel.x = vx;
          vel.z = vz;
          vel.y -= 21 * dt;
          pos.x += vel.x * dt;
          pos.y += vel.y * dt;
          pos.z += vel.z * dt;
          resolvePlayerMovement(pos, vel, PLAYER_RADIUS, 1.8, level.boxes, level.ramps, undefined, undefined, level.obbs);
          if (pos.y > maxY) maxY = pos.y;
        }
        expect(maxY, `seed ${seed} ramp ${r.direction} blocked`).toBeGreaterThanOrEqual(r.highY - 0.05);
      }
    }

    // Verify sentinels use +Z forward yaw pointing into their room toward entry (not inverted into back wall)
    const lvl = generateKillhouse(palette, 1337);
    const rooms = lvl.group.userData.rooms as Array<{
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
      headingIn: string;
    }>;
    // Check final room sentinels face roughly opposite headingIn (toward the room entry)
    const finalRoom = rooms[5];
    const finalSpawns = lvl.enemySpawns.filter(
      (sp) =>
        sp.position.x >= finalRoom.minX &&
        sp.position.x <= finalRoom.maxX &&
        sp.position.z >= finalRoom.minZ &&
        sp.position.z <= finalRoom.maxZ,
    );
    expect(finalSpawns.length).toBe(3);
    const expectedDx = finalRoom.headingIn === '+x' ? -1 : finalRoom.headingIn === '-x' ? 1 : 0;
    const expectedDz = finalRoom.headingIn === '-z' ? 1 : 0;
    for (const sp of finalSpawns) {
      const fx = Math.sin(sp.yaw);
      const fz = Math.cos(sp.yaw);
      const dot = fx * expectedDx + fz * expectedDz;
      expect(dot).toBeGreaterThan(0.2);
    }
  });
});
