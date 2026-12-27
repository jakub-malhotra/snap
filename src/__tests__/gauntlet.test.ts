import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { raycastWorld } from '../engine/Physics';
import type { ColliderBox, IParticleSystem, MaterialPalette } from '../engine/types';
import { EnemyManager } from '../entities/EnemyManager';
import {
  GAUNTLET_SPAWN_GRACE_SEC,
  generateGauntletArena,
  selectOutOfFovSpawns,
} from '../modes/GauntletMode';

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

function createStubParticles(): IParticleSystem {
  return {
    spawnShatter: () => {},
    spawnWallImpact: () => {},
    spawnTracer: () => {},
    update: () => {},
    reset: () => {},
    dispose: () => {},
  };
}

function isClearOfSolidBoxes(x: number, y: number, z: number, boxes: ColliderBox[], margin = 0.35): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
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
  return true;
}

describe('Gauntlet Rebalance & Enemy Fixes', () => {
  it('selectOutOfFovSpawns enforces >=14m distance, avoids behind-player bias, validates overflow offsets, and sets 1.8s grace', () => {
    const palette = createStubPalette();
    const arena = generateGauntletArena(palette);
    const groundSpawns = arena.enemySpawns.filter((sp) => sp.position.y < 1.5);
    const playerPos = { x: 0, y: 0, z: 0 };
    const playerForward = { x: 0, y: 0, z: -1 };

    // First pick favors flanking / side-forward rather than directly behind (z = +21.5, dot = -1)
    const firstBatch = selectOutOfFovSpawns(
      groundSpawns,
      3,
      playerPos,
      playerForward,
      'rusher',
      arena.boxes,
    );
    expect(firstBatch.length).toBe(3);
    for (const sp of firstBatch) {
      expect(sp.spawnGraceSec).toBeCloseTo(GAUNTLET_SPAWN_GRACE_SEC, 6);
      const dist = Math.hypot(sp.position.x - playerPos.x, sp.position.z - playerPos.z);
      expect(dist).toBeGreaterThanOrEqual(14.0);
      const dot = ((sp.position.x - playerPos.x) * playerForward.x + (sp.position.z - playerPos.z) * playerForward.z) / dist;
      expect(dot).toBeGreaterThan(-0.45);
    }

    // Overflow batch (cycle >= 1) validates offsets against world boxes
    const overflow = selectOutOfFovSpawns(
      groundSpawns,
      16,
      playerPos,
      playerForward,
      'rusher',
      arena.boxes,
    );
    expect(overflow.length).toBe(16);
    for (const sp of overflow) {
      expect(isClearOfSolidBoxes(sp.position.x, sp.position.y, sp.position.z, arena.boxes, 0.35)).toBe(true);
      expect(Math.hypot(sp.position.x - playerPos.x, sp.position.z - playerPos.z)).toBeGreaterThanOrEqual(14.0);
    }

    // Elevated mezzanine overflow stays supported on mezzanine decks
    const perchSpawns = arena.enemySpawns.filter((sp) => sp.position.y >= 2.0);
    const perchOverflow = selectOutOfFovSpawns(
      perchSpawns,
      16,
      playerPos,
      playerForward,
      'marksman',
      arena.boxes,
    );
    for (const sp of perchOverflow) {
      const supported = arena.boxes.some(
        (b) =>
          sp.position.x >= b.minX + 0.3 &&
          sp.position.x <= b.maxX - 0.3 &&
          sp.position.z >= b.minZ + 0.3 &&
          sp.position.z <= b.maxZ - 0.3 &&
          Math.abs(b.maxY - sp.position.y) <= 0.25,
      );
      expect(supported).toBe(true);
    }
  });

  it('enforces 1.8s spawn grace period before lock-on and applies Wave 1 telegraph & 18-24 damage', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

    em.spawn({
      position: { x: 0, y: 0, z: -15 },
      yaw: 0,
      archetype: 'rusher',
      spawnGraceSec: 1.8,
    });

    let telegraphed = 0;
    let telegraphTime = -1;
    let firedDamage = -1;
    let t = 0;

    const tick = (dt: number) => {
      t += dt;
      em.update(dt, {
        playerPos: { x: 0, y: 0, z: 0 },
        playerEye: { x: 0, y: 1.65, z: 0 },
        playerYaw: 0,
        boxes: [floor],
        ramps: [],
        raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
        waveNumber: 1,
        onTelegraph: () => {
          telegraphed++;
          if (telegraphTime < 0) telegraphTime = t;
        },
        onFire: (_start, _end, damage) => {
          firedDamage = damage;
        },
      });
    };

    // During first 1.75s, enemy must NOT telegraph or fire
    for (let i = 0; i < 35; i++) tick(0.05);
    expect(telegraphed).toBe(0);
    expect(firedDamage).toBe(-1);

    // Advance until telegraph + shot fire
    let fireTime = -1;
    for (let i = 0; i < 40; i++) {
      tick(0.05);
      if (firedDamage >= 0 && fireTime < 0) {
        fireTime = t;
        break;
      }
    }

    expect(telegraphed).toBe(1);
    expect(telegraphTime).toBeGreaterThanOrEqual(1.8);
    expect(firedDamage).toBe(18);
    // Wave 1 rusher telegraph duration is 0.90s (within [0.85, 1.1])
    const elapsedTelegraph = fireTime - telegraphTime;
    expect(elapsedTelegraph).toBeGreaterThanOrEqual(0.85);
    expect(elapsedTelegraph).toBeLessThanOrEqual(1.15);
    em.dispose();
  });

  it('re-checks muzzle-height LOS so waist-high cover blocks enemy shots', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };
    // Cover wall height 1.45m: eye (1.56m) sees player eye (1.65m) over it,
    // while muzzle ray (1.24m -> 1.59m, y=1.39m at z=-3) is blocked
    const cover: ColliderBox = { minX: -4, minY: 0, minZ: -3, maxX: 4, maxY: 1.45, maxZ: -2 };

    em.spawn({
      position: { x: 0, y: 0, z: -6 },
      yaw: 0,
      archetype: 'sentinel',
    });

    let shotsFired = 0;
    for (let i = 0; i < 80; i++) {
      em.update(0.05, {
        playerPos: { x: 0, y: 0, z: 0 },
        playerEye: { x: 0, y: 1.65, z: 0 },
        playerYaw: 0,
        boxes: [floor, cover],
        ramps: [],
        raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor, cover], [], out),
        waveNumber: 1,
        onFire: () => {
          shotsFired++;
        },
      });
    }

    expect(shotsFired).toBe(0);
    em.dispose();
  });

  it('applies gravity to enemies instead of teleporting from mezzanine height y=4.0 to y=0', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

    em.spawn({
      position: { x: 0, y: 4.0, z: -20 },
      yaw: 0,
      archetype: 'marksman',
    });

    em.update(0.05, {
      playerPos: { x: 0, y: 0, z: 0 },
      playerEye: { x: 0, y: 1.65, z: 0 },
      playerYaw: 0,
      boxes: [floor],
      ramps: [],
      raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
      waveNumber: 1,
    });

    const snap = em.getSnapshots()[0];
    expect(snap.y).toBeGreaterThan(3.5);
    expect(snap.y).toBeLessThan(4.0);
    em.dispose();
  });

  it('keeps head hitbox stationary during visual hit-flinch tilt', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

    const id = em.spawn({
      position: { x: 0, y: 0, z: -10 },
      yaw: 0,
      archetype: 'sentinel',
    });

    const beforeHit = em.raycastEnemies({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, 30);
    expect(beforeHit.hit).toBe(true);
    expect(beforeHit.hitZone).toBe('head');

    // Apply non-lethal damage to trigger flinchTimer = 0.12
    em.damageEnemy(id, 10, 'upper_torso', { x: 0, y: 1.2, z: -10 }, { x: 0, y: 0, z: -1 });
    em.update(0.03, {
      playerPos: { x: 0, y: 0, z: 0 },
      playerEye: { x: 0, y: 1.65, z: 0 },
      playerYaw: 0,
      boxes: [floor],
      ramps: [],
      raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
      waveNumber: 1,
    });

    const duringFlinch = em.raycastEnemies({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, 30);
    expect(duringFlinch.hit).toBe(true);
    expect(duringFlinch.hitZone).toBe('head');
    expect(duringFlinch.point.z).toBeCloseTo(beforeHit.point.z, 3);
    em.dispose();
  });
});
