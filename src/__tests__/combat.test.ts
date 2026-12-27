import { describe, expect, it } from 'vitest';
import {
  CARBINE_ADS_SENS_SCALE,
  InputManager,
  SNIPER_ADS_SENS_SCALE,
  computeAdsSensitivityScale,
} from '../engine/InputManager';
import { PlayerController } from '../engine/PlayerController';
import type { ColliderBox } from '../engine/types';
import { WeaponSystem } from '../weapons/WeaponSystem';

function createMockInput() {
  const down = new Set<string>();
  const pressed = new Set<string>();
  let mouseDx = 0;
  let mouseDy = 0;
  const settings = {
    sensitivity: 1.0,
    fov: 90,
    volume: 0.7,
    leanMode: 'hold' as const,
    invertY: false,
  };
  const mock = {
    isDown: (code: string) => down.has(code),
    wasPressed: (code: string) => pressed.has(code),
    consumeMouseDelta: (out?: { dx: number; dy: number }) => {
      const dx = mouseDx;
      const dy = mouseDy;
      mouseDx = 0;
      mouseDy = 0;
      if (out) {
        out.dx = dx;
        out.dy = dy;
        return out;
      }
      return { dx, dy };
    },
    getSettings: () => ({ ...settings }),
    getSettingsReadonly: () => settings,
  };
  return {
    input: mock as unknown as InputManager,
    setKey: (code: string, isDown: boolean, isPressed = false) => {
      if (isDown) down.add(code);
      else down.delete(code);
      if (isPressed) pressed.add(code);
      else pressed.delete(code);
    },
    addMouseDelta: (dx: number, dy: number) => {
      mouseDx += dx;
      mouseDy += dy;
    },
    clearPressed: () => pressed.clear(),
  };
}

describe('Combat & Movement Fixes', () => {
  const floor: ColliderBox = {
    minX: -50,
    minY: -1,
    minZ: -50,
    maxX: 50,
    maxY: 0,
    maxZ: 50,
  };
  const level = { boxes: [floor], ramps: [], jumpPads: [] };

  it('includes camera recoil pitch in both getViewEuler() and getCameraBasis()', () => {
    const player = new PlayerController(null);
    player.reset({ position: { x: 0, y: 0, z: 0 }, yaw: 0 }, 'killhouse');

    player.addCameraRecoil(0.04, 0.08);
    const euler = player.getViewEuler();
    const basis = player.getCameraBasis();

    expect(euler.pitch).toBeCloseTo(0.04, 6);
    expect(basis.forward.y).toBeCloseTo(Math.sin(euler.pitch), 6);
    expect(basis.forward.z).toBeCloseTo(-Math.cos(euler.pitch), 6);
  });

  it('requires a fresh crouchPressed edge to initiate Gauntlet slides (no auto-chaining)', () => {
    const { input, setKey, clearPressed } = createMockInput();
    const player = new PlayerController(null);
    player.reset({ position: { x: 0, y: 0, z: 0 }, yaw: 0 }, 'gauntlet');

    // Accelerate while sprinting forward to > 6.5 m/s
    setKey('KeyW', true);
    setKey('ShiftLeft', true);
    for (let i = 0; i < 60; i++) {
      player.update(1 / 120, input, level);
    }
    expect(player.getSpeed()).toBeGreaterThan(6.5);

    // Holding Ctrl without a fresh press edge must NOT start a slide
    setKey('ControlLeft', true, false);
    player.update(1 / 120, input, level);
    expect(player.isSliding()).toBe(false);

    // Fresh press edge starts slide
    setKey('ControlLeft', true, true);
    player.update(1 / 120, input, level);
    clearPressed();
    expect(player.isSliding()).toBe(true);

    // Advance past slide duration + cooldown while keeping Ctrl + Shift held
    for (let i = 0; i < 200; i++) {
      player.update(1 / 120, input, level);
    }
    expect(player.isSliding()).toBe(false);
  });

  it('PlayerController.heal() clamps at maxHealth and does not revive dead players', () => {
    const { input } = createMockInput();
    const player = new PlayerController(null);
    player.reset({ position: { x: 0, y: 0, z: 0 }, yaw: 0 }, 'gauntlet');

    player.takeDamage(50);
    expect(player.getHealth()).toBe(50);
    player.heal(15);
    expect(player.getHealth()).toBe(65);
    player.heal(100);
    expect(player.getHealth()).toBe(100);

    // Advance past 0.35s post-hit invulnerability grace period
    for (let i = 0; i < 8; i++) {
      player.update(0.05, input, level);
    }

    player.takeDamage(120);
    expect(player.getHealth()).toBe(0);
    expect(player.isAlive()).toBe(false);
    player.heal(35);
    expect(player.getHealth()).toBe(0);
  });

  it('scales mouse sensitivity smoothly for carbine ADS and sniper zoom', () => {
    expect(computeAdsSensitivityScale(0, 'carbine')).toBeCloseTo(1.0, 6);
    expect(computeAdsSensitivityScale(0, 'sniper')).toBeCloseTo(1.0, 6);
    expect(computeAdsSensitivityScale(1, 'carbine')).toBeCloseTo(CARBINE_ADS_SENS_SCALE, 6);
    expect(computeAdsSensitivityScale(1, 'sniper')).toBeCloseTo(SNIPER_ADS_SENS_SCALE, 6);
    expect(CARBINE_ADS_SENS_SCALE).toBeGreaterThanOrEqual(0.7);
    expect(CARBINE_ADS_SENS_SCALE).toBeLessThanOrEqual(0.75);
    expect(SNIPER_ADS_SENS_SCALE).toBeGreaterThanOrEqual(0.42);
    expect(SNIPER_ADS_SENS_SCALE).toBeLessThanOrEqual(0.5);
    expect(computeAdsSensitivityScale(0.5, 'carbine')).toBeCloseTo(0.86, 6);
    expect(computeAdsSensitivityScale(0.5, 'sniper')).toBeCloseTo(0.725, 6);

    const { input, addMouseDelta } = createMockInput();
    const hipPlayer = new PlayerController(null);
    hipPlayer.reset({ position: { x: 0, y: 0, z: 0 }, yaw: 0 }, 'gauntlet');
    addMouseDelta(100, 0);
    hipPlayer.update(0.016, input, level, { lookSensitivityScale: 1.0 });
    const hipYaw = hipPlayer.getViewEuler().yaw;

    const scopedPlayer = new PlayerController(null);
    scopedPlayer.reset({ position: { x: 0, y: 0, z: 0 }, yaw: 0 }, 'gauntlet');
    addMouseDelta(100, 0);
    scopedPlayer.update(0.016, input, level, { lookSensitivityScale: SNIPER_ADS_SENS_SCALE });
    const scopedYaw = scopedPlayer.getViewEuler().yaw;

    expect(scopedYaw / hipYaw).toBeCloseTo(SNIPER_ADS_SENS_SCALE, 6);
  });

  it('grants a 0.35s post-hit damage grace window preventing same-frame insta-delete', () => {
    const { input } = createMockInput();
    const player = new PlayerController(null);
    player.reset({ position: { x: 0, y: 0, z: 0 }, yaw: 0 }, 'gauntlet');

    player.takeDamage(16);
    expect(player.getHealth()).toBe(84);

    // Immediate back-to-back hits inside 0.35s grace window deal 0 damage
    player.takeDamage(16);
    player.takeDamage(16);
    expect(player.getHealth()).toBe(84);

    // Still protected at 0.30s
    for (let i = 0; i < 6; i++) player.update(0.05, input, level);
    player.takeDamage(16);
    expect(player.getHealth()).toBe(84);

    // Vulnerable again after >= 0.35s
    player.update(0.05, input, level);
    player.update(0.02, input, level);
    player.takeDamage(16);
    expect(player.getHealth()).toBe(68);
  });

  it('aligns sniper zero-spread lock to adsProgress >= 0.815', () => {
    const weapon = new WeaponSystem('sniper');
    const stepAds = (steps: number) => {
      for (let i = 0; i < steps; i++) {
        weapon.update(
          0.01,
          {
            firePressed: false,
            adsHeld: true,
            reloadPressed: false,
            speed: 0,
            grounded: true,
            sliding: false,
          },
          { onFire: () => {} },
        );
      }
      return weapon.getSnapshot();
    };

    // adsTime = 0.18s -> 0.14s gives adsProgress ~ 0.778..0.79 (< 0.815)
    const before = stepAds(14);
    expect(before.adsProgress).toBeLessThan(0.815);
    expect(before.spreadRad).toBeGreaterThan(0);

    // 1 more 0.01s tick -> adsProgress ~ 0.833 (>= 0.815)
    const locked = stepAds(1);
    expect(locked.adsProgress).toBeGreaterThanOrEqual(0.815);
    expect(locked.spreadRad).toBe(0);
  });

  it('queues sniper reload during bolt cycle without cancelling the bolt animation', () => {
    const weapon = new WeaponSystem('sniper');

    // Fire one round -> enters 'bolting' with 4/5 ammo
    weapon.update(
      0.01,
      {
        firePressed: true,
        adsHeld: false,
        reloadPressed: false,
        speed: 0,
        grounded: true,
        sliding: false,
      },
      { onFire: () => {} },
    );
    expect(weapon.getState()).toBe('bolting');

    // Press R mid-bolt -> stays in 'bolting' instead of cancelling immediately
    weapon.update(
      0.05,
      {
        firePressed: false,
        adsHeld: false,
        reloadPressed: true,
        speed: 0,
        grounded: true,
        sliding: false,
      },
      { onFire: () => {} },
    );
    expect(weapon.getState()).toBe('bolting');

    // Advance past boltDuration (0.86s) -> transitions automatically into 'reloading'
    for (let i = 0; i < 10; i++) {
      weapon.update(
        0.1,
        {
          firePressed: false,
          adsHeld: false,
          reloadPressed: false,
          speed: 0,
          grounded: true,
          sliding: false,
        },
        { onFire: () => {} },
      );
    }
    expect(weapon.getState()).toBe('reloading');
  });
});
