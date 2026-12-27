import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { ColliderBox, MaterialPalette } from '../engine/types';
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

      // Player spawn must not overlap any solid wall/cover box
      const ps = level.playerSpawn.position;
      for (const box of level.boxes) {
        expect(isInsideSolidBox(ps.x, ps.y, ps.z, box, 0.35)).toBe(false);
      }

      // Every enemy spawn must be clear of solid boxes and pairwise separated
      for (let i = 0; i < level.enemySpawns.length; i++) {
        const es = level.enemySpawns[i].position;
        for (const box of level.boxes) {
          expect(
            isInsideSolidBox(es.x, es.y, es.z, box, 0.3),
            `seed ${seed} enemy ${i} at (${es.x.toFixed(2)}, ${es.y.toFixed(2)}, ${es.z.toFixed(2)}) overlaps box`,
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
    }
  });

  it('produces identical deterministic outputs for the same seed', () => {
    const palette = createStubPalette();
    const a = generateKillhouse(palette, 4242);
    const b = generateKillhouse(palette, 4242);

    expect(a.boxes).toEqual(b.boxes);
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
});
