import type * as THREE from 'three';

export type GameMode = 'killhouse' | 'gauntlet';
export type AppScreen = 'menu' | 'playing' | 'paused' | 'replay' | 'summary';
export type WeaponId = 'carbine' | 'sniper';
export type HitZone = 'head' | 'upper_torso' | 'lower_body';
export type LeanMode = 'hold' | 'toggle';
export type EnemyArchetype = 'sentinel' | 'rusher' | 'marksman';
export type DifficultyTier = 'zen' | 'standard' | 'hard' | 'extreme';

export const DIFFICULTY_TIERS: readonly DifficultyTier[] = ['zen', 'standard', 'hard', 'extreme'];

export interface DifficultyConfig {
  id: DifficultyTier;
  label: string;
  shortDesc: string;
  enemiesShoot: boolean;
  telegraphMultiplier: number;
  telegraphFloorSec: number;
  recoverMultiplier: number;
  readyTimeMultiplier: number;
  spreadMultiplier: number;
  firstShotSpreadMultiplier: number;
  damageMultiplier: number;
  maxAttackersWave1: number;
  maxAttackersLater: number;
  maxAttackersKillhouse: number;
  telegraphStaggerSec: number;
  spawnGraceSec: number;
  headshotHealHp: number;
  waveClearHealHp: number;
  postHitGraceSec: number;
}

export const DIFFICULTY_CONFIGS: Record<DifficultyTier, DifficultyConfig> = {
  zen: {
    id: 'zen',
    label: 'ZEN',
    shortDesc: 'Passive targets · Pure aim & flow',
    enemiesShoot: false,
    telegraphMultiplier: 1,
    telegraphFloorSec: 1,
    recoverMultiplier: 1,
    readyTimeMultiplier: 1,
    spreadMultiplier: 1,
    firstShotSpreadMultiplier: 1,
    damageMultiplier: 0,
    maxAttackersWave1: 0,
    maxAttackersLater: 0,
    maxAttackersKillhouse: 0,
    telegraphStaggerSec: 1,
    spawnGraceSec: 1.8,
    headshotHealHp: 20,
    waveClearHealHp: 50,
    postHitGraceSec: 0.35,
  },
  standard: {
    id: 'standard',
    label: 'STANDARD',
    shortDesc: 'Balanced gunfights · Forgiving damage',
    enemiesShoot: true,
    telegraphMultiplier: 0.9,
    telegraphFloorSec: 0.7,
    recoverMultiplier: 1.0,
    readyTimeMultiplier: 1.0,
    spreadMultiplier: 1.0,
    firstShotSpreadMultiplier: 1.0,
    damageMultiplier: 1.0,
    maxAttackersWave1: 1,
    maxAttackersLater: 2,
    maxAttackersKillhouse: 2,
    telegraphStaggerSec: 0.4,
    spawnGraceSec: 1.8,
    headshotHealHp: 15,
    waveClearHealHp: 35,
    postHitGraceSec: 0.35,
  },
  hard: {
    id: 'hard',
    label: 'HARD',
    shortDesc: 'Faster locks · Tighter aim · 2–3 attackers',
    enemiesShoot: true,
    telegraphMultiplier: 0.65,
    telegraphFloorSec: 0.55,
    recoverMultiplier: 0.72,
    readyTimeMultiplier: 0.75,
    spreadMultiplier: 0.55,
    firstShotSpreadMultiplier: 0.5,
    damageMultiplier: 1.5,
    maxAttackersWave1: 2,
    maxAttackersLater: 3,
    maxAttackersKillhouse: 3,
    telegraphStaggerSec: 0.25,
    spawnGraceSec: 1.2,
    headshotHealHp: 8,
    waveClearHealHp: 20,
    postHitGraceSec: 0.25,
  },
  extreme: {
    id: 'extreme',
    label: 'EXTREME',
    shortDesc: 'Pinpoint lasers · High lethality · Max 3 attackers',
    enemiesShoot: true,
    telegraphMultiplier: 0.4,
    telegraphFloorSec: 0.45,
    recoverMultiplier: 0.48,
    readyTimeMultiplier: 0.52,
    spreadMultiplier: 0.14,
    firstShotSpreadMultiplier: 0.1,
    damageMultiplier: 2.25,
    maxAttackersWave1: 2,
    maxAttackersLater: 3,
    maxAttackersKillhouse: 3,
    telegraphStaggerSec: 0.16,
    spawnGraceSec: 0.8,
    headshotHealHp: 5,
    waveClearHealHp: 10,
    postHitGraceSec: 0.18,
  },
};

export interface Settings {
  sensitivity: number;
  fov: number;
  volume: number;
  leanMode: LeanMode;
  invertY: boolean;
  difficulty: DifficultyTier;
}

export interface KillhouseRecord {
  sec: number;
  seed: number | null;
}

export interface GauntletRecord {
  wave: number;
  kills: number;
  seed: number | null;
}

export interface PersonalBests {
  killhouseBestSec: number | null;
  killhouseBestSeed?: number | null;
  gauntletBestWave: number;
  gauntletBestKills: number;
  killhouseByDifficulty?: Partial<Record<DifficultyTier, KillhouseRecord>>;
  gauntletByDifficulty?: Partial<Record<DifficultyTier, GauntletRecord>>;
}

export interface RunStats {
  mode: GameMode;
  difficulty: DifficultyTier;
  timeSec: number;
  wave: number;
  kills: number;
  headshots: number;
  shotsFired: number;
  shotsHit: number;
  victory: boolean;
  isNewBest: boolean;
  seed?: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface ColliderBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  tag?: 'concrete' | 'slate' | 'metal' | 'cover';
}

export interface ColliderOBB {
  x: number;
  z: number;
  minY: number;
  maxY: number;
  halfW: number;
  halfD: number;
  yaw: number;
  tag?: 'concrete' | 'slate' | 'metal' | 'cover';
}

export interface ColliderRamp {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  lowY: number;
  highY: number;
  direction: '+x' | '-x' | '+z' | '-z';
}

export interface JumpPad {
  x: number;
  y: number;
  z: number;
  radius: number;
  launchVelocity: Vec3Like;
}

export interface FinishZone {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  center: Vec3Like;
}

export interface StartLine {
  axis: 'x' | 'z';
  value: number;
  direction: 1 | -1;
}

export interface EnemySpawnPoint {
  position: Vec3Like;
  yaw: number;
  archetype: EnemyArchetype;
  patrolOffset?: Vec3Like;
  coverHeight?: number;
  spawnGraceSec?: number;
}

export interface LevelGeometryData {
  group: THREE.Group;
  boxes: ColliderBox[];
  ramps: ColliderRamp[];
  obbs: ColliderOBB[];
  jumpPads: JumpPad[];
  playerSpawn: { position: Vec3Like; yaw: number };
  enemySpawns: EnemySpawnPoint[];
  startLine?: StartLine;
  finishZone?: FinishZone;
  menuOrbitCenter: Vec3Like;
  menuOrbitRadius: number;
  seed?: number;
}

export interface MaterialPalette {
  concrete: THREE.MeshStandardMaterial;
  floor: THREE.MeshStandardMaterial;
  slate: THREE.MeshStandardMaterial;
  ochre: THREE.MeshStandardMaterial;
  jumpPad: THREE.ShaderMaterial;
  enemyBody: THREE.MeshStandardMaterial;
  enemyHead: THREE.MeshStandardMaterial;
  enemyGlint: THREE.MeshBasicMaterial;
  skyMaterial: THREE.ShaderMaterial;
  update(time: number): void;
  dispose(): void;
}

export interface HitResult {
  hit: boolean;
  point: Vec3Like;
  normal: Vec3Like;
  distance: number;
  enemyId?: number;
  hitZone?: HitZone;
}

export interface EnemySnapshot {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  alive: boolean;
  telegraphAlpha: number;
  legPhase: number;
  archetype: EnemyArchetype;
}

export type ReplayAudioCue =
  | 'carbine'
  | 'sniper'
  | 'bolt0'
  | 'bolt1'
  | 'bolt2'
  | 'bolt3'
  | 'hitBody'
  | 'hitHead'
  | 'enemyShot';

export type ReplayEvent =
  | { type: 'shot'; time: number; start: Vec3Like; end: Vec3Like; isEnemy: boolean }
  | { type: 'shatter'; time: number; position: Vec3Like; impulse: Vec3Like; isHeadshot: boolean; count: number }
  | { type: 'hitmarker'; time: number; isHeadshot: boolean }
  | { type: 'audio'; time: number; cue: ReplayAudioCue };

export interface ReplayFrame {
  time: number;
  px: number;
  py: number;
  pz: number;
  yaw: number;
  pitch: number;
  roll: number;
  leanOffset: number;
  fov: number;
  weaponId: WeaponId;
  adsProgress: number;
  scopeAlpha?: number;
  recoilZ: number;
  recoilPitch: number;
  boltProgress: number;
  muzzleFlash: number;
  enemies: EnemySnapshot[];
}

export interface HudState {
  mode: GameMode;
  difficulty: DifficultyTier;
  seed?: number;
  timerSec: number;
  timerRunning: boolean;
  targetsRemaining: number;
  targetsTotal: number;
  wave: number;
  kills: number;
  health: number;
  maxHealth: number;
  ammo: number;
  magSize: number;
  reloading: boolean;
  weaponId: WeaponId;
  spreadPx: number;
  adsProgress: number;
  scopeAlpha: number;
  hitmarkerAlpha: number;
  hitmarkerHeadshot: boolean;
  damageFlashAlpha: number;
  damageAngleRad: number | null;
  finishUnlocked: boolean;
  waveBreathPrompt: boolean;
  pointerLocked: boolean;
}

export interface IAudioEngine {
  init(): void;
  setVolume(v: number): void;
  setReplaySlowMo(active: boolean): void;
  setAmbientActive(active: boolean): void;
  playHitmarker(isHeadshot: boolean): void;
  playCarbineShot(): void;
  playSniperShot(): void;
  playBoltCycle(stage: 0 | 1 | 2 | 3): void;
  playEnemyTelegraph(pan: number): void;
  playEnemyShot(pan: number): void;
  playFootstep(sprinting: boolean, crouched: boolean): void;
  playSlideStart(): void;
  playJump(): void;
  playLand(intensity: number): void;
  playJumpPad(): void;
  playPlayerDamage(): void;
  playFinishChime(): void;
  playWaveChime(): void;
  dispose(): void;
}

export interface IParticleSystem {
  spawnShatter(pos: Vec3Like, impulse: Vec3Like, isHeadshot: boolean, count?: number): void;
  spawnWallImpact(pos: Vec3Like, normal: Vec3Like): void;
  spawnTracer(start: Vec3Like, end: Vec3Like, isEnemy: boolean): void;
  update(dt: number): void;
  reset(): void;
  dispose(): void;
}

export interface IWeaponStateSnapshot {
  weaponId: WeaponId;
  ammo: number;
  magSize: number;
  reloading: boolean;
  adsProgress: number;
  scopeAlpha: number;
  spreadRad: number;
  recoilZ: number;
  recoilPitch: number;
  boltProgress: number;
  muzzleFlash: number;
}

export const SENSITIVITY_MIN = 0.2;
export const SENSITIVITY_MAX = 3.0;
export const FOV_MIN = 70;
export const FOV_MAX = 110;

export const DEFAULT_SETTINGS: Settings = {
  sensitivity: 1.0,
  fov: 90,
  volume: 0.7,
  leanMode: 'hold',
  invertY: false,
  difficulty: 'standard',
};

export const SETTINGS_STORAGE_KEY = 'snap_settings_v1';
export const RECORDS_STORAGE_KEY = 'snap_records_v1';

export const DEFAULT_RECORDS: PersonalBests = {
  killhouseBestSec: null,
  killhouseBestSeed: null,
  gauntletBestWave: 0,
  gauntletBestKills: 0,
  killhouseByDifficulty: {},
  gauntletByDifficulty: {},
};
