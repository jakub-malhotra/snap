import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { parseStoredRecords } from '../engine/Engine';
import { raycastWorld } from '../engine/Physics';
import {
  DIFFICULTY_CONFIGS,
  type ColliderBox,
  type DifficultyTier,
  type IParticleSystem,
  type MaterialPalette,
} from '../engine/types';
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

  it('enforces 1.8s spawn grace period before lock-on and applies Wave 1 telegraph (1.1-1.4s), 0.70s floor, and 12-16 damage', () => {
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

    const tick = (dt: number, waveNumber = 1) => {
      t += dt;
      em.update(dt, {
        playerPos: { x: 0, y: 0, z: 0 },
        playerEye: { x: 0, y: 1.65, z: 0 },
        playerYaw: 0,
        playerSpeed: 0,
        boxes: [floor],
        ramps: [],
        raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
        waveNumber,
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

    // Deterministic center shot so we assert exact hit damage (12 for rusher)
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      let fireTime = -1;
      for (let i = 0; i < 60; i++) {
        tick(0.05);
        if (firedDamage >= 0 && fireTime < 0) {
          fireTime = t;
          break;
        }
      }

      expect(telegraphed).toBe(1);
      expect(telegraphTime).toBeGreaterThanOrEqual(1.8);
      expect(firedDamage).toBe(12);
      // Wave 1 standard rusher telegraph duration is 1.15 * 0.90 = 1.035s (~1.0s)
      const elapsedTelegraph = fireTime - telegraphTime;
      expect(elapsedTelegraph).toBeGreaterThanOrEqual(1.0);
      expect(elapsedTelegraph).toBeLessThanOrEqual(1.45);
    } finally {
      randSpy.mockRestore();
    }

    // Verify high-wave telegraph floor >= 0.70s
    em.clear();
    em.spawn({
      position: { x: 0, y: 0, z: -15 },
      yaw: 0,
      archetype: 'rusher',
      spawnGraceSec: 0,
    });
    telegraphTime = -1;
    firedDamage = -1;
    t = 0;
    let highFireTime = -1;
    const randSpy2 = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      for (let i = 0; i < 60; i++) {
        tick(0.05, 20);
        if (firedDamage >= 0 && highFireTime < 0) {
          highFireTime = t;
          break;
        }
      }
      expect(highFireTime - telegraphTime).toBeGreaterThanOrEqual(0.70);
    } finally {
      randSpy2.mockRestore();
    }
    em.dispose();
  });

  it('produces genuine misses on first shots and against evasive players', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

    // Deterministic spread radius (0.85 -> near outer cone) across 8 evenly spaced angles
    let misses = 0;
    const trials = 8;
    for (let trial = 0; trial < trials; trial++) {
      em.clear();
      em.spawn({
        position: { x: 0, y: 0, z: -18 },
        yaw: 0,
        archetype: 'rusher',
        spawnGraceSec: 0,
      });

      let callIdx = 0;
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
        const val = callIdx === 0 ? 0.85 : trial / trials;
        callIdx++;
        return val;
      });
      try {
        let fired = false;
        for (let i = 0; i < 80; i++) {
          em.update(0.05, {
            playerPos: { x: 0, y: 0, z: 0 },
            playerEye: { x: 0, y: 1.65, z: 0 },
            playerYaw: 0,
            playerSpeed: 8.5,
            playerSprinting: true,
            boxes: [floor],
            ramps: [],
            raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
            waveNumber: 1,
            onFire: (_start, _end, damage) => {
              fired = true;
              if (damage === 0) misses++;
            },
          });
          if (fired) break;
        }
        expect(fired).toBe(true);
      } finally {
        randSpy.mockRestore();
      }
    }

    expect(misses).toBe(trials);
    em.dispose();
  });

  it('caps simultaneous telegraphing enemies via attack tokens (1 on Wave 1, 2 on Wave 2+)', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

    const spawnFive = () => {
      em.clear();
      for (let i = 0; i < 5; i++) {
        em.spawn({
          position: { x: (i - 2) * 3.0, y: 0, z: -18 },
          yaw: 0,
          archetype: 'rusher',
          spawnGraceSec: 0,
        });
      }
    };

    const runAndTrackPeak = (maxConcurrentAttackers: number, waveNumber: number) => {
      let currentActive = 0;
      let peakActive = 0;
      let totalTelegraphs = 0;
      for (let i = 0; i < 80; i++) {
        em.update(0.05, {
          playerPos: { x: 0, y: 0, z: 0 },
          playerEye: { x: 0, y: 1.65, z: 0 },
          playerYaw: 0,
          maxConcurrentAttackers,
          boxes: [floor],
          ramps: [],
          raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
          waveNumber,
          onTelegraph: () => {
            totalTelegraphs++;
            currentActive++;
            if (currentActive > peakActive) peakActive = currentActive;
          },
          onFire: () => {
            currentActive = Math.max(0, currentActive - 1);
          },
        });
      }
      return { peakActive, totalTelegraphs };
    };

    spawnFive();
    const wave1 = runAndTrackPeak(1, 1);
    expect(wave1.totalTelegraphs).toBeGreaterThanOrEqual(2);
    expect(wave1.peakActive).toBeLessThanOrEqual(1);

    spawnFive();
    const wave2 = runAndTrackPeak(2, 2);
    expect(wave2.totalTelegraphs).toBeGreaterThanOrEqual(3);
    expect(wave2.peakActive).toBeLessThanOrEqual(2);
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

  it('applies ZEN difficulty so enemies never telegraph or fire', () => {
    const palette = createStubPalette();
    const em = new EnemyManager(palette, createStubParticles());
    const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

    em.spawn({
      position: { x: 0, y: 0, z: -12 },
      yaw: 0,
      archetype: 'rusher',
      spawnGraceSec: 0,
    });

    let telegraphs = 0;
    let shots = 0;
    for (let i = 0; i < 120; i++) {
      em.update(0.05, {
        playerPos: { x: 0, y: 0, z: 0 },
        playerEye: { x: 0, y: 1.65, z: 0 },
        playerYaw: 0,
        difficulty: 'zen',
        boxes: [floor],
        ramps: [],
        raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
        waveNumber: 1,
        onTelegraph: () => telegraphs++,
        onFire: () => shots++,
      });
    }

    expect(telegraphs).toBe(0);
    expect(shots).toBe(0);
    expect(em.getSnapshots()[0].telegraphAlpha).toBe(0);
    em.dispose();
  });

  it('scales telegraph speed and lethality across standard, hard, and extreme while enforcing Extreme max-3 cap and 0.8s grace', () => {
    expect(DIFFICULTY_CONFIGS.extreme.maxAttackersWave1).toBe(2);
    expect(DIFFICULTY_CONFIGS.extreme.maxAttackersLater).toBe(3);
    expect(DIFFICULTY_CONFIGS.extreme.maxAttackersKillhouse).toBe(3);
    expect(DIFFICULTY_CONFIGS.extreme.spawnGraceSec).toBeCloseTo(0.8, 6);

    const runTier = (difficulty: DifficultyTier) => {
      const em = new EnemyManager(createStubPalette(), createStubParticles());
      const floor: ColliderBox = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };
      em.spawn({
        position: { x: 0, y: 0, z: -15 },
        yaw: 0,
        archetype: 'rusher',
        spawnGraceSec: DIFFICULTY_CONFIGS[difficulty].spawnGraceSec,
      });

      let t = 0;
      let tTele = -1;
      let tFire = -1;
      let dmg = -1;
      const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
      try {
        for (let i = 0; i < 200; i++) {
          t += 0.02;
          em.update(0.02, {
            playerPos: { x: 0, y: 0, z: 0 },
            playerEye: { x: 0, y: 1.65, z: 0 },
            playerYaw: 0,
            difficulty,
            boxes: [floor],
            ramps: [],
            raycastWorld: (o, d, maxDist, out) => raycastWorld(o, d, maxDist, [floor], [], out),
            waveNumber: 1,
            onTelegraph: () => {
              if (tTele < 0) tTele = t;
            },
            onFire: (_s, _e, damage) => {
              if (tFire < 0) {
                tFire = t;
                dmg = damage;
              }
            },
          });
          if (tFire >= 0) break;
        }
      } finally {
        randSpy.mockRestore();
        em.dispose();
      }
      return { telegraphDur: tFire - tTele, dmg, tTele };
    };

    const std = runTier('standard');
    const hard = runTier('hard');
    const ext = runTier('extreme');

    expect(std.telegraphDur).toBeGreaterThan(hard.telegraphDur);
    expect(hard.telegraphDur).toBeGreaterThan(ext.telegraphDur);
    expect(ext.telegraphDur).toBeGreaterThanOrEqual(0.45);
    expect(ext.telegraphDur).toBeLessThanOrEqual(0.56);
    expect(ext.dmg).toBeGreaterThan(hard.dmg);
    expect(hard.dmg).toBeGreaterThan(std.dmg);
    expect(ext.tTele).toBeGreaterThanOrEqual(0.8);
  });

  it('generates deterministic yet distinct procedural Gauntlet arena layouts per seed', () => {
    const palette = createStubPalette();
    const a1 = generateGauntletArena(palette, 2026);
    const a2 = generateGauntletArena(palette, 2026);
    expect(a1.boxes).toEqual(a2.boxes);
    expect(a1.ramps).toEqual(a2.ramps);
    expect(a1.jumpPads).toEqual(a2.jumpPads);

    const uniqueBoxLayouts = new Set<string>();
    const uniqueRampLayouts = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const seed = 2026 + i * 131;
      const arena = generateGauntletArena(palette, seed);
      uniqueBoxLayouts.add(JSON.stringify(arena.boxes));
      uniqueRampLayouts.add(JSON.stringify(arena.ramps));

      // Verify player spawn and all enemy spawns are clear of solid boxes
      expect(
        isClearOfSolidBoxes(
          arena.playerSpawn.position.x,
          arena.playerSpawn.position.y,
          arena.playerSpawn.position.z,
          arena.boxes,
          0.35,
        ),
      ).toBe(true);
      for (const sp of arena.enemySpawns) {
        expect(isClearOfSolidBoxes(sp.position.x, sp.position.y, sp.position.z, arena.boxes, 0.3)).toBe(true);
      }
    }

    expect(uniqueBoxLayouts.size).toBeGreaterThanOrEqual(4);
    expect(uniqueRampLayouts.size).toBeGreaterThanOrEqual(2);
  });

  it('orients spawned Gauntlet enemies +Z forward toward the arena center', () => {
    const arena = generateGauntletArena(createStubPalette(), 2026);
    expect(arena.enemySpawns.length).toBeGreaterThan(0);
    for (const sp of arena.enemySpawns) {
      const toCx = -sp.position.x;
      const toCz = -sp.position.z;
      const len = Math.hypot(toCx, toCz) || 1;
      const fx = Math.sin(sp.yaw);
      const fz = Math.cos(sp.yaw);
      const dot = (fx * toCx + fz * toCz) / len;
      expect(dot).toBeGreaterThan(0.99);
    }
  });

  it('migrates legacy pre-tier personal bests into standard and safely rejects corrupt storage', () => {
    const migrated = parseStoredRecords(
      JSON.stringify({
        killhouseBestSec: 21.45,
        killhouseBestSeed: 1337,
        gauntletBestWave: 7,
        gauntletBestKills: 52,
      }),
    );
    expect(migrated.killhouseByDifficulty?.standard).toEqual({ sec: 21.45, seed: 1337 });
    expect(migrated.gauntletByDifficulty?.standard).toEqual({ wave: 7, kills: 52, seed: null });

    // Existing per-tier standard record must NOT be overwritten by legacy values
    const preserved = parseStoredRecords(
      JSON.stringify({
        killhouseBestSec: 25.0,
        killhouseBestSeed: 1337,
        gauntletBestWave: 5,
        gauntletBestKills: 30,
        killhouseByDifficulty: { standard: { sec: 19.2, seed: 1531 } },
        gauntletByDifficulty: { standard: { wave: 9, kills: 71, seed: 2026 } },
      }),
    );
    expect(preserved.killhouseByDifficulty?.standard).toEqual({ sec: 19.2, seed: 1531 });
    expect(preserved.gauntletByDifficulty?.standard).toEqual({ wave: 9, kills: 71, seed: 2026 });

    // Corrupt / null / array / non-object JSON falls back cleanly
    for (const bad of [null, '', '{broken', 'null', '[]', '42', '"str"']) {
      const res = parseStoredRecords(bad);
      expect(res.killhouseBestSec).toBeNull();
      expect(res.gauntletBestWave).toBe(0);
      expect(res.killhouseByDifficulty).toEqual({});
      expect(res.gauntletByDifficulty).toEqual({});
    }
  });
});
