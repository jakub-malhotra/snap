import * as THREE from 'three';
import { AudioEngine } from '../audio/AudioEngine';
import { EnemyManager } from '../entities/EnemyManager';
import { GauntletWaveDirector, generateGauntletArena } from '../modes/GauntletMode';
import { KillhouseController, generateKillhouse } from '../modes/KillhouseMode';
import { ReplaySystem } from '../replay/ReplaySystem';
import { UIManager } from '../ui/UIManager';
import { WeaponModels } from '../weapons/WeaponModels';
import { WeaponSystem } from '../weapons/WeaponSystem';
import { InputManager, computeAdsSensitivityScale } from './InputManager';
import { createMaterialPalette, createSkyDome } from './Materials';
import { ParticleSystem } from './Particles';
import { raycastWorld } from './Physics';
import { PlayerController, type PlayerCameraBasis } from './PlayerController';
import {
  DEFAULT_RECORDS,
  DIFFICULTY_CONFIGS,
  DIFFICULTY_TIERS,
  RECORDS_STORAGE_KEY,
  type AppScreen,
  type DifficultyTier,
  type GameMode,
  type GauntletRecord,
  type HitResult,
  type HudState,
  type IWeaponStateSnapshot,
  type KillhouseRecord,
  type LevelGeometryData,
  type MaterialPalette,
  type PersonalBests,
  type ReplayEvent,
  type ReplayFrame,
  type RunStats,
  type Settings,
  type Vec3Like,
  type WeaponId,
} from './types';

const FIXED_DT = 1 / 120;
const REPLAY_TICK_DT = 1 / 60;
const MAX_FRAME_DT = 0.05;
const MAX_SHOT_DIST = 180;
const KILLHOUSE_SEED_BASE = 1337;
const GAUNTLET_SEED_BASE = 2026;

const SUN_DIR = new THREE.Vector3(0.48, 0.72, 0.5).normalize();

export interface SnapDebugInterface {
  readonly screen: AppScreen;
  readonly mode: GameMode;
  readonly fps: number;
  readonly playerPos: Vec3Like;
  readonly ammo: number;
  readonly magSize: number;
  readonly health: number;
  readonly targetsRemaining: number;
  readonly wave: number;
  readonly kills: number;
  readonly settings: Settings;
  readonly pointerLocked: boolean;
  readonly scopeAlpha: number;
  readonly adsProgress: number;
  readonly replayActive: boolean;
  readonly enemiesAlive: number;
  triggerReplay(): boolean;
  skipReplay(): void;
  simulateFire(): boolean;
  setAds(active: boolean): void;
  setPause(paused: boolean): void;
  getCanvasStats(): { width: number; height: number; nonBlank: boolean };
}

declare global {
  interface Window {
    __SNAP_DEBUG__?: SnapDebugInterface;
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function computeSniperScopeAlpha(adsProgress: number): number {
  if (adsProgress <= 0.78) return 0;
  if (adsProgress >= 0.88) return 1;
  return (adsProgress - 0.78) / 0.1;
}

function cloneDefaultRecords(): PersonalBests {
  return {
    ...DEFAULT_RECORDS,
    killhouseByDifficulty: {},
    gauntletByDifficulty: {},
  };
}

export function parseStoredRecords(raw: string | null): PersonalBests {
  if (!raw) {
    return cloneDefaultRecords();
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PersonalBests> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return cloneDefaultRecords();
    }

    const killhouseByDifficulty: Partial<Record<DifficultyTier, KillhouseRecord>> = {};
    const gauntletByDifficulty: Partial<Record<DifficultyTier, GauntletRecord>> = {};

    if (
      parsed.killhouseByDifficulty &&
      typeof parsed.killhouseByDifficulty === 'object' &&
      !Array.isArray(parsed.killhouseByDifficulty)
    ) {
      for (const tier of DIFFICULTY_TIERS) {
        const rec = parsed.killhouseByDifficulty[tier];
        if (rec && typeof rec.sec === 'number' && Number.isFinite(rec.sec) && rec.sec > 0) {
          killhouseByDifficulty[tier] = {
            sec: rec.sec,
            seed: typeof rec.seed === 'number' && Number.isFinite(rec.seed) ? Math.floor(rec.seed) : null,
          };
        }
      }
    }
    if (
      parsed.gauntletByDifficulty &&
      typeof parsed.gauntletByDifficulty === 'object' &&
      !Array.isArray(parsed.gauntletByDifficulty)
    ) {
      for (const tier of DIFFICULTY_TIERS) {
        const rec = parsed.gauntletByDifficulty[tier];
        if (rec && typeof rec.wave === 'number' && Number.isFinite(rec.wave) && rec.wave >= 0) {
          gauntletByDifficulty[tier] = {
            wave: Math.floor(rec.wave),
            kills:
              typeof rec.kills === 'number' && Number.isFinite(rec.kills) && rec.kills >= 0
                ? Math.floor(rec.kills)
                : 0,
            seed: typeof rec.seed === 'number' && Number.isFinite(rec.seed) ? Math.floor(rec.seed) : null,
          };
        }
      }
    }

    const killhouseBestSec =
      typeof parsed.killhouseBestSec === 'number' &&
      Number.isFinite(parsed.killhouseBestSec) &&
      parsed.killhouseBestSec > 0
        ? parsed.killhouseBestSec
        : null;
    const killhouseBestSeed =
      typeof parsed.killhouseBestSeed === 'number' &&
      Number.isFinite(parsed.killhouseBestSeed)
        ? Math.floor(parsed.killhouseBestSeed)
        : null;
    const gauntletBestWave =
      typeof parsed.gauntletBestWave === 'number' &&
      Number.isFinite(parsed.gauntletBestWave) &&
      parsed.gauntletBestWave >= 0
        ? Math.floor(parsed.gauntletBestWave)
        : 0;
    const gauntletBestKills =
      typeof parsed.gauntletBestKills === 'number' &&
      Number.isFinite(parsed.gauntletBestKills) &&
      parsed.gauntletBestKills >= 0
        ? Math.floor(parsed.gauntletBestKills)
        : 0;

    // Backfill legacy pre-tier personal bests into 'standard' so returning players never overwrite them
    if (!killhouseByDifficulty.standard && killhouseBestSec !== null) {
      killhouseByDifficulty.standard = { sec: killhouseBestSec, seed: killhouseBestSeed };
    }
    if (!gauntletByDifficulty.standard && (gauntletBestWave > 0 || gauntletBestKills > 0)) {
      gauntletByDifficulty.standard = {
        wave: gauntletBestWave,
        kills: gauntletBestKills,
        seed: null,
      };
    }

    return {
      killhouseBestSec,
      killhouseBestSeed,
      gauntletBestWave,
      gauntletBestKills,
      killhouseByDifficulty,
      gauntletByDifficulty,
    };
  } catch {
    return cloneDefaultRecords();
  }
}

function loadRecords(): PersonalBests {
  try {
    if (typeof localStorage === 'undefined') {
      return cloneDefaultRecords();
    }
    return parseStoredRecords(localStorage.getItem(RECORDS_STORAGE_KEY));
  } catch {
    return cloneDefaultRecords();
  }
}

function saveRecords(records: PersonalBests): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(RECORDS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

function disposeLevelGroup(level: LevelGeometryData | null): void {
  if (!level) return;
  const seenGeos = new Set<THREE.BufferGeometry>();
  const seenMats = new Set<THREE.Material>();

  level.group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && !seenGeos.has(mesh.geometry)) {
      seenGeos.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    // Only dispose non-palette transient materials attached via userData if marked,
    // keeping shared palette materials intact.
    if (mesh.userData && mesh.userData.disposeMaterial && mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!seenMats.has(m)) {
          seenMats.add(m);
          m.dispose();
        }
      }
    }
  });
}

export class Engine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;

  private readonly worldScene: THREE.Scene;
  private readonly worldCamera: THREE.PerspectiveCamera;
  private readonly viewmodelScene: THREE.Scene;
  private readonly viewmodelCamera: THREE.PerspectiveCamera;

  private readonly worldSun: THREE.DirectionalLight;
  private readonly worldSunTarget: THREE.Object3D;
  private readonly skyDome: THREE.Mesh;

  private readonly palette: MaterialPalette;
  private readonly input: InputManager;
  private readonly audio: AudioEngine;
  private readonly particles: ParticleSystem;
  private readonly player: PlayerController;
  private readonly weaponSystem: WeaponSystem;
  private readonly weaponModels: WeaponModels;
  private readonly enemyManager: EnemyManager;
  private readonly killhouseCtrl: KillhouseController;
  private readonly waveDirector: GauntletWaveDirector;
  private readonly replay: ReplaySystem;
  private readonly ui: UIManager;

  private currentLevel: LevelGeometryData | null = null;
  private records: PersonalBests;
  private screen: AppScreen = 'menu';
  private mode: GameMode = 'gauntlet';
  private killhouseRunCount = 0;
  private gauntletRunCount = 0;
  private currentSeed = KILLHOUSE_SEED_BASE;
  private currentKillhouseSeed = KILLHOUSE_SEED_BASE;

  private rafId: number | null = null;
  private lastRafTime = 0;
  private simAccumulator = 0;
  private replayTickAccumulator = 0;
  private elapsedTime = 0;
  private menuOrbitAngle = 0.35;
  private fpsSmoothed = 60;
  private disposed = false;

  // Active run tracking
  private runTimeSec = 0;
  private kills = 0;
  private headshots = 0;
  private shotsFired = 0;
  private shotsHit = 0;
  private lastRunStats: RunStats | null = null;
  private runMinDifficultyIdx = DIFFICULTY_TIERS.indexOf('standard');
  private lastRecordedReplayTime = -1;

  // Feedback / HUD state
  private hitmarkerAlpha = 0;
  private hitmarkerHeadshot = false;
  private replayReturnScreen: AppScreen = 'summary';
  private replayScopeAlpha = 0;
  private replayAdsProgress = 0;
  private replayPrevWeaponId: WeaponId = 'carbine';
  private debugAdsOverride: boolean | null = null;

  // Scratch vectors & structs to avoid per-frame allocations
  private readonly tmpMuzzleLocal = new THREE.Vector3();
  private readonly tmpPixelBuf = new Uint8Array(4);
  private readonly scratchPos: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchEye: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly scratchShotDir: Vec3Like = { x: 0, y: 0, z: -1 };
  private readonly scratchEuler = { pitch: 0, yaw: 0, roll: 0 };
  private readonly scratchBasis: PlayerCameraBasis = {
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
  };
  private readonly scratchWorldHit: HitResult = {
    hit: false,
    point: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    distance: 0,
  };
  private readonly scratchEnemyHit: HitResult = {
    hit: false,
    point: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    distance: 0,
  };
  private readonly scratchReplayFrame: ReplayFrame = {
    time: 0,
    px: 0,
    py: 0,
    pz: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    leanOffset: 0,
    fov: 90,
    weaponId: 'carbine',
    adsProgress: 0,
    scopeAlpha: 0,
    recoilZ: 0,
    recoilPitch: 0,
    boltProgress: 0,
    muzzleFlash: 0,
    enemies: [],
  };
  private readonly scratchHud: HudState = {
    mode: 'gauntlet',
    difficulty: 'standard',
    seed: GAUNTLET_SEED_BASE,
    timerSec: 0,
    timerRunning: false,
    targetsRemaining: 0,
    targetsTotal: 0,
    wave: 1,
    kills: 0,
    health: 100,
    maxHealth: 100,
    ammo: 5,
    magSize: 5,
    reloading: false,
    weaponId: 'sniper',
    spreadPx: 0,
    adsProgress: 0,
    scopeAlpha: 0,
    hitmarkerAlpha: 0,
    hitmarkerHeadshot: false,
    damageFlashAlpha: 0,
    damageAngleRad: null,
    finishUnlocked: false,
    waveBreathPrompt: false,
    pointerLocked: false,
  };
  private readonly unsubscribePointerLock: () => void;

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.canvas = canvas;
    this.records = loadRecords();

    // Renderer configured for crisp warm-brutalist tone-mapped dual-scene rendering
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0xe6e2d8, 1);

    const aspect = window.innerWidth / Math.max(1, window.innerHeight);

    // World scene + camera
    this.worldScene = new THREE.Scene();
    this.worldScene.background = new THREE.Color(0xe6e2d8);
    this.worldScene.fog = new THREE.FogExp2(0xe6e2d8, 0.011);

    this.worldCamera = new THREE.PerspectiveCamera(90, aspect, 0.08, 420);
    this.worldCamera.rotation.order = 'YXZ';

    // Viewmodel scene + fixed 65° camera (zero wall clipping!)
    this.viewmodelScene = new THREE.Scene();
    this.viewmodelCamera = new THREE.PerspectiveCamera(65, aspect, 0.01, 5);

    // Core systems
    this.palette = createMaterialPalette();
    this.input = new InputManager(this.canvas);
    this.audio = new AudioEngine(this.input.getSettings().volume);
    this.particles = new ParticleSystem(this.worldScene);
    this.player = new PlayerController(this.audio);
    this.weaponSystem = new WeaponSystem('carbine');
    this.weaponModels = new WeaponModels();
    this.enemyManager = new EnemyManager(this.palette, this.particles);
    this.killhouseCtrl = new KillhouseController();
    this.waveDirector = new GauntletWaveDirector();
    this.replay = new ReplaySystem(480);

    // Sky dome attached to world scene
    this.skyDome = createSkyDome(this.palette.skyMaterial);
    this.worldScene.add(this.skyDome);

    // Sunlit brutalist architectural lighting
    const worldHemi = new THREE.HemisphereLight(0xf6f2ea, 0xbab3a6, 0.92);
    this.worldScene.add(worldHemi);

    const worldFill = new THREE.DirectionalLight(0xcddae8, 0.36);
    worldFill.position.set(-28, 22, -24);
    this.worldScene.add(worldFill);

    this.worldSunTarget = new THREE.Object3D();
    this.worldScene.add(this.worldSunTarget);

    this.worldSun = new THREE.DirectionalLight(0xfff4e0, 2.35);
    this.worldSun.position.copy(SUN_DIR).multiplyScalar(68);
    this.worldSun.target = this.worldSunTarget;
    this.worldSun.castShadow = true;
    this.worldSun.shadow.mapSize.set(2048, 2048);
    this.worldSun.shadow.bias = -0.0005;
    this.worldSun.shadow.normalBias = 0.02;
    this.worldSun.shadow.camera.near = 5;
    this.worldSun.shadow.camera.far = 175;
    const frustum = 40;
    this.worldSun.shadow.camera.left = -frustum;
    this.worldSun.shadow.camera.right = frustum;
    this.worldSun.shadow.camera.top = frustum;
    this.worldSun.shadow.camera.bottom = -frustum;
    this.worldScene.add(this.worldSun);

    // Synced viewmodel lighting
    const vmHemi = new THREE.HemisphereLight(0xf7f3eb, 0xb8b0a3, 1.05);
    this.viewmodelScene.add(vmHemi);

    const vmSun = new THREE.DirectionalLight(0xfff4e0, 1.85);
    vmSun.position.copy(SUN_DIR).multiplyScalar(6);
    this.viewmodelScene.add(vmSun);

    const vmFill = new THREE.DirectionalLight(0xcbd7e6, 0.55);
    vmFill.position.set(-3, 2, -2);
    this.viewmodelScene.add(vmFill);

    this.viewmodelScene.add(this.weaponModels.group);
    this.worldScene.add(this.enemyManager.group);

    // UIManager
    this.ui = new UIManager(
      uiRoot,
      {
        onStartMode: (mode) => {
          this.audio.init();
          this.startMode(mode);
        },
        onResume: () => {
          this.audio.init();
          this.resumeGame();
        },
        onRestart: () => {
          this.audio.init();
          this.startMode(this.mode);
        },
        onRestartSameSeed: () => {
          this.audio.init();
          this.startMode(this.mode, this.currentSeed);
        },
        onReturnToMenu: () => {
          this.returnToMenu();
        },
        onWatchReplay: () => {
          this.audio.init();
          this.startReplay('summary');
        },
        onSkipReplay: () => {
          this.skipReplay();
        },
        onSettingsChange: (partial) => {
          const next = this.input.updateSettings(partial);
          this.audio.setVolume(next.volume);
          this.ui.updateSettings(next);
          if (partial.difficulty !== undefined) {
            this.ui.updateRecords(this.records);
            if (this.screen === 'playing' || this.screen === 'paused') {
              const nextIdx = DIFFICULTY_TIERS.indexOf(next.difficulty);
              if (nextIdx >= 0) {
                this.runMinDifficultyIdx = Math.min(this.runMinDifficultyIdx, nextIdx);
              }
            }
          }
          if (this.screen === 'playing' || this.screen === 'paused') {
            this.syncLiveCameras();
            this.pushHudState();
          }
        },
      },
      this.input.getSettings(),
      this.records,
    );

    this.unsubscribePointerLock = this.input.onPointerLockChange(() => {
      if (this.screen === 'playing') {
        this.pushHudState();
      }
    });

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleGlobalKeyDown);
    this.canvas.addEventListener('mousedown', this.handleCanvasMouseDown);

    // Preload Gauntlet arena on boot so Main Menu displays live sunlit architecture
    this.loadLevel(generateGauntletArena(this.palette));
    this.worldCamera.fov = 58;
    this.worldCamera.updateProjectionMatrix();
    this.ui.setScreen('menu');
    this.positionMenuCamera(0);

    // Install deterministic debug/verification hook in dev builds only
    if (import.meta.env.DEV) {
      this.installDebugHook();
    }
  }

  public start(): void {
    if (this.rafId !== null || this.disposed) return;
    this.lastRafTime = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);
      const rawDt = Math.max(0, (now - this.lastRafTime) / 1000);
      this.lastRafTime = now;
      if (rawDt > 0.0001) {
        const instFps = 1 / rawDt;
        this.fpsSmoothed = this.fpsSmoothed * 0.92 + instFps * 0.08;
      }
      const frameDt = Math.min(rawDt, MAX_FRAME_DT);
      this.update(frameDt);
      this.renderFrame();
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private loadLevel(level: LevelGeometryData): void {
    if (this.currentLevel) {
      this.worldScene.remove(this.currentLevel.group);
      disposeLevelGroup(this.currentLevel);
    }
    this.currentLevel = level;
    this.worldScene.add(level.group);

    // Center shadow camera frustum over active arena/killhouse
    const c = level.menuOrbitCenter;
    this.worldSunTarget.position.set(c.x, 0, c.z);
    this.worldSun.position.set(
      c.x + SUN_DIR.x * 68,
      SUN_DIR.y * 68,
      c.z + SUN_DIR.z * 68,
    );
    this.worldSun.shadow.camera.updateProjectionMatrix();
  }

  public startMode(mode: GameMode, overrideSeed?: number): void {
    this.mode = mode;
    this.debugAdsOverride = null;
    this.hitmarkerAlpha = 0;
    this.hitmarkerHeadshot = false;
    this.runTimeSec = 0;
    this.kills = 0;
    this.headshots = 0;
    this.shotsFired = 0;
    this.shotsHit = 0;
    this.lastRunStats = null;
    this.simAccumulator = 0;
    this.replayTickAccumulator = 0;

    this.replay.reset();
    this.particles.reset();
    this.enemyManager.clear();

    const diff = DIFFICULTY_CONFIGS[this.input.getSettingsReadonly().difficulty];
    this.runMinDifficultyIdx = Math.max(0, DIFFICULTY_TIERS.indexOf(diff.id));
    this.lastRecordedReplayTime = -1;
    const weaponId: WeaponId = mode === 'killhouse' ? 'carbine' : 'sniper';
    this.weaponSystem.reset(weaponId);
    this.weaponModels.setWeapon(weaponId);
    this.replayPrevWeaponId = weaponId;

    if (mode === 'killhouse') {
      const seed =
        overrideSeed !== undefined
          ? overrideSeed
          : KILLHOUSE_SEED_BASE + this.killhouseRunCount * 97;
      if (overrideSeed === undefined) {
        this.killhouseRunCount += 1;
      }
      this.currentSeed = seed;
      this.currentKillhouseSeed = seed;
      const level = generateKillhouse(this.palette, seed);
      this.loadLevel(level);
      this.player.reset(level.playerSpawn, 'killhouse');
      this.enemyManager.spawnBatch(level.enemySpawns);
      this.killhouseCtrl.reset(level);
      this.waveDirector.reset();
    } else {
      const seed =
        overrideSeed !== undefined
          ? overrideSeed
          : GAUNTLET_SEED_BASE + this.gauntletRunCount * 131;
      if (overrideSeed === undefined) {
        this.gauntletRunCount += 1;
      }
      this.currentSeed = seed;
      const level = generateGauntletArena(this.palette, seed);
      this.loadLevel(level);
      this.player.reset(level.playerSpawn, 'gauntlet');
      this.killhouseCtrl.reset(level);
      this.waveDirector.reset();

      const basis = this.player.getCameraBasis(this.scratchBasis);
      this.waveDirector.update(
        0,
        0,
        this.player.getPosition(this.scratchPos),
        basis.forward,
        level.enemySpawns,
        {
          onSpawnWave: (spawns) => {
            this.enemyManager.spawnBatch(spawns);
          },
          onWaveClear: () => {
            this.audio.playWaveChime();
          },
          onHealPlayer: () => {
            this.player.heal(diff.waveClearHealHp);
          },
        },
        level.boxes,
        diff.spawnGraceSec,
      );
    }

    this.audio.setReplaySlowMo(false);
    this.audio.setAmbientActive(true);
    this.screen = 'playing';
    this.ui.setScreen('playing');
    this.input.clearPressed();
    this.input.requestPointerLock();

    // Sync live camera first so frame 0 records actual gameplay FOV instead of the menu camera's 56° FOV
    this.syncLiveCameras();
    this.recordCurrentReplayFrame();
    this.pushHudState();
  }

  private pauseGame(): void {
    if (this.screen !== 'playing') return;
    this.screen = 'paused';
    this.input.exitPointerLock();
    this.input.clearPressed();
    this.ui.setScreen('paused');
  }

  private resumeGame(): void {
    if (this.screen !== 'paused') return;
    this.screen = 'playing';
    this.input.clearPressed();
    this.ui.setScreen('playing');
    this.input.requestPointerLock();
    this.pushHudState();
  }

  private returnToMenu(): void {
    this.debugAdsOverride = null;
    this.replay.stopPlayback();
    this.enemyManager.restoreFromLiveState();
    this.audio.setReplaySlowMo(false);
    this.audio.setAmbientActive(false);
    this.input.exitPointerLock();
    this.input.clearPressed();
    this.particles.reset();
    this.enemyManager.clear();

    // Show sunlit Gauntlet arena on menu background
    this.loadLevel(generateGauntletArena(this.palette));
    this.screen = 'menu';
    this.ui.setScreen('menu');
    this.positionMenuCamera(this.elapsedTime);
  }

  private startReplay(returnScreen: AppScreen): boolean {
    if (
      returnScreen === 'playing' &&
      this.replay.getFrameCount() > 0 &&
      this.runTimeSec > this.lastRecordedReplayTime
    ) {
      this.recordCurrentReplayFrame();
    }
    if (!this.replay.hasHighlight()) {
      return false;
    }
    const prepared = this.replay.prepareHighlight(3.2);
    if (!prepared) {
      return false;
    }

    this.replayReturnScreen = returnScreen;
    this.replayPrevWeaponId = this.weaponSystem.getSnapshot().weaponId;
    this.replayScopeAlpha = 0;
    this.replayAdsProgress = 0;
    this.hitmarkerAlpha = 0;
    this.particles.reset();
    this.audio.setReplaySlowMo(true);
    this.input.exitPointerLock();
    this.input.clearPressed();
    this.screen = 'replay';
    this.ui.setScreen('replay');
    this.ui.updateReplay(0, 0, 0, false);
    return true;
  }

  private skipReplay(): void {
    if (this.screen !== 'replay') return;
    this.finishReplay();
  }

  private finishReplay(): void {
    this.replay.stopPlayback();
    this.audio.setReplaySlowMo(false);
    this.particles.reset();
    this.enemyManager.restoreFromLiveState();
    this.weaponModels.setWeapon(this.replayPrevWeaponId);
    this.hitmarkerAlpha = 0;
    this.replayScopeAlpha = 0;
    this.replayAdsProgress = 0;

    if (this.replayReturnScreen === 'summary' && this.lastRunStats) {
      this.screen = 'summary';
      this.ui.showSummary(this.lastRunStats, this.replay.hasHighlight());
      this.ui.setScreen('summary');
    } else if (this.replayReturnScreen === 'playing') {
      this.screen = 'playing';
      this.input.clearPressed();
      this.ui.setScreen('playing');
      this.syncLiveCameras();
      this.pushHudState();
      this.input.requestPointerLock();
    } else {
      this.returnToMenu();
    }
  }

  private finishRun(victory: boolean): void {
    const effectiveTier =
      DIFFICULTY_TIERS[this.runMinDifficultyIdx] ?? this.input.getSettingsReadonly().difficulty;
    const diff = DIFFICULTY_CONFIGS[effectiveTier];
    let isNewBest = false;

    if (this.mode === 'killhouse' && victory) {
      const timeSec = this.killhouseCtrl.timerSec;
      const byDiff = { ...(this.records.killhouseByDifficulty ?? {}) };
      const prevDiffBest = byDiff[diff.id];
      if (!prevDiffBest || timeSec < prevDiffBest.sec) {
        byDiff[diff.id] = { sec: timeSec, seed: this.currentKillhouseSeed };
        isNewBest = true;
      }
      const updateLegacy =
        diff.id !== 'zen' &&
        (this.records.killhouseBestSec === null || timeSec < this.records.killhouseBestSec);

      if (isNewBest || updateLegacy) {
        this.records = {
          ...this.records,
          killhouseBestSec: updateLegacy ? timeSec : this.records.killhouseBestSec,
          killhouseBestSeed: updateLegacy ? this.currentKillhouseSeed : this.records.killhouseBestSeed,
          killhouseByDifficulty: byDiff,
        };
        saveRecords(this.records);
        this.ui.updateRecords(this.records);
      }
    } else if (this.mode === 'gauntlet') {
      const wave = this.waveDirector.wave;
      const byDiff = { ...(this.records.gauntletByDifficulty ?? {}) };
      const prevDiffBest = byDiff[diff.id];
      if (
        !prevDiffBest ||
        wave > prevDiffBest.wave ||
        (wave === prevDiffBest.wave && this.kills > prevDiffBest.kills)
      ) {
        byDiff[diff.id] = { wave, kills: this.kills, seed: this.currentSeed };
        isNewBest = true;
      }
      const updateLegacy =
        diff.id !== 'zen' &&
        (wave > this.records.gauntletBestWave ||
          (wave === this.records.gauntletBestWave && this.kills > this.records.gauntletBestKills));

      if (isNewBest || updateLegacy) {
        this.records = {
          ...this.records,
          gauntletBestWave: updateLegacy
            ? Math.max(wave, this.records.gauntletBestWave)
            : this.records.gauntletBestWave,
          gauntletBestKills: updateLegacy
            ? wave > this.records.gauntletBestWave
              ? this.kills
              : Math.max(this.kills, this.records.gauntletBestKills)
            : this.records.gauntletBestKills,
          gauntletByDifficulty: byDiff,
        };
        saveRecords(this.records);
        this.ui.updateRecords(this.records);
      }
    }

    this.lastRunStats = {
      mode: this.mode,
      difficulty: diff.id,
      timeSec: this.mode === 'killhouse' ? this.killhouseCtrl.timerSec : this.runTimeSec,
      wave: this.mode === 'gauntlet' ? this.waveDirector.wave : 1,
      kills: this.kills,
      headshots: this.headshots,
      shotsFired: this.shotsFired,
      shotsHit: this.shotsHit,
      victory,
      isNewBest,
      seed: this.currentSeed,
    };

    this.input.exitPointerLock();
    this.input.clearPressed();

    // Flush terminal frame so final-tick kills/shatters/hitmarkers are always inside the replay window
    if (this.replay.getFrameCount() > 0 && this.runTimeSec > this.lastRecordedReplayTime) {
      this.recordCurrentReplayFrame();
    }

    // Auto-launch 0.25x highlight replay when available
    if (!this.startReplay('summary')) {
      this.screen = 'summary';
      this.ui.showSummary(this.lastRunStats, false);
      this.ui.setScreen('summary');
    }
  }

  private update(dt: number): void {
    this.elapsedTime += dt;
    this.palette.update(this.elapsedTime);

    if (this.screen === 'menu') {
      this.menuOrbitAngle += dt * 0.085;
      this.positionMenuCamera(this.elapsedTime);
      return;
    }

    if (this.screen === 'paused' || this.screen === 'summary') {
      this.particles.update(dt * 0.25);
      return;
    }

    if (this.screen === 'replay') {
      this.updateReplay(dt);
      return;
    }

    // Active play: fixed 120Hz simulation accumulator
    this.simAccumulator += dt;
    let steps = 0;
    while (this.simAccumulator >= FIXED_DT && steps < 8) {
      this.stepSimulation(FIXED_DT);
      this.simAccumulator -= FIXED_DT;
      steps++;
      if (this.screen !== 'playing') {
        break;
      }
    }
    if (steps === 8 && this.simAccumulator >= FIXED_DT) {
      this.simAccumulator = 0;
    }

    if (this.screen !== 'playing') {
      return;
    }

    this.particles.update(dt);
    this.hitmarkerAlpha = Math.max(0, this.hitmarkerAlpha - dt * (this.hitmarkerHeadshot ? 2.9 : 4.2));

    if (this.mode === 'killhouse') {
      this.killhouseCtrl.updateVisuals(this.elapsedTime);
    }

    this.syncLiveCameras();
    this.pushHudState();
  }

  private stepSimulation(dt: number): void {
    const level = this.currentLevel;
    if (!level) return;

    this.runTimeSec += dt;

    const adsHeld =
      this.debugAdsOverride !== null
        ? this.debugAdsOverride
        : this.input.isMouseDown(2);
    const firePressed = this.input.wasMousePressed(0);
    const reloadPressed = this.input.wasPressed('KeyR');

    const preWeaponSnap = this.weaponSystem.getSnapshot();
    const lookSensitivityScale = computeAdsSensitivityScale(
      preWeaponSnap.adsProgress,
      preWeaponSnap.weaponId,
    );
    this.player.update(dt, this.input, level, { isAds: adsHeld, lookSensitivityScale });

    this.weaponSystem.update(
      dt,
      {
        firePressed,
        adsHeld,
        reloadPressed,
        speed: this.player.getSpeed(),
        grounded: this.player.isGrounded(),
        sliding: this.player.isSliding(),
      },
      {
        onFire: (spreadRad, weaponId) => {
          this.executeShot(spreadRad, weaponId);
        },
        onBoltStage: (stage) => {
          this.audio.playBoltCycle(stage);
          const cue = (`bolt${stage}` as 'bolt0' | 'bolt1' | 'bolt2' | 'bolt3');
          this.replay.recordEvent({ type: 'audio', time: this.runTimeSec, cue });
        },
      },
    );

    const basis = this.player.getCameraBasis(this.scratchBasis);
    const eye = this.player.getEyePosition(this.scratchEye);
    const playerPos = this.player.getPosition(this.scratchPos);
    const playerEuler = this.player.getViewEuler(this.scratchEuler);
    const diff = DIFFICULTY_CONFIGS[this.input.getSettingsReadonly().difficulty];

    this.enemyManager.update(dt, {
      playerPos,
      playerEye: eye,
      playerYaw: playerEuler.yaw,
      playerSpeed: this.player.getSpeed(),
      playerSprinting: this.player.isSprinting(),
      playerSliding: this.player.isSliding(),
      playerGrounded: this.player.isGrounded(),
      difficulty: diff.id,
      maxConcurrentAttackers:
        this.mode === 'gauntlet'
          ? this.waveDirector.wave <= 1
            ? diff.maxAttackersWave1
            : diff.maxAttackersLater
          : diff.maxAttackersKillhouse,
      boxes: level.boxes,
      ramps: level.ramps,
      obbs: level.obbs,
      raycastWorld: (o, d, maxDist, out) =>
        raycastWorld(o, d, maxDist, level.boxes, level.ramps, out ?? this.scratchWorldHit, level.obbs),
      waveNumber: this.mode === 'gauntlet' ? this.waveDirector.wave : 1,
      onTelegraph: (pan) => {
        this.audio.playEnemyTelegraph(pan);
      },
      onFire: (start, end, damage, sourcePos, pan) => {
        this.audio.playEnemyShot(pan);
        this.particles.spawnTracer(start, end, true);
        this.replay.recordEvent({
          type: 'shot',
          time: this.runTimeSec,
          start: { x: start.x, y: start.y, z: start.z },
          end: { x: end.x, y: end.y, z: end.z },
          isEnemy: true,
        });
        this.replay.recordEvent({
          type: 'audio',
          time: this.runTimeSec,
          cue: 'enemyShot',
        });
        if (damage > 0) {
          this.player.takeDamage(damage, sourcePos, diff.postHitGraceSec);
        }
      },
    });

    // Clear per-tick pressed edges after simulation consumes them
    this.input.endFrame();

    // Update mode logic
    if (this.mode === 'killhouse') {
      this.killhouseCtrl.update(dt, playerPos, this.enemyManager.getAliveCount());
      if (this.killhouseCtrl.completed) {
        this.audio.playFinishChime();
        this.finishRun(true);
        return;
      }
    } else {
      this.waveDirector.update(
        dt,
        this.enemyManager.getAliveCount(),
        playerPos,
        basis.forward,
        level.enemySpawns,
        {
          onSpawnWave: (spawns) => {
            this.enemyManager.spawnBatch(spawns);
          },
          onWaveClear: () => {
            this.audio.playWaveChime();
          },
          onHealPlayer: () => {
            this.player.heal(diff.waveClearHealHp);
          },
        },
        level.boxes,
        diff.spawnGraceSec,
      );
    }

    // Check player defeat
    if (!this.player.isAlive()) {
      this.finishRun(false);
      return;
    }

    // 60Hz replay frame snapshot recording
    this.replayTickAccumulator += dt;
    if (this.replayTickAccumulator >= REPLAY_TICK_DT) {
      this.replayTickAccumulator -= REPLAY_TICK_DT;
      this.recordCurrentReplayFrame();
    }
  }

  private executeShot(spreadRad: number, weaponId: WeaponId): void {
    const level = this.currentLevel;
    if (!level) return;

    this.shotsFired += 1;

    // Sample eye and recoil-synced camera basis BEFORE adding this shot's recoil kick
    const eye = this.player.getEyePosition(this.scratchEye);
    const basis = this.player.getCameraBasis(this.scratchBasis);

    // Audio & recoil kick (applied to PlayerController so next shot & camera match crosshair)
    if (weaponId === 'sniper') {
      this.audio.playSniperShot();
      this.player.addCameraRecoil(0.032, 0.08);
      this.replay.recordEvent({ type: 'audio', time: this.runTimeSec, cue: 'sniper' });
    } else {
      this.audio.playCarbineShot();
      this.player.addCameraRecoil(0.011, 0.05);
      this.replay.recordEvent({ type: 'audio', time: this.runTimeSec, cue: 'carbine' });
    }

    // Uniform circular spread jitter in camera basis
    const r = spreadRad > 0 ? Math.sqrt(Math.random()) * spreadRad : 0;
    const theta = Math.random() * Math.PI * 2;
    const jx = Math.cos(theta) * r;
    const jy = Math.sin(theta) * r;

    let dx = basis.forward.x + basis.right.x * jx + basis.up.x * jy;
    let dy = basis.forward.y + basis.right.y * jx + basis.up.y * jy;
    let dz = basis.forward.z + basis.right.z * jx + basis.up.z * jy;
    const invLen = 1 / Math.max(1e-6, Math.hypot(dx, dy, dz));
    dx *= invLen;
    dy *= invLen;
    dz *= invLen;
    this.scratchShotDir.x = dx;
    this.scratchShotDir.y = dy;
    this.scratchShotDir.z = dz;

    // Intersect both world geometry and enemies; choose closest so cover blocks shots
    const worldHit = raycastWorld(
      eye,
      this.scratchShotDir,
      MAX_SHOT_DIST,
      level.boxes,
      level.ramps,
      this.scratchWorldHit,
      level.obbs,
    );
    const enemyHit = this.enemyManager.raycastEnemies(
      eye,
      this.scratchShotDir,
      MAX_SHOT_DIST,
      this.scratchEnemyHit,
    );

    const hitEnemy =
      enemyHit.hit &&
      enemyHit.enemyId !== undefined &&
      enemyHit.hitZone !== undefined &&
      (!worldHit.hit || enemyHit.distance < worldHit.distance);

    const endPoint: Vec3Like = hitEnemy
      ? enemyHit.point
      : worldHit.hit
        ? worldHit.point
        : {
            x: eye.x + dx * MAX_SHOT_DIST,
            y: eye.y + dy * MAX_SHOT_DIST,
            z: eye.z + dz * MAX_SHOT_DIST,
          };

    // Approximate muzzle start in world space for crisp tracer feel
    this.weaponModels.getMuzzleWorldOffset(this.tmpMuzzleLocal);
    const tracerStart: Vec3Like = {
      x:
        eye.x +
        basis.right.x * (this.tmpMuzzleLocal.x * 0.55) +
        basis.up.x * (this.tmpMuzzleLocal.y * 0.55) +
        basis.forward.x * Math.max(0.32, -this.tmpMuzzleLocal.z * 0.65),
      y:
        eye.y +
        basis.right.y * (this.tmpMuzzleLocal.x * 0.55) +
        basis.up.y * (this.tmpMuzzleLocal.y * 0.55) +
        basis.forward.y * Math.max(0.32, -this.tmpMuzzleLocal.z * 0.65),
      z:
        eye.z +
        basis.right.z * (this.tmpMuzzleLocal.x * 0.55) +
        basis.up.z * (this.tmpMuzzleLocal.y * 0.55) +
        basis.forward.z * Math.max(0.32, -this.tmpMuzzleLocal.z * 0.65),
    };

    this.particles.spawnTracer(tracerStart, endPoint, false);
    this.replay.recordEvent({
      type: 'shot',
      time: this.runTimeSec,
      start: tracerStart,
      end: { ...endPoint },
      isEnemy: false,
    });

    if (hitEnemy) {
      this.shotsHit += 1;
      const isHead = enemyHit.hitZone === 'head';
      const dmg = this.weaponSystem.getDamageForZone(enemyHit.hitZone!, weaponId);
      const res = this.enemyManager.damageEnemy(
        enemyHit.enemyId!,
        dmg,
        enemyHit.hitZone!,
        enemyHit.point,
        this.scratchShotDir,
      );

      this.hitmarkerAlpha = 1;
      this.hitmarkerHeadshot = isHead || res.isHeadshot;
      this.audio.playHitmarker(this.hitmarkerHeadshot);
      this.replay.recordEvent({
        type: 'hitmarker',
        time: this.runTimeSec,
        isHeadshot: this.hitmarkerHeadshot,
      });
      this.replay.recordEvent({
        type: 'audio',
        time: this.runTimeSec,
        cue: this.hitmarkerHeadshot ? 'hitHead' : 'hitBody',
      });

      if (res.killed) {
        this.kills += 1;
        if (res.isHeadshot) {
          this.headshots += 1;
          // Gauntlet flow-state sustain scaled by active difficulty
          if (this.mode === 'gauntlet') {
            const diff = DIFFICULTY_CONFIGS[this.input.getSettingsReadonly().difficulty];
            this.player.heal(diff.headshotHealHp);
          }
        }
        this.replay.markKill(this.runTimeSec);
        const impulse: Vec3Like = { x: dx * 7.5, y: dy * 4.5 + 2.4, z: dz * 7.5 };
        this.replay.recordEvent({
          type: 'shatter',
          time: this.runTimeSec,
          position: { ...res.position },
          impulse,
          isHeadshot: res.isHeadshot,
          count: res.isHeadshot ? 22 : 14,
        });
      }
    } else if (worldHit.hit) {
      this.particles.spawnWallImpact(worldHit.point, worldHit.normal);
    }
  }

  private recordCurrentReplayFrame(): void {
    const eye = this.player.getEyePosition(this.scratchEye);
    const euler = this.player.getViewEuler(this.scratchEuler);
    const w = this.weaponSystem.getSnapshot();
    const baseFov = this.input.getSettingsReadonly().fov;
    const liveFov = clamp(
      this.weaponSystem.getTargetFov(baseFov) + this.player.getFovOffset() * (1 - w.adsProgress),
      20,
      125,
    );

    const frame = this.scratchReplayFrame;
    frame.time = this.runTimeSec;
    frame.px = eye.x;
    frame.py = eye.y;
    frame.pz = eye.z;
    frame.yaw = euler.yaw;
    frame.pitch = euler.pitch;
    frame.roll = euler.roll;
    frame.leanOffset = this.player.getLeanOffset();
    frame.fov = liveFov;
    frame.weaponId = w.weaponId;
    frame.adsProgress = w.adsProgress;
    frame.scopeAlpha = w.scopeAlpha;
    frame.recoilZ = w.recoilZ;
    frame.recoilPitch = w.recoilPitch;
    frame.boltProgress = w.boltProgress;
    frame.muzzleFlash = w.muzzleFlash;
    this.enemyManager.getSnapshots(frame.enemies);

    this.lastRecordedReplayTime = this.runTimeSec;
    this.replay.recordFrame(frame);
  }

  private updateReplay(dt: number): void {
    const step = this.replay.updatePlayback(dt, (ev: ReplayEvent) => {
      if (ev.type === 'shot') {
        this.particles.spawnTracer(ev.start, ev.end, ev.isEnemy);
      } else if (ev.type === 'shatter') {
        this.particles.spawnShatter(ev.position, ev.impulse, ev.isHeadshot, ev.count);
      } else if (ev.type === 'hitmarker') {
        this.hitmarkerAlpha = 1;
        this.hitmarkerHeadshot = ev.isHeadshot;
      } else if (ev.type === 'audio') {
        this.audio.playReplayCue(ev.cue);
      }
    });

    if (!step) {
      this.finishReplay();
      return;
    }

    const f = step.frame;
    this.worldCamera.position.set(f.px, f.py, f.pz);
    this.worldCamera.rotation.set(f.pitch, f.yaw, f.roll, 'YXZ');
    this.worldCamera.fov = clamp(f.fov, 20, 125);
    this.worldCamera.updateProjectionMatrix();
    this.skyDome.position.copy(this.worldCamera.position);

    const level = this.currentLevel;
    this.scratchEye.x = f.px;
    this.scratchEye.y = f.py;
    this.scratchEye.z = f.pz;
    this.enemyManager.applyReplaySnapshots(
      f.enemies,
      level
        ? (o, d, maxDist, out) =>
            raycastWorld(o, d, maxDist, level.boxes, level.ramps, out ?? this.scratchWorldHit, level.obbs)
        : undefined,
      this.scratchEye,
    );

    const scopeAlpha =
      f.weaponId === 'sniper'
        ? Math.max(f.scopeAlpha ?? 0, computeSniperScopeAlpha(f.adsProgress))
        : 0;
    this.replayScopeAlpha = scopeAlpha;
    this.replayAdsProgress = f.adsProgress;

    const vmSnap: IWeaponStateSnapshot = {
      weaponId: f.weaponId,
      ammo: f.weaponId === 'sniper' ? 5 : 15,
      magSize: f.weaponId === 'sniper' ? 5 : 15,
      reloading: false,
      adsProgress: f.adsProgress,
      scopeAlpha,
      spreadRad: 0,
      recoilZ: f.recoilZ,
      recoilPitch: f.recoilPitch,
      boltProgress: f.boltProgress,
      muzzleFlash: f.muzzleFlash,
    };
    this.weaponModels.setWeapon(f.weaponId);
    this.weaponModels.applyState(vmSnap, this.elapsedTime, 0, f.leanOffset, false, true);

    this.particles.update(dt * 0.25);
    this.hitmarkerAlpha = Math.max(0, this.hitmarkerAlpha - dt * 1.4);
    this.ui.updateReplay(step.progress, scopeAlpha, this.hitmarkerAlpha, this.hitmarkerHeadshot);

    if (step.done) {
      this.finishReplay();
    }
  }

  private positionMenuCamera(time: number): void {
    const level = this.currentLevel;
    const center = level ? level.menuOrbitCenter : { x: 0, y: 2.5, z: 0 };
    const radius = level ? level.menuOrbitRadius : 26;
    const height = 10.5 + Math.sin(time * 0.16) * 1.4;
    const x = center.x + Math.sin(this.menuOrbitAngle) * radius;
    const z = center.z + Math.cos(this.menuOrbitAngle) * radius;

    this.worldCamera.position.set(x, height, z);
    this.worldCamera.lookAt(center.x, center.y, center.z);
    this.worldCamera.fov = 56;
    this.worldCamera.updateProjectionMatrix();
    this.skyDome.position.copy(this.worldCamera.position);
  }

  private syncLiveCameras(): void {
    const eye = this.player.getEyePosition(this.scratchEye);
    const euler = this.player.getViewEuler(this.scratchEuler);
    const baseFov = this.input.getSettingsReadonly().fov;
    const weaponFov = this.weaponSystem.getTargetFov(baseFov);
    const wSnap = this.weaponSystem.getSnapshot();
    const dynamicFov = weaponFov + this.player.getFovOffset() * (1 - wSnap.adsProgress);

    this.worldCamera.position.set(eye.x, eye.y, eye.z);
    this.worldCamera.rotation.set(euler.pitch, euler.yaw, euler.roll, 'YXZ');
    this.worldCamera.fov = clamp(dynamicFov, 20, 125);
    this.worldCamera.updateProjectionMatrix();
    this.skyDome.position.copy(this.worldCamera.position);

    this.weaponModels.applyState(
      wSnap,
      this.elapsedTime,
      this.player.getSpeed(),
      this.player.getLeanOffset(),
      this.player.isSliding(),
      this.player.isGrounded(),
    );
  }

  private pushHudState(): void {
    const wSnap = this.weaponSystem.getSnapshot();
    const spreadPx = this.weaponSystem.getCrosshairSpreadPx(
      window.innerHeight,
      this.worldCamera.fov,
    );

    const hud = this.scratchHud;
    hud.mode = this.mode;
    hud.difficulty = this.input.getSettingsReadonly().difficulty;
    hud.seed = this.currentSeed;
    hud.timerSec = this.mode === 'killhouse' ? this.killhouseCtrl.timerSec : this.runTimeSec;
    hud.timerRunning = this.mode === 'killhouse' ? this.killhouseCtrl.timerRunning : true;
    hud.targetsRemaining =
      this.mode === 'killhouse'
        ? this.killhouseCtrl.targetsRemaining
        : this.enemyManager.getAliveCount();
    hud.targetsTotal =
      this.mode === 'killhouse'
        ? this.killhouseCtrl.targetsTotal
        : this.enemyManager.getTotalCount();
    hud.wave = this.mode === 'gauntlet' ? this.waveDirector.wave : 1;
    hud.kills = this.kills;
    hud.health = this.player.getHealth();
    hud.maxHealth = this.player.getMaxHealth();
    hud.ammo = wSnap.ammo;
    hud.magSize = wSnap.magSize;
    hud.reloading = wSnap.reloading;
    hud.weaponId = wSnap.weaponId;
    hud.spreadPx = spreadPx;
    hud.adsProgress = wSnap.adsProgress;
    hud.scopeAlpha = wSnap.scopeAlpha;
    hud.hitmarkerAlpha = this.hitmarkerAlpha;
    hud.hitmarkerHeadshot = this.hitmarkerHeadshot;
    hud.damageFlashAlpha = this.player.getDamageFlashAlpha();
    hud.damageAngleRad = this.player.getDamageAngleRad();
    hud.finishUnlocked = this.mode === 'killhouse' ? this.killhouseCtrl.finishUnlocked : false;
    hud.waveBreathPrompt =
      this.mode === 'gauntlet' &&
      this.waveDirector.isWaveBreathActive() &&
      this.replay.hasHighlight();
    hud.pointerLocked = this.input.isPointerLocked();
    this.ui.updateHud(hud);
  }

  private renderFrame(): void {
    this.renderer.clear();
    this.renderer.render(this.worldScene, this.worldCamera);

    // Dual-scene viewmodel pass during active play and replay
    if (this.screen === 'playing' || this.screen === 'paused' || this.screen === 'replay') {
      this.renderer.clearDepth();
      this.renderer.render(this.viewmodelScene, this.viewmodelCamera);
    }
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);

    const aspect = w / h;
    this.worldCamera.aspect = aspect;
    this.worldCamera.updateProjectionMatrix();
    this.viewmodelCamera.aspect = aspect;
    this.viewmodelCamera.updateProjectionMatrix();
  };

  private handleGlobalKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;

    if (e.code === 'Escape') {
      if (this.screen === 'playing') {
        e.preventDefault();
        this.pauseGame();
      } else if (this.screen === 'paused') {
        e.preventDefault();
        this.resumeGame();
      } else if (this.screen === 'replay') {
        e.preventDefault();
        this.skipReplay();
      }
      return;
    }

    if (this.screen === 'replay' && e.code === 'Space') {
      e.preventDefault();
      this.skipReplay();
      return;
    }

    if (
      this.screen === 'playing' &&
      this.mode === 'gauntlet' &&
      e.code === 'KeyH' &&
      this.waveDirector.isWaveBreathActive() &&
      this.replay.hasHighlight()
    ) {
      e.preventDefault();
      this.startReplay('playing');
    }
  };

  private handleCanvasMouseDown = (): void => {
    this.audio.init();
    if (this.screen === 'replay') {
      this.skipReplay();
      return;
    }
    if (this.screen === 'playing' && !this.input.isPointerLocked()) {
      this.input.requestPointerLock();
    }
  };

  private installDebugHook(): void {
    const engine = this;
    window.__SNAP_DEBUG__ = {
      get screen(): AppScreen {
        return engine.screen;
      },
      get mode(): GameMode {
        return engine.mode;
      },
      get fps(): number {
        return Math.round(engine.fpsSmoothed);
      },
      get playerPos(): Vec3Like {
        const p = engine.player.getPosition();
        return { x: p.x, y: p.y, z: p.z };
      },
      get ammo(): number {
        return engine.weaponSystem.getSnapshot().ammo;
      },
      get magSize(): number {
        return engine.weaponSystem.getSnapshot().magSize;
      },
      get health(): number {
        return engine.player.getHealth();
      },
      get targetsRemaining(): number {
        return engine.mode === 'killhouse'
          ? engine.killhouseCtrl.targetsRemaining
          : engine.enemyManager.getAliveCount();
      },
      get wave(): number {
        return engine.mode === 'gauntlet' ? engine.waveDirector.wave : 1;
      },
      get kills(): number {
        return engine.kills;
      },
      get settings(): Settings {
        return engine.input.getSettings();
      },
      get pointerLocked(): boolean {
        return engine.input.isPointerLocked();
      },
      get scopeAlpha(): number {
        return engine.screen === 'replay'
          ? engine.replayScopeAlpha
          : engine.weaponSystem.getSnapshot().scopeAlpha;
      },
      get adsProgress(): number {
        return engine.screen === 'replay'
          ? engine.replayAdsProgress
          : engine.weaponSystem.getSnapshot().adsProgress;
      },
      get replayActive(): boolean {
        return engine.screen === 'replay';
      },
      get enemiesAlive(): number {
        return engine.enemyManager.getAliveCount();
      },
      triggerReplay(): boolean {
        return engine.startReplay(engine.screen === 'summary' ? 'summary' : 'playing');
      },
      skipReplay(): void {
        engine.skipReplay();
      },
      simulateFire(): boolean {
        if (engine.screen !== 'playing') return false;
        const res = engine.weaponSystem.forceFire();
        if (!res.fired) return false;
        engine.executeShot(res.spreadRad, res.weaponId);
        engine.recordCurrentReplayFrame();
        engine.pushHudState();
        return true;
      },
      setAds(active: boolean): void {
        engine.debugAdsOverride = active;
      },
      setPause(paused: boolean): void {
        if (paused && engine.screen === 'playing') {
          engine.pauseGame();
        } else if (!paused && engine.screen === 'paused') {
          engine.resumeGame();
        }
      },
      getCanvasStats(): { width: number; height: number; nonBlank: boolean } {
        engine.renderFrame();
        const gl = engine.renderer.getContext();
        const width = engine.canvas.width;
        const height = engine.canvas.height;
        let nonBlank = false;
        if (width > 0 && height > 0) {
          const samples = [
            [0.5, 0.5],
            [0.25, 0.3],
            [0.75, 0.7],
            [0.2, 0.75],
            [0.8, 0.25],
          ];
          const colors = new Set<string>();
          for (let i = 0; i < samples.length; i++) {
            const sx = Math.min(width - 1, Math.floor(samples[i][0] * width));
            const sy = Math.min(height - 1, Math.floor(samples[i][1] * height));
            gl.readPixels(sx, sy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, engine.tmpPixelBuf);
            colors.add(
              `${engine.tmpPixelBuf[0]},${engine.tmpPixelBuf[1]},${engine.tmpPixelBuf[2]},${engine.tmpPixelBuf[3]}`,
            );
            if (engine.tmpPixelBuf[3] > 0 && colors.size >= 2) {
              nonBlank = true;
              break;
            }
          }
          // Fallback: also verify non-zero alpha if scene is uniform sky
          if (!nonBlank && engine.tmpPixelBuf[3] > 0) {
            nonBlank =
              engine.tmpPixelBuf[0] !== 0 ||
              engine.tmpPixelBuf[1] !== 0 ||
              engine.tmpPixelBuf[2] !== 0;
          }
        }
        return { width, height, nonBlank };
      },
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unsubscribePointerLock();
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleGlobalKeyDown);
    this.canvas.removeEventListener('mousedown', this.handleCanvasMouseDown);

    if (window.__SNAP_DEBUG__) {
      delete window.__SNAP_DEBUG__;
    }

    if (this.currentLevel) {
      this.worldScene.remove(this.currentLevel.group);
      disposeLevelGroup(this.currentLevel);
      this.currentLevel = null;
    }
    this.enemyManager.dispose();
    this.particles.dispose();
    this.weaponModels.dispose();
    this.skyDome.geometry.dispose();
    this.palette.dispose();
    this.audio.dispose();
    this.input.dispose();
    this.ui.dispose();
    this.renderer.dispose();
  }
}
