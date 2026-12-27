import type { HitZone, IWeaponStateSnapshot, WeaponId } from '../engine/types';

export interface WeaponInput {
  firePressed: boolean;
  adsHeld: boolean;
  reloadPressed: boolean;
  speed: number;
  grounded: boolean;
  sliding: boolean;
}

export interface WeaponHooks {
  onFire: (spreadRad: number, weaponId: WeaponId) => void;
  onBoltStage?: (stage: 0 | 1 | 2 | 3) => void;
}

interface WeaponSpec {
  id: WeaponId;
  fireInterval: number;
  magSize: number;
  reloadTime: number;
  adsTime: number;
  hipSpreadRad: number;
  adsSpreadRad: number;
  adsFovTarget: number | null; // null => proportional zoom from baseFov
  adsFovScale: number;
  recoilZKick: number;
  recoilPitchKick: number;
  recoilDecay: number;
  damage: Record<HitZone, number>;
  boltDuration: number;
  boltCueTimes: readonly number[];
}

const WEAPON_SPECS: Record<WeaponId, WeaponSpec> = {
  carbine: {
    id: 'carbine',
    fireInterval: 0.14,
    magSize: 15,
    reloadTime: 1.15,
    adsTime: 0.13,
    hipSpreadRad: 0.012,
    adsSpreadRad: 0.0005,
    adsFovTarget: null,
    adsFovScale: 0.78,
    recoilZKick: 0.052,
    recoilPitchKick: 0.024,
    recoilDecay: 16,
    damage: {
      head: 150,
      upper_torso: 45,
      lower_body: 35,
    },
    boltDuration: 0,
    boltCueTimes: [],
  },
  sniper: {
    id: 'sniper',
    fireInterval: 0.86,
    magSize: 5,
    reloadTime: 1.65,
    adsTime: 0.18,
    hipSpreadRad: 0.052,
    adsSpreadRad: 0.0,
    adsFovTarget: 28,
    adsFovScale: 0.31,
    recoilZKick: 0.12,
    recoilPitchKick: 0.072,
    recoilDecay: 10,
    damage: {
      head: 200,
      upper_torso: 120,
      lower_body: 75,
    },
    boltDuration: 0.86,
    boltCueTimes: [0.18, 0.30, 0.52, 0.68],
  },
};

export type WeaponState = 'idle' | 'bolting' | 'reloading';

const SNIPER_ZERO_SPREAD_ADS = 0.815;

export class WeaponSystem {
  private weaponId: WeaponId = 'carbine';
  private state: WeaponState = 'idle';

  private ammo: number = WEAPON_SPECS.carbine.magSize;
  private fireCooldown = 0;
  private stateTimer = 0;
  private boltCueIndex = 0;

  private adsProgress = 0;
  private scopeAlpha = 0;
  private spreadRad = WEAPON_SPECS.carbine.hipSpreadRad;
  private recoilZ = 0;
  private recoilPitch = 0;
  private boltProgress = 0;
  private muzzleFlash = 0;

  private pendingReloadAfterBolt = false;

  constructor(initialWeapon: WeaponId = 'carbine') {
    this.reset(initialWeapon);
  }

  public setWeapon(id: WeaponId): void {
    if (this.weaponId === id) return;
    this.reset(id);
  }

  public reset(id: WeaponId): void {
    const spec = WEAPON_SPECS[id];
    this.weaponId = id;
    this.state = 'idle';
    this.ammo = spec.magSize;
    this.fireCooldown = 0;
    this.stateTimer = 0;
    this.boltCueIndex = 0;
    this.adsProgress = 0;
    this.scopeAlpha = 0;
    this.spreadRad = spec.hipSpreadRad;
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.boltProgress = 0;
    this.muzzleFlash = 0;
    this.pendingReloadAfterBolt = false;
  }

  private getSpec(): WeaponSpec {
    return WEAPON_SPECS[this.weaponId];
  }

  public getState(): WeaponState {
    return this.state;
  }

  public getDamageForZone(zone: HitZone, weaponId?: WeaponId): number {
    return WEAPON_SPECS[weaponId ?? this.weaponId].damage[zone];
  }

  public forceFire(): { fired: boolean; spreadRad: number; weaponId: WeaponId } {
    const spec = this.getSpec();
    if (this.ammo <= 0) {
      this.ammo = spec.magSize;
    }
    const spread = this.spreadRad;
    this.executeFire(spec);
    return { fired: true, spreadRad: spread, weaponId: this.weaponId };
  }

  private computeSpread(spec: WeaponSpec, input: WeaponInput): number {
    // Sniper center-screen accuracy lock aligned with visible scope entry
    if (this.weaponId === 'sniper' && this.adsProgress >= SNIPER_ZERO_SPREAD_ADS) {
      return 0.0;
    }

    const adsT = this.adsProgress;
    let base: number;
    if (this.weaponId === 'sniper') {
      // Steep drop toward zero across 0 -> SNIPER_ZERO_SPREAD_ADS
      const norm = Math.min(1, adsT / SNIPER_ZERO_SPREAD_ADS);
      base = spec.hipSpreadRad * (1 - norm) * (1 - norm);
    } else {
      base = spec.hipSpreadRad + (spec.adsSpreadRad - spec.hipSpreadRad) * adsT;
    }

    // Movement / airborne / slide bloom (strongly damped while ADS on carbine)
    const moveFactor = Math.min(1, input.speed / 10);
    const hipWeight = 1 - adsT;
    let bloom = moveFactor * 0.008 * hipWeight;
    if (!input.grounded) {
      bloom += (this.weaponId === 'sniper' ? 0.025 : 0.014) * (0.25 + 0.75 * hipWeight);
    }
    if (input.sliding) {
      bloom += 0.005 * hipWeight;
    }

    // Slight recoil follow-up bloom on rapid carbine taps
    const recoilBloom = this.recoilPitch * (this.weaponId === 'carbine' ? 0.25 : 0);

    return base + bloom + recoilBloom;
  }

  private updateScopeAlpha(): void {
    if (this.weaponId === 'sniper') {
      // Ramps 0 -> 1 cleanly across adsProgress 0.78 -> 0.88
      if (this.adsProgress <= 0.78) {
        this.scopeAlpha = 0;
      } else if (this.adsProgress >= 0.88) {
        this.scopeAlpha = 1;
      } else {
        this.scopeAlpha = (this.adsProgress - 0.78) / 0.1;
      }
    } else {
      this.scopeAlpha = 0;
    }
  }

  private executeFire(spec: WeaponSpec): void {
    this.ammo = Math.max(0, this.ammo - 1);
    this.fireCooldown = spec.fireInterval;
    this.recoilZ = Math.min(0.16, this.recoilZ + spec.recoilZKick);
    this.recoilPitch = Math.min(0.12, this.recoilPitch + spec.recoilPitchKick);
    this.muzzleFlash = 1.0;

    if (this.weaponId === 'sniper') {
      if (this.ammo > 0) {
        this.state = 'bolting';
        this.stateTimer = 0;
        this.boltCueIndex = 0;
        this.boltProgress = 0;
        this.pendingReloadAfterBolt = false;
      } else {
        // Automatic tactical reload when the final round is spent
        this.state = 'reloading';
        this.stateTimer = 0;
        this.boltProgress = 0;
        this.pendingReloadAfterBolt = false;
      }
    } else if (this.ammo === 0) {
      // Carbine auto-reloads cleanly on empty mag
      this.state = 'reloading';
      this.stateTimer = 0;
    }
  }

  private startReload(spec: WeaponSpec): void {
    if (this.state === 'reloading' || this.ammo >= spec.magSize) return;
    this.state = 'reloading';
    this.stateTimer = 0;
    this.boltProgress = 0;
    this.pendingReloadAfterBolt = false;
  }

  public update(dt: number, input: WeaponInput, hooks: WeaponHooks): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    const spec = this.getSpec();

    if (this.fireCooldown > 0) {
      this.fireCooldown = Math.max(0, this.fireCooldown - safeDt);
    }

    // Smooth ADS progression (drop out of ADS slightly during active reload)
    const wantAds = input.adsHeld && this.state !== 'reloading';
    const adsRate = 1 / spec.adsTime;
    if (wantAds) {
      this.adsProgress = Math.min(1, this.adsProgress + safeDt * adsRate);
    } else {
      // Slightly snappier out-of-ADS feel
      this.adsProgress = Math.max(0, this.adsProgress - safeDt * adsRate * 1.15);
    }
    this.updateScopeAlpha();

    // Update current state machine
    if (this.state === 'reloading') {
      this.stateTimer += safeDt;
      if (this.stateTimer >= spec.reloadTime) {
        this.ammo = spec.magSize;
        this.state = 'idle';
        this.stateTimer = 0;
      }
    } else if (this.state === 'bolting') {
      if (input.reloadPressed && this.ammo < spec.magSize) {
        this.pendingReloadAfterBolt = true;
      }
      this.stateTimer += safeDt;
      this.boltProgress = Math.min(1, this.stateTimer / spec.boltDuration);

      while (
        this.boltCueIndex < spec.boltCueTimes.length &&
        this.stateTimer >= spec.boltCueTimes[this.boltCueIndex]
      ) {
        hooks.onBoltStage?.(this.boltCueIndex as 0 | 1 | 2 | 3);
        this.boltCueIndex++;
      }

      if (this.stateTimer >= spec.boltDuration) {
        this.boltProgress = 0;
        this.boltCueIndex = 0;
        if (this.pendingReloadAfterBolt || this.ammo <= 0) {
          this.startReload(spec);
        } else {
          this.state = 'idle';
          this.stateTimer = 0;
        }
      }
    } else {
      // idle
      this.boltProgress = 0;
      if (input.reloadPressed && this.ammo < spec.magSize) {
        this.startReload(spec);
      }
    }

    // Recompute spread BEFORE firing so the shot uses exact current ADS/quickscope state
    this.spreadRad = this.computeSpread(spec, input);

    // Handle semi-auto / bolt trigger
    if (input.firePressed) {
      if (this.state === 'idle' && this.fireCooldown <= 0) {
        if (this.ammo > 0) {
          const shotSpread = this.spreadRad;
          this.executeFire(spec);
          hooks.onFire(shotSpread, this.weaponId);
        } else {
          this.startReload(spec);
        }
      }
    }

    // Exponential decay for recoil & muzzle flash
    const recoilDecay = Math.exp(-spec.recoilDecay * safeDt);
    this.recoilZ *= recoilDecay;
    this.recoilPitch *= recoilDecay;
    if (this.recoilZ < 0.0001) this.recoilZ = 0;
    if (this.recoilPitch < 0.0001) this.recoilPitch = 0;

    if (this.muzzleFlash > 0) {
      this.muzzleFlash = Math.max(0, this.muzzleFlash - safeDt * 18.0);
    }
  }

  public getSnapshot(): IWeaponStateSnapshot {
    const spec = this.getSpec();
    return {
      weaponId: this.weaponId,
      ammo: this.ammo,
      magSize: spec.magSize,
      reloading: this.state === 'reloading',
      adsProgress: this.adsProgress,
      scopeAlpha: this.scopeAlpha,
      spreadRad: this.spreadRad,
      recoilZ: this.recoilZ,
      recoilPitch: this.recoilPitch,
      boltProgress: this.boltProgress,
      muzzleFlash: this.muzzleFlash,
    };
  }

  public getTargetFov(baseFov: number): number {
    const spec = this.getSpec();
    const zoomTarget =
      spec.adsFovTarget !== null ? Math.min(baseFov, spec.adsFovTarget) : baseFov * spec.adsFovScale;
    const t = this.adsProgress;
    const smooth = t * t * (3 - 2 * t);
    return baseFov + (zoomTarget - baseFov) * smooth;
  }

  public getCrosshairSpreadPx(viewportHeight: number, fovDeg: number): number {
    if (this.spreadRad <= 0) return 0;
    const clampedFov = Math.max(10, Math.min(140, fovDeg));
    const halfFovRad = (clampedFov * Math.PI) / 360;
    const tanHalf = Math.tan(halfFovRad);
    if (tanHalf <= 1e-5) return 0;
    const px = (Math.tan(this.spreadRad) / tanHalf) * (viewportHeight * 0.5);
    return Math.min(viewportHeight * 0.25, Math.max(0, px));
  }
}
