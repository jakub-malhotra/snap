import {
  DIFFICULTY_CONFIGS,
  DIFFICULTY_TIERS,
  FOV_MAX,
  FOV_MIN,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  type AppScreen,
  type DifficultyTier,
  type GameMode,
  type HudState,
  type PersonalBests,
  type RunStats,
  type Settings,
} from '../engine/types';

export interface UICallbacks {
  onStartMode: (mode: GameMode) => void;
  onResume: () => void;
  onRestart: () => void;
  onRestartSameSeed: () => void;
  onReturnToMenu: () => void;
  onWatchReplay: () => void;
  onSkipReplay: () => void;
  onSettingsChange: (partial: Partial<Settings>) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function formatTime(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const secs = Math.floor(rem);
  const centis = Math.floor((rem - secs) * 100 + 1e-6);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(
    Math.min(centis, 99),
  ).padStart(2, '0')}`;
}

function formatWave(wave: number): string {
  const safe = Number.isFinite(wave) ? Math.max(0, Math.floor(wave)) : 0;
  return String(safe).padStart(2, '0');
}

function formatPercent(num: number, den: number): string {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return '0%';
  return `${Math.round(clamp(num / den, 0, 1) * 100)}%`;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, value);
    }
  }
  return node;
}

function createArrowIcon(): SVGSVGElement {
  const svg = createSvgEl('svg', {
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.classList.add('snap-mode-card__arrow');
  svg.appendChild(
    createSvgEl('path', {
      d: 'M3 8H13M9 4L13 8L9 12',
      stroke: 'currentColor',
      'stroke-width': '1.4',
      'stroke-linecap': 'square',
    }),
  );
  return svg;
}

function createCloseIcon(): SVGSVGElement {
  const svg = createSvgEl('svg', {
    viewBox: '0 0 16 16',
    fill: 'none',
    width: '12',
    height: '12',
    'aria-hidden': 'true',
  });
  svg.appendChild(
    createSvgEl('path', {
      d: 'M4 4L12 12M12 4L4 12',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'square',
    }),
  );
  return svg;
}

function createSettingsIcon(): SVGSVGElement {
  const svg = createSvgEl('svg', {
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
  });
  svg.classList.add('snap-btn__icon');
  svg.appendChild(
    createSvgEl('path', {
      d: 'M2 4H14M2 8H14M2 12H14',
      stroke: 'currentColor',
      'stroke-width': '1.3',
    }),
  );
  svg.appendChild(
    createSvgEl('rect', {
      x: '4.5',
      y: '2.5',
      width: '2.5',
      height: '3',
      fill: 'currentColor',
    }),
  );
  svg.appendChild(
    createSvgEl('rect', {
      x: '9.5',
      y: '6.5',
      width: '2.5',
      height: '3',
      fill: 'currentColor',
    }),
  );
  svg.appendChild(
    createSvgEl('rect', {
      x: '5.5',
      y: '10.5',
      width: '2.5',
      height: '3',
      fill: 'currentColor',
    }),
  );
  return svg;
}

function createKeycapItem(keyText: string, labelText: string): HTMLElement {
  const item = createEl('span', 'snap-control-item');
  item.appendChild(createEl('span', 'snap-keycap', keyText));
  item.appendChild(document.createTextNode(labelText));
  return item;
}

function setSliderFill(input: HTMLInputElement, value: number, min: number, max: number): void {
  const pct = clamp((value - min) / (max - min), 0, 1) * 100;
  input.style.setProperty('--fill-pct', `${pct.toFixed(1)}%`);
}

export class UIManager {
  private readonly root: HTMLElement;
  private readonly callbacks: UICallbacks;
  private readonly shell: HTMLDivElement;

  private settings: Settings;
  private records: PersonalBests;
  private currentScreen: AppScreen = 'menu';
  private menuSettingsOpen = false;
  private disposed = false;

  // Screens
  private readonly menuScreen: HTMLDivElement;
  private readonly hudScreen: HTMLDivElement;
  private readonly pauseScreen: HTMLDivElement;
  private readonly replayScreen: HTMLDivElement;
  private readonly summaryScreen: HTMLDivElement;

  // Menu refs
  private readonly killhouseBestLabelEl: HTMLSpanElement;
  private readonly killhouseBestEl: HTMLSpanElement;
  private readonly gauntletBestLabelEl: HTMLSpanElement;
  private readonly gauntletBestEl: HTMLSpanElement;
  private readonly menuDiffSlider: HTMLInputElement;
  private readonly menuDiffBadgeEl: HTMLSpanElement;
  private readonly menuDiffDescEl: HTMLSpanElement;
  private readonly menuDiffStops: HTMLButtonElement[] = [];
  private readonly menuSettingsOverlay: HTMLDivElement;
  private readonly menuSettingsSlot: HTMLDivElement;

  // Pause refs
  private readonly pauseSettingsSlot: HTMLDivElement;

  // Shared Settings Controls (single instance so data-testids are always unique)
  private readonly settingsGroup: HTMLDivElement;
  private readonly difficultySlider: HTMLInputElement;
  private readonly difficultyValueEl: HTMLSpanElement;
  private readonly sensitivitySlider: HTMLInputElement;
  private readonly sensitivityValueEl: HTMLSpanElement;
  private readonly fovSlider: HTMLInputElement;
  private readonly fovValueEl: HTMLSpanElement;
  private readonly volumeSlider: HTMLInputElement;
  private readonly volumeValueEl: HTMLSpanElement;
  private readonly leanToggleBtn: HTMLButtonElement;
  private readonly leanHoldOpt: HTMLSpanElement;
  private readonly leanToggleOpt: HTMLSpanElement;

  // HUD refs
  private readonly damageVignetteEl: HTMLDivElement;
  private readonly damageArcEl: HTMLDivElement;
  private readonly scopeEl: HTMLDivElement;
  private readonly crosshairEl: HTMLDivElement;
  private readonly chTop: HTMLSpanElement;
  private readonly chBottom: HTMLSpanElement;
  private readonly chLeft: HTMLSpanElement;
  private readonly chRight: HTMLSpanElement;
  private readonly hitmarkerEl: HTMLDivElement;
  private readonly hudTimerEl: HTMLDivElement;
  private readonly hudPillEl: HTMLDivElement;
  private readonly hudPillTextEl: HTMLSpanElement;
  private readonly hudMetaEl: HTMLDivElement;
  private readonly wavePromptEl: HTMLDivElement;
  private readonly hpBoxEl: HTMLDivElement;
  private readonly hpValueEl: HTMLSpanElement;
  private readonly hpFillEl: HTMLDivElement;
  private readonly ammoBoxEl: HTMLDivElement;
  private readonly ammoWeaponEl: HTMLSpanElement;
  private readonly ammoValueEl: HTMLSpanElement;
  private readonly ammoHintEl: HTMLSpanElement;
  private readonly pointerHintEl: HTMLDivElement;

  // Replay refs
  private readonly replayFillEl: HTMLDivElement;

  // Summary refs
  private readonly summaryCardEl: HTMLDivElement;
  private readonly summaryModeEl: HTMLSpanElement;
  private readonly summaryNewBestEl: HTMLSpanElement;
  private readonly summaryPrimaryLabelEl: HTMLSpanElement;
  private readonly summaryPrimaryValueEl: HTMLSpanElement;
  private readonly summaryOutcomeEl: HTMLSpanElement;
  private readonly summaryKillsEl: HTMLSpanElement;
  private readonly summaryHeadshotEl: HTMLSpanElement;
  private readonly summaryAccuracyEl: HTMLSpanElement;
  private readonly summarySubLeftEl: HTMLSpanElement;
  private readonly summarySubRightEl: HTMLSpanElement;
  private readonly summaryWatchReplayBtn: HTMLButtonElement;

  // HUD diff cache to minimize DOM writes per frame
  private lastTimerText = '';
  private lastTimerIdle: boolean | null = null;
  private lastPillText = '';
  private lastPillUnlocked: boolean | null = null;
  private lastMetaText = '';
  private lastMetaDiff: DifficultyTier | null = null;
  private lastHpText = '';
  private lastHpScale = -1;
  private lastHpLow: boolean | null = null;
  private lastWeaponLabel = '';
  private lastAmmoText = '';
  private lastAmmoEmpty: boolean | null = null;
  private lastAmmoHint = '';
  private lastAmmoHintVisible: boolean | null = null;
  private lastAmmoHintUrgent: boolean | null = null;
  private lastSpreadPx = -1;
  private lastCrosshairOpacity = -1;
  private lastScopeAlpha = -1;
  private lastHitmarkerAlpha = -1;
  private lastHitmarkerHeadshot: boolean | null = null;
  private lastDamageAlpha = -1;
  private lastDamageAngle: number | null = null;
  private lastWavePrompt: boolean | null = null;
  private lastPointerHint: boolean | null = null;
  private lastReplayScale = -1;

  private readonly cleanups: Array<() => void> = [];

  constructor(
    root: HTMLElement,
    callbacks: UICallbacks,
    initialSettings: Settings,
    initialRecords: PersonalBests,
  ) {
    this.root = root;
    this.callbacks = callbacks;
    this.settings = { ...initialSettings };
    this.records = { ...initialRecords };

    this.shell = createEl('div', 'snap-ui');

    // Build shared settings control block once
    const settingsBuilt = this.buildSettingsControls();
    this.settingsGroup = settingsBuilt.group;
    this.difficultySlider = settingsBuilt.difficultySlider;
    this.difficultyValueEl = settingsBuilt.difficultyValueEl;
    this.sensitivitySlider = settingsBuilt.sensitivitySlider;
    this.sensitivityValueEl = settingsBuilt.sensitivityValueEl;
    this.fovSlider = settingsBuilt.fovSlider;
    this.fovValueEl = settingsBuilt.fovValueEl;
    this.volumeSlider = settingsBuilt.volumeSlider;
    this.volumeValueEl = settingsBuilt.volumeValueEl;
    this.leanToggleBtn = settingsBuilt.leanToggleBtn;
    this.leanHoldOpt = settingsBuilt.leanHoldOpt;
    this.leanToggleOpt = settingsBuilt.leanToggleOpt;

    // Main Menu
    const menuBuilt = this.buildMenuScreen();
    this.menuScreen = menuBuilt.screen;
    this.killhouseBestLabelEl = menuBuilt.killhouseBestLabelEl;
    this.killhouseBestEl = menuBuilt.killhouseBestEl;
    this.gauntletBestLabelEl = menuBuilt.gauntletBestLabelEl;
    this.gauntletBestEl = menuBuilt.gauntletBestEl;
    this.menuDiffSlider = menuBuilt.diffSlider;
    this.menuDiffBadgeEl = menuBuilt.diffBadgeEl;
    this.menuDiffDescEl = menuBuilt.diffDescEl;
    this.menuDiffStops.push(...menuBuilt.diffStops);
    this.menuSettingsOverlay = menuBuilt.settingsOverlay;
    this.menuSettingsSlot = menuBuilt.settingsSlot;

    // HUD
    const hudBuilt = this.buildHudScreen();
    this.hudScreen = hudBuilt.screen;
    this.damageVignetteEl = hudBuilt.damageVignetteEl;
    this.damageArcEl = hudBuilt.damageArcEl;
    this.scopeEl = hudBuilt.scopeEl;
    this.crosshairEl = hudBuilt.crosshairEl;
    this.chTop = hudBuilt.chTop;
    this.chBottom = hudBuilt.chBottom;
    this.chLeft = hudBuilt.chLeft;
    this.chRight = hudBuilt.chRight;
    this.hitmarkerEl = hudBuilt.hitmarkerEl;
    this.hudTimerEl = hudBuilt.hudTimerEl;
    this.hudPillEl = hudBuilt.hudPillEl;
    this.hudPillTextEl = hudBuilt.hudPillTextEl;
    this.hudMetaEl = hudBuilt.hudMetaEl;
    this.wavePromptEl = hudBuilt.wavePromptEl;
    this.hpBoxEl = hudBuilt.hpBoxEl;
    this.hpValueEl = hudBuilt.hpValueEl;
    this.hpFillEl = hudBuilt.hpFillEl;
    this.ammoBoxEl = hudBuilt.ammoBoxEl;
    this.ammoWeaponEl = hudBuilt.ammoWeaponEl;
    this.ammoValueEl = hudBuilt.ammoValueEl;
    this.ammoHintEl = hudBuilt.ammoHintEl;
    this.pointerHintEl = hudBuilt.pointerHintEl;

    // Pause Menu
    const pauseBuilt = this.buildPauseScreen();
    this.pauseScreen = pauseBuilt.screen;
    this.pauseSettingsSlot = pauseBuilt.settingsSlot;
    this.pauseSettingsSlot.appendChild(this.settingsGroup);

    // Replay Overlay
    const replayBuilt = this.buildReplayScreen();
    this.replayScreen = replayBuilt.screen;
    this.replayFillEl = replayBuilt.progressFillEl;

    // Summary Card
    const summaryBuilt = this.buildSummaryScreen();
    this.summaryScreen = summaryBuilt.screen;
    this.summaryCardEl = summaryBuilt.cardEl;
    this.summaryModeEl = summaryBuilt.modeEl;
    this.summaryNewBestEl = summaryBuilt.newBestEl;
    this.summaryPrimaryLabelEl = summaryBuilt.primaryLabelEl;
    this.summaryPrimaryValueEl = summaryBuilt.primaryValueEl;
    this.summaryOutcomeEl = summaryBuilt.outcomeEl;
    this.summaryKillsEl = summaryBuilt.killsEl;
    this.summaryHeadshotEl = summaryBuilt.headshotEl;
    this.summaryAccuracyEl = summaryBuilt.accuracyEl;
    this.summarySubLeftEl = summaryBuilt.subLeftEl;
    this.summarySubRightEl = summaryBuilt.subRightEl;
    this.summaryWatchReplayBtn = summaryBuilt.watchReplayBtn;

    this.shell.append(
      this.menuScreen,
      this.hudScreen,
      this.pauseScreen,
      this.replayScreen,
      this.summaryScreen,
    );
    this.root.appendChild(this.shell);

    // Close menu settings drawer on Escape
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && this.currentScreen === 'menu' && this.menuSettingsOpen) {
        ev.preventDefault();
        this.setMenuSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    this.cleanups.push(() => window.removeEventListener('keydown', onKeyDown));

    this.updateSettings(initialSettings);
    this.updateRecords(initialRecords);
    this.setScreen('menu');
  }

  public setScreen(screen: AppScreen): void {
    if (this.disposed) return;
    this.currentScreen = screen;

    if (screen !== 'menu' && this.menuSettingsOpen) {
      this.setMenuSettingsOpen(false);
    }

    if (screen === 'paused' && this.settingsGroup.parentElement !== this.pauseSettingsSlot) {
      this.pauseSettingsSlot.appendChild(this.settingsGroup);
    }

    this.menuScreen.classList.toggle('is-active', screen === 'menu');
    this.hudScreen.classList.toggle('is-active', screen === 'playing');
    this.pauseScreen.classList.toggle('is-active', screen === 'paused');
    this.replayScreen.classList.toggle('is-active', screen === 'replay');
    this.summaryScreen.classList.toggle('is-active', screen === 'summary');

    if (screen !== 'playing') {
      this.pointerHintEl.classList.remove('is-visible');
      this.lastPointerHint = false;
    }

    if (screen === 'replay') {
      if (this.scopeEl.parentElement !== this.replayScreen) {
        this.replayScreen.insertBefore(this.scopeEl, this.replayScreen.firstChild);
        this.replayScreen.insertBefore(this.hitmarkerEl, this.scopeEl.nextSibling);
      }
      this.updateReplay(0, 0, 0, false);
    } else {
      if (this.scopeEl.parentElement !== this.hudScreen) {
        this.hudScreen.insertBefore(this.scopeEl, this.damageArcEl.nextSibling);
        this.hudScreen.insertBefore(this.hitmarkerEl, this.crosshairEl.nextSibling);
      }
      if (screen !== 'playing') {
        this.applyScopeAlpha(0);
        this.applyHitmarker(0, false);
      }
    }
  }

  public updateHud(state: HudState): void {
    if (this.disposed) return;

    // Timer
    const timerText = formatTime(state.timerSec);
    if (timerText !== this.lastTimerText) {
      this.hudTimerEl.textContent = timerText;
      this.lastTimerText = timerText;
    }
    const timerIdle = !state.timerRunning;
    if (timerIdle !== this.lastTimerIdle) {
      this.hudTimerEl.classList.toggle('is-idle', timerIdle);
      this.lastTimerIdle = timerIdle;
    }

    // Mode pill
    const pillText =
      state.mode === 'killhouse'
        ? state.finishUnlocked && state.targetsRemaining === 0
          ? `TARGETS 0 / ${state.targetsTotal} · FINISH`
          : `TARGETS ${state.targetsRemaining} / ${state.targetsTotal}`
        : `WAVE ${formatWave(state.wave)} · ${state.kills} ${state.kills === 1 ? 'KILL' : 'KILLS'}`;
    if (pillText !== this.lastPillText) {
      this.hudPillTextEl.textContent = pillText;
      this.lastPillText = pillText;
    }
    const pillUnlocked = state.mode === 'killhouse' && state.finishUnlocked;
    if (pillUnlocked !== this.lastPillUnlocked) {
      this.hudPillEl.classList.toggle('is-unlocked', pillUnlocked);
      this.lastPillUnlocked = pillUnlocked;
    }

    // Difficulty & Seed meta tag
    const diffCfg = DIFFICULTY_CONFIGS[state.difficulty];
    const metaText =
      state.seed !== undefined ? `${diffCfg.label} · SEED #${state.seed}` : diffCfg.label;
    if (metaText !== this.lastMetaText) {
      this.hudMetaEl.textContent = metaText;
      this.lastMetaText = metaText;
    }
    if (state.difficulty !== this.lastMetaDiff) {
      this.hudMetaEl.className = `snap-hud-meta is-${state.difficulty}`;
      this.lastMetaDiff = state.difficulty;
    }

    // Health
    const maxHp = Math.max(1, state.maxHealth);
    const hp = Math.max(0, Math.ceil(state.health));
    const hpScale = clamp(state.health / maxHp, 0, 1);
    const hpText = String(hp);
    if (hpText !== this.lastHpText) {
      this.hpValueEl.textContent = hpText;
      this.lastHpText = hpText;
    }
    if (Math.abs(hpScale - this.lastHpScale) > 0.002) {
      this.hpFillEl.style.transform = `scaleX(${hpScale.toFixed(4)})`;
      this.lastHpScale = hpScale;
    }
    const hpLow = hpScale <= 0.3;
    if (hpLow !== this.lastHpLow) {
      this.hpBoxEl.classList.toggle('is-low', hpLow);
      this.lastHpLow = hpLow;
    }

    // Ammo
    const weaponLabel = state.weaponId === 'sniper' ? 'SNIPER' : 'CARBINE';
    if (weaponLabel !== this.lastWeaponLabel) {
      this.ammoWeaponEl.textContent = weaponLabel;
      this.lastWeaponLabel = weaponLabel;
    }
    const ammoText = `${Math.max(0, state.ammo)} / ${Math.max(0, state.magSize)}`;
    if (ammoText !== this.lastAmmoText) {
      this.ammoValueEl.textContent = ammoText;
      this.lastAmmoText = ammoText;
    }
    const ammoEmpty = state.ammo <= 0;
    if (ammoEmpty !== this.lastAmmoEmpty) {
      this.ammoBoxEl.classList.toggle('is-empty', ammoEmpty);
      this.lastAmmoEmpty = ammoEmpty;
    }
    const lowThreshold = state.weaponId === 'sniper' ? 1 : Math.ceil(state.magSize * 0.25);
    let hintText = '';
    let hintVisible = false;
    let hintUrgent = false;
    if (state.reloading) {
      hintText = 'RELOADING';
      hintVisible = true;
    } else if (state.ammo <= 0) {
      hintText = 'RELOAD · [R]';
      hintVisible = true;
      hintUrgent = true;
    } else if (state.ammo <= lowThreshold) {
      hintText = '[R] RELOAD';
      hintVisible = true;
    }
    if (hintText !== this.lastAmmoHint) {
      this.ammoHintEl.textContent = hintText;
      this.lastAmmoHint = hintText;
    }
    if (hintVisible !== this.lastAmmoHintVisible) {
      this.ammoHintEl.classList.toggle('is-visible', hintVisible);
      this.lastAmmoHintVisible = hintVisible;
    }
    if (hintUrgent !== this.lastAmmoHintUrgent) {
      this.ammoHintEl.classList.toggle('is-urgent', hintUrgent);
      this.lastAmmoHintUrgent = hintUrgent;
    }

    // Dynamic 4-line crosshair
    const spread = clamp(state.spreadPx, 3, 64);
    if (Math.abs(spread - this.lastSpreadPx) > 0.15) {
      const s = spread.toFixed(1);
      this.chTop.style.transform = `translate3d(0, -${s}px, 0)`;
      this.chBottom.style.transform = `translate3d(0, ${s}px, 0)`;
      this.chLeft.style.transform = `translate3d(-${s}px, 0, 0)`;
      this.chRight.style.transform = `translate3d(${s}px, 0, 0)`;
      this.lastSpreadPx = spread;
    }

    const ads = clamp(state.adsProgress, 0, 1);
    const scopeAlpha = clamp(state.scopeAlpha, 0, 1);
    const crosshairOpacity =
      scopeAlpha > 0.05 || ads >= 0.6 ? 0 : clamp(1 - ads / 0.6, 0, 1);
    if (
      Math.abs(crosshairOpacity - this.lastCrosshairOpacity) > 0.01 ||
      (crosshairOpacity === 0 && this.lastCrosshairOpacity !== 0)
    ) {
      this.crosshairEl.style.opacity = crosshairOpacity.toFixed(3);
      this.crosshairEl.style.visibility = crosshairOpacity > 0.005 ? 'visible' : 'hidden';
      this.lastCrosshairOpacity = crosshairOpacity;
    }

    // Sniper scope overlay & hitmarker flash
    this.applyScopeAlpha(scopeAlpha);
    this.applyHitmarker(state.hitmarkerAlpha, state.hitmarkerHeadshot);

    // Damage vignette + directional arc
    const dmgAlpha = clamp(state.damageFlashAlpha, 0, 1);
    if (Math.abs(dmgAlpha - this.lastDamageAlpha) > 0.005) {
      this.damageVignetteEl.style.opacity = dmgAlpha.toFixed(3);
      this.lastDamageAlpha = dmgAlpha;
    }
    const hasArc = dmgAlpha > 0.01 && state.damageAngleRad !== null;
    if (hasArc) {
      const angle = state.damageAngleRad as number;
      this.damageArcEl.style.visibility = 'visible';
      this.damageArcEl.style.opacity = clamp(dmgAlpha * 1.15, 0, 1).toFixed(3);
      if (this.lastDamageAngle === null || Math.abs(angle - this.lastDamageAngle) > 0.005) {
        this.damageArcEl.style.transform = `rotate(${angle.toFixed(4)}rad)`;
        this.lastDamageAngle = angle;
      }
    } else if (this.lastDamageAngle !== null || this.damageArcEl.style.visibility !== 'hidden') {
      this.damageArcEl.style.opacity = '0';
      this.damageArcEl.style.visibility = 'hidden';
      this.lastDamageAngle = null;
    }

    // Wave breath prompt
    if (state.waveBreathPrompt !== this.lastWavePrompt) {
      this.wavePromptEl.classList.toggle('is-visible', state.waveBreathPrompt);
      this.lastWavePrompt = state.waveBreathPrompt;
    }

    // Pointer lock hint (only during active play)
    const showPointerHint = this.currentScreen === 'playing' && !state.pointerLocked;
    if (showPointerHint !== this.lastPointerHint) {
      this.pointerHintEl.classList.toggle('is-visible', showPointerHint);
      this.lastPointerHint = showPointerHint;
    }
  }

  private applyScopeAlpha(alpha: number): void {
    const scopeAlpha = clamp(alpha, 0, 1);
    if (
      Math.abs(scopeAlpha - this.lastScopeAlpha) > 0.005 ||
      (scopeAlpha === 0 && this.lastScopeAlpha !== 0)
    ) {
      this.scopeEl.style.opacity = scopeAlpha.toFixed(3);
      this.scopeEl.style.visibility = scopeAlpha > 0.005 ? 'visible' : 'hidden';
      this.lastScopeAlpha = scopeAlpha;
    }
  }

  private applyHitmarker(alpha: number, isHeadshot: boolean): void {
    const hmAlpha = clamp(alpha, 0, 1);
    if (
      Math.abs(hmAlpha - this.lastHitmarkerAlpha) > 0.005 ||
      (hmAlpha === 0 && this.lastHitmarkerAlpha !== 0)
    ) {
      this.hitmarkerEl.style.opacity = hmAlpha.toFixed(3);
      this.hitmarkerEl.style.visibility = hmAlpha > 0.01 ? 'visible' : 'hidden';
      const scale = 1 + (1 - hmAlpha) * 0.14;
      this.hitmarkerEl.style.transform = `scale(${scale.toFixed(3)})`;
      this.lastHitmarkerAlpha = hmAlpha;
    }
    if (isHeadshot !== this.lastHitmarkerHeadshot) {
      this.hitmarkerEl.classList.toggle('is-headshot', isHeadshot);
      this.lastHitmarkerHeadshot = isHeadshot;
    }
  }

  public updateReplay(
    progress: number,
    scopeAlpha = 0,
    hitmarkerAlpha = 0,
    hitmarkerHeadshot = false,
  ): void {
    if (this.disposed) return;
    const p = clamp(progress, 0, 1);
    if (Math.abs(p - this.lastReplayScale) > 0.001) {
      this.replayFillEl.style.transform = `scaleX(${p.toFixed(4)})`;
      this.lastReplayScale = p;
    }
    this.applyScopeAlpha(scopeAlpha);
    this.applyHitmarker(hitmarkerAlpha, hitmarkerHeadshot);
  }

  public showSummary(stats: RunStats, hasReplay: boolean): void {
    if (this.disposed) return;

    const isGauntlet = stats.mode === 'gauntlet';
    const diffLabel = DIFFICULTY_CONFIGS[stats.difficulty].label;
    this.summaryCardEl.classList.toggle('is-gauntlet', isGauntlet);
    this.summaryModeEl.textContent = `${isGauntlet ? 'GAUNTLET' : 'KILLHOUSE'} · ${diffLabel}`;
    this.summaryNewBestEl.classList.toggle('is-visible', stats.isNewBest);

    if (isGauntlet) {
      this.summaryPrimaryLabelEl.textContent = 'WAVE REACHED';
      this.summaryPrimaryValueEl.textContent = `WAVE ${formatWave(stats.wave)}`;
      this.summaryOutcomeEl.textContent = stats.victory ? 'ARENA CLEARED' : 'RUN ENDED';
      this.summarySubLeftEl.textContent =
        stats.seed !== undefined
          ? `TIME ${formatTime(stats.timeSec)} · #${stats.seed}`
          : `TIME  ${formatTime(stats.timeSec)}`;
    } else {
      this.summaryPrimaryLabelEl.textContent = 'CLEAR TIME';
      this.summaryPrimaryValueEl.textContent = formatTime(stats.timeSec);
      this.summaryOutcomeEl.textContent = stats.victory ? 'COURSE CLEARED' : 'RUN INCOMPLETE';
      this.summarySubLeftEl.textContent =
        stats.seed !== undefined
          ? `SEED #${stats.seed} · ${diffLabel}`
          : `TACTICAL CQB · ${diffLabel}`;
    }

    this.summaryKillsEl.textContent = String(Math.max(0, stats.kills));
    this.summaryHeadshotEl.textContent = formatPercent(stats.headshots, stats.kills);
    this.summaryAccuracyEl.textContent = formatPercent(stats.shotsHit, stats.shotsFired);
    this.summarySubRightEl.textContent = `HITS  ${Math.max(0, stats.shotsHit)} / ${Math.max(
      0,
      stats.shotsFired,
    )}`;

    this.summaryWatchReplayBtn.disabled = !hasReplay;
    this.summaryWatchReplayBtn.style.display = hasReplay ? '' : 'none';

    this.setScreen('summary');
  }

  public updateSettings(settings: Settings): void {
    if (this.disposed) return;
    this.settings = { ...settings };

    const sens = clamp(settings.sensitivity, SENSITIVITY_MIN, SENSITIVITY_MAX);
    this.sensitivitySlider.value = sens.toFixed(2);
    this.sensitivityValueEl.textContent = `${sens.toFixed(2)}×`;
    setSliderFill(this.sensitivitySlider, sens, SENSITIVITY_MIN, SENSITIVITY_MAX);

    const fov = Math.round(clamp(settings.fov, FOV_MIN, FOV_MAX));
    this.fovSlider.value = String(fov);
    this.fovValueEl.textContent = `${fov}°`;
    setSliderFill(this.fovSlider, fov, FOV_MIN, FOV_MAX);

    const volPct = Math.round(clamp(settings.volume, 0, 1) * 100);
    this.volumeSlider.value = String(volPct);
    this.volumeValueEl.textContent = `${volPct}%`;
    setSliderFill(this.volumeSlider, volPct, 0, 100);

    const isToggle = settings.leanMode === 'toggle';
    this.leanToggleBtn.setAttribute('aria-checked', String(isToggle));
    this.leanHoldOpt.classList.toggle('is-selected', !isToggle);
    this.leanToggleOpt.classList.toggle('is-selected', isToggle);

    const diffTier = DIFFICULTY_TIERS.includes(settings.difficulty) ? settings.difficulty : 'standard';
    const diffIdx = DIFFICULTY_TIERS.indexOf(diffTier);
    const diffCfg = DIFFICULTY_CONFIGS[diffTier];
    this.difficultySlider.value = String(diffIdx);
    this.difficultyValueEl.textContent = diffCfg.label;
    setSliderFill(this.difficultySlider, diffIdx, 0, DIFFICULTY_TIERS.length - 1);

    this.menuDiffSlider.value = String(diffIdx);
    setSliderFill(this.menuDiffSlider, diffIdx, 0, DIFFICULTY_TIERS.length - 1);
    this.menuDiffBadgeEl.textContent = diffCfg.label;
    this.menuDiffBadgeEl.className = `snap-difficulty__badge is-${diffTier}`;
    this.menuDiffDescEl.textContent = diffCfg.shortDesc;
    for (let i = 0; i < this.menuDiffStops.length; i++) {
      this.menuDiffStops[i].classList.toggle('is-active', i === diffIdx);
    }
    this.updateRecords(this.records);
  }

  public updateRecords(records: PersonalBests): void {
    if (this.disposed) return;
    this.records = { ...records };
    const tier = this.settings.difficulty ?? 'standard';
    const tierLabel = DIFFICULTY_CONFIGS[tier].label;

    const khByDiff = records.killhouseByDifficulty?.[tier];
    const khSec =
      khByDiff?.sec ?? (tier === 'standard' ? records.killhouseBestSec : null);
    const khSeed =
      khByDiff?.seed ?? (tier === 'standard' ? records.killhouseBestSeed ?? null : null);

    this.killhouseBestLabelEl.textContent =
      khSeed != null ? `${tierLabel} · #${khSeed}` : `BEST · ${tierLabel}`;
    this.killhouseBestEl.textContent = khSec !== null ? formatTime(khSec) : '--:--.--';

    const gtByDiff = records.gauntletByDifficulty?.[tier];
    const gtWave =
      gtByDiff?.wave ?? (tier === 'standard' ? records.gauntletBestWave : 0);
    this.gauntletBestLabelEl.textContent = `BEST · ${tierLabel}`;
    this.gauntletBestEl.textContent = gtWave > 0 ? `W${formatWave(gtWave)}` : 'W--';
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    this.shell.remove();
  }

  private setMenuSettingsOpen(open: boolean): void {
    this.menuSettingsOpen = open;
    if (open && this.settingsGroup.parentElement !== this.menuSettingsSlot) {
      this.menuSettingsSlot.appendChild(this.settingsGroup);
    }
    this.menuSettingsOverlay.classList.toggle('is-open', open);
    this.menuSettingsOverlay.setAttribute('aria-hidden', String(!open));
  }

  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
  ): void {
    target.addEventListener(type, handler);
    this.cleanups.push(() => target.removeEventListener(type, handler));
  }

  private buildSettingsControls() {
    const group = createEl('div', 'snap-settings');

    // Difficulty
    const diffRow = createEl('div', 'snap-setting-row');
    const diffHead = createEl('div', 'snap-setting-head');
    diffHead.appendChild(createEl('label', 'snap-setting-label', 'Difficulty'));
    const difficultyValueEl = createEl('span', 'snap-setting-value', 'STANDARD');
    diffHead.appendChild(difficultyValueEl);
    const difficultySlider = createEl('input', 'snap-slider');
    difficultySlider.type = 'range';
    difficultySlider.min = '0';
    difficultySlider.max = String(DIFFICULTY_TIERS.length - 1);
    difficultySlider.step = '1';
    difficultySlider.setAttribute('data-testid', 'slider-difficulty-settings');
    difficultySlider.setAttribute('aria-label', 'Difficulty');
    diffRow.append(diffHead, difficultySlider);

    this.listen(difficultySlider, 'input', () => {
      const idx = Math.round(clamp(parseFloat(difficultySlider.value), 0, DIFFICULTY_TIERS.length - 1));
      const tier = DIFFICULTY_TIERS[idx];
      this.settings.difficulty = tier;
      this.callbacks.onSettingsChange({ difficulty: tier });
    });

    // Sensitivity
    const sensRow = createEl('div', 'snap-setting-row');
    const sensHead = createEl('div', 'snap-setting-head');
    sensHead.appendChild(createEl('label', 'snap-setting-label', 'Mouse Sensitivity'));
    const sensitivityValueEl = createEl('span', 'snap-setting-value', '1.00×');
    sensHead.appendChild(sensitivityValueEl);
    const sensitivitySlider = createEl('input', 'snap-slider');
    sensitivitySlider.type = 'range';
    sensitivitySlider.min = String(SENSITIVITY_MIN);
    sensitivitySlider.max = String(SENSITIVITY_MAX);
    sensitivitySlider.step = '0.05';
    sensitivitySlider.setAttribute('data-testid', 'slider-sensitivity');
    sensitivitySlider.setAttribute('aria-label', 'Mouse Sensitivity');
    sensRow.append(sensHead, sensitivitySlider);

    this.listen(sensitivitySlider, 'input', () => {
      const value = clamp(parseFloat(sensitivitySlider.value), SENSITIVITY_MIN, SENSITIVITY_MAX);
      this.settings.sensitivity = value;
      sensitivityValueEl.textContent = `${value.toFixed(2)}×`;
      setSliderFill(sensitivitySlider, value, SENSITIVITY_MIN, SENSITIVITY_MAX);
      this.callbacks.onSettingsChange({ sensitivity: value });
    });

    // FOV
    const fovRow = createEl('div', 'snap-setting-row');
    const fovHead = createEl('div', 'snap-setting-head');
    fovHead.appendChild(createEl('label', 'snap-setting-label', 'Field of View'));
    const fovValueEl = createEl('span', 'snap-setting-value', '90°');
    fovHead.appendChild(fovValueEl);
    const fovSlider = createEl('input', 'snap-slider');
    fovSlider.type = 'range';
    fovSlider.min = String(FOV_MIN);
    fovSlider.max = String(FOV_MAX);
    fovSlider.step = '1';
    fovSlider.setAttribute('data-testid', 'slider-fov');
    fovSlider.setAttribute('aria-label', 'FOV');
    fovRow.append(fovHead, fovSlider);

    this.listen(fovSlider, 'input', () => {
      const value = Math.round(clamp(parseFloat(fovSlider.value), FOV_MIN, FOV_MAX));
      this.settings.fov = value;
      fovValueEl.textContent = `${value}°`;
      setSliderFill(fovSlider, value, FOV_MIN, FOV_MAX);
      this.callbacks.onSettingsChange({ fov: value });
    });

    // Volume
    const volRow = createEl('div', 'snap-setting-row');
    const volHead = createEl('div', 'snap-setting-head');
    volHead.appendChild(createEl('label', 'snap-setting-label', 'Master Volume'));
    const volumeValueEl = createEl('span', 'snap-setting-value', '70%');
    volHead.appendChild(volumeValueEl);
    const volumeSlider = createEl('input', 'snap-slider');
    volumeSlider.type = 'range';
    volumeSlider.min = '0';
    volumeSlider.max = '100';
    volumeSlider.step = '1';
    volumeSlider.setAttribute('data-testid', 'slider-volume');
    volumeSlider.setAttribute('aria-label', 'Volume');
    volRow.append(volHead, volumeSlider);

    this.listen(volumeSlider, 'input', () => {
      const pct = Math.round(clamp(parseFloat(volumeSlider.value), 0, 100));
      const value = pct / 100;
      this.settings.volume = value;
      volumeValueEl.textContent = `${pct}%`;
      setSliderFill(volumeSlider, pct, 0, 100);
      this.callbacks.onSettingsChange({ volume: value });
    });

    // Lean Mode
    const leanRow = createEl('div', 'snap-setting-row snap-setting-row--inline');
    leanRow.appendChild(createEl('span', 'snap-setting-label', 'Lean Mode'));
    const leanToggleBtn = createEl('button', 'snap-seg-toggle');
    leanToggleBtn.type = 'button';
    leanToggleBtn.setAttribute('role', 'switch');
    leanToggleBtn.setAttribute('aria-label', 'Lean Mode');
    leanToggleBtn.setAttribute('aria-checked', 'false');
    leanToggleBtn.setAttribute('data-testid', 'toggle-lean');
    const leanHoldOpt = createEl('span', 'snap-seg-toggle__opt is-selected', 'Hold');
    const leanToggleOpt = createEl('span', 'snap-seg-toggle__opt', 'Toggle');
    leanToggleBtn.append(leanHoldOpt, leanToggleOpt);
    leanRow.appendChild(leanToggleBtn);

    this.listen(leanToggleBtn, 'click', () => {
      const next = this.settings.leanMode === 'hold' ? 'toggle' : 'hold';
      this.settings.leanMode = next;
      const isToggle = next === 'toggle';
      leanToggleBtn.setAttribute('aria-checked', String(isToggle));
      leanHoldOpt.classList.toggle('is-selected', !isToggle);
      leanToggleOpt.classList.toggle('is-selected', isToggle);
      this.callbacks.onSettingsChange({ leanMode: next });
    });

    group.append(diffRow, sensRow, fovRow, volRow, leanRow);

    return {
      group,
      difficultySlider,
      difficultyValueEl,
      sensitivitySlider,
      sensitivityValueEl,
      fovSlider,
      fovValueEl,
      volumeSlider,
      volumeValueEl,
      leanToggleBtn,
      leanHoldOpt,
      leanToggleOpt,
    };
  }

  private buildMenuScreen() {
    const screen = createEl('div', 'snap-screen snap-screen--interactive snap-menu');
    screen.setAttribute('data-testid', 'main-menu');

    // Top row
    const top = createEl('div', 'snap-menu__top');
    const brand = createEl('header', 'snap-brand');
    brand.appendChild(createEl('h1', 'snap-brand__wordmark', 'SNAP'));
    const rule = createEl('div', 'snap-brand__rule');
    rule.appendChild(createEl('span', 'snap-brand__bar'));
    rule.appendChild(createEl('p', 'snap-brand__tagline', 'ZEN BRUTALIST FPS'));
    brand.appendChild(rule);

    const meta = createEl('div', 'snap-menu__meta');
    meta.appendChild(createEl('span', 'snap-menu__meta-dot'));
    meta.appendChild(createEl('span', undefined, 'LIVE RANGE · ESC PAUSE'));
    top.append(brand, meta);

    // Mode selection cards
    const center = createEl('div', 'snap-menu__center');
    const modes = createEl('nav', 'snap-modes');
    modes.setAttribute('aria-label', 'Game Modes');

    const killhouseCard = createEl('button', 'snap-mode-card snap-mode-card--killhouse');
    killhouseCard.type = 'button';
    killhouseCard.setAttribute('data-testid', 'mode-killhouse');
    const khBody = createEl('div', 'snap-mode-card__body');
    khBody.appendChild(createEl('span', 'snap-mode-card__eyebrow', '01 · TIME TRIAL'));
    khBody.appendChild(createEl('span', 'snap-mode-card__title', 'KILLHOUSE'));
    khBody.appendChild(
      createEl('span', 'snap-mode-card__desc', 'Tactical CQB · Q/E Lean · Carbine'),
    );
    const khSide = createEl('div', 'snap-mode-card__side');
    const killhouseBestLabelEl = createEl('span', 'snap-mode-card__best-label', 'BEST RUN');
    khSide.appendChild(killhouseBestLabelEl);
    const killhouseBestEl = createEl('span', 'snap-mode-card__best-value', '--:--.--');
    khSide.appendChild(killhouseBestEl);
    khSide.appendChild(createArrowIcon());
    killhouseCard.append(khBody, khSide);
    this.listen(killhouseCard, 'click', () => this.callbacks.onStartMode('killhouse'));

    const gauntletCard = createEl('button', 'snap-mode-card snap-mode-card--gauntlet');
    gauntletCard.type = 'button';
    gauntletCard.setAttribute('data-testid', 'mode-gauntlet');
    const gtBody = createEl('div', 'snap-mode-card__body');
    gtBody.appendChild(createEl('span', 'snap-mode-card__eyebrow', '02 · ENDLESS'));
    gtBody.appendChild(createEl('span', 'snap-mode-card__title', 'GAUNTLET'));
    gtBody.appendChild(
      createEl('span', 'snap-mode-card__desc', 'High-Speed Arena · Slide · Quickscope Sniper'),
    );
    const gtSide = createEl('div', 'snap-mode-card__side');
    const gauntletBestLabelEl = createEl('span', 'snap-mode-card__best-label', 'BEST · STANDARD');
    gtSide.appendChild(gauntletBestLabelEl);
    const gauntletBestEl = createEl('span', 'snap-mode-card__best-value', 'W--');
    gtSide.appendChild(gauntletBestEl);
    gtSide.appendChild(createArrowIcon());
    gauntletCard.append(gtBody, gtSide);
    this.listen(gauntletCard, 'click', () => this.callbacks.onStartMode('gauntlet'));

    // Main Menu Brutalist 4-tier Difficulty Slider
    const diffPanel = createEl('div', 'snap-difficulty');
    diffPanel.setAttribute('data-testid', 'menu-difficulty');
    const diffHead = createEl('div', 'snap-difficulty__head');
    diffHead.appendChild(createEl('span', 'snap-difficulty__label', 'DIFFICULTY'));
    const diffBadgeEl = createEl('span', 'snap-difficulty__badge is-standard', 'STANDARD');
    diffBadgeEl.setAttribute('data-testid', 'difficulty-badge');
    diffHead.appendChild(diffBadgeEl);

    const diffSlider = createEl('input', 'snap-slider snap-difficulty__slider');
    diffSlider.type = 'range';
    diffSlider.min = '0';
    diffSlider.max = String(DIFFICULTY_TIERS.length - 1);
    diffSlider.step = '1';
    diffSlider.setAttribute('data-testid', 'slider-difficulty');
    diffSlider.setAttribute('aria-label', 'Difficulty');
    this.listen(diffSlider, 'input', () => {
      const idx = Math.round(clamp(parseFloat(diffSlider.value), 0, DIFFICULTY_TIERS.length - 1));
      const tier = DIFFICULTY_TIERS[idx];
      this.settings.difficulty = tier;
      this.callbacks.onSettingsChange({ difficulty: tier });
    });

    const stopsRow = createEl('div', 'snap-difficulty__stops');
    const diffStops: HTMLButtonElement[] = [];
    for (let i = 0; i < DIFFICULTY_TIERS.length; i++) {
      const tier = DIFFICULTY_TIERS[i];
      const stopBtn = createEl('button', 'snap-difficulty__stop', DIFFICULTY_CONFIGS[tier].label);
      stopBtn.type = 'button';
      stopBtn.setAttribute('data-testid', `difficulty-stop-${tier}`);
      this.listen(stopBtn, 'click', () => {
        this.settings.difficulty = tier;
        this.callbacks.onSettingsChange({ difficulty: tier });
      });
      stopsRow.appendChild(stopBtn);
      diffStops.push(stopBtn);
    }

    const diffDescEl = createEl(
      'span',
      'snap-difficulty__desc',
      DIFFICULTY_CONFIGS.standard.shortDesc,
    );
    diffPanel.append(diffHead, diffSlider, stopsRow, diffDescEl);

    modes.append(killhouseCard, gauntletCard, diffPanel);
    center.appendChild(modes);

    // Bottom bar
    const bottom = createEl('div', 'snap-menu__bottom');
    const strip = createEl('div', 'snap-controls-strip');
    strip.append(
      createKeycapItem('WASD', 'Move'),
      createKeycapItem('SHIFT', 'Sprint'),
      createKeycapItem('Q/E', 'Lean'),
      createKeycapItem('CTRL', 'Slide'),
      createKeycapItem('RMB', 'ADS'),
      createKeycapItem('R', 'Reload'),
    );

    const settingsBtn = createEl('button', 'snap-btn');
    settingsBtn.type = 'button';
    settingsBtn.setAttribute('data-testid', 'btn-settings');
    settingsBtn.appendChild(createSettingsIcon());
    settingsBtn.appendChild(document.createTextNode('Settings'));
    this.listen(settingsBtn, 'click', () => this.setMenuSettingsOpen(true));

    bottom.append(strip, settingsBtn);

    // Settings drawer overlay
    const settingsOverlay = createEl('div', 'snap-menu-settings');
    settingsOverlay.setAttribute('data-testid', 'menu-settings');
    settingsOverlay.setAttribute('aria-hidden', 'true');
    const settingsPanel = createEl('div', 'snap-menu-settings__panel');
    const settingsHeader = createEl('div', 'snap-panel-header');
    settingsHeader.appendChild(createEl('h2', 'snap-panel-title', 'Settings'));
    const closeBtn = createEl('button', 'snap-icon-btn');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-testid', 'btn-close-settings');
    closeBtn.setAttribute('aria-label', 'Close Settings');
    closeBtn.appendChild(createCloseIcon());
    settingsHeader.appendChild(closeBtn);

    const settingsSlot = createEl('div');
    const doneBtn = createEl('button', 'snap-btn snap-btn--primary snap-btn--block', 'Done');
    doneBtn.type = 'button';

    settingsPanel.append(settingsHeader, settingsSlot, doneBtn);
    settingsOverlay.appendChild(settingsPanel);

    this.listen(closeBtn, 'click', () => this.setMenuSettingsOpen(false));
    this.listen(doneBtn, 'click', () => this.setMenuSettingsOpen(false));
    this.listen(settingsOverlay, 'click', (ev) => {
      if (ev.target === settingsOverlay) this.setMenuSettingsOpen(false);
    });

    screen.append(top, center, bottom, settingsOverlay);

    return {
      screen,
      killhouseBestLabelEl,
      killhouseBestEl,
      gauntletBestLabelEl,
      gauntletBestEl,
      diffSlider,
      diffBadgeEl,
      diffDescEl,
      diffStops,
      settingsOverlay,
      settingsSlot,
    };
  }

  private buildHudScreen() {
    const screen = createEl('div', 'snap-screen snap-hud');
    screen.setAttribute('data-testid', 'hud');

    // Damage vignette
    const damageVignetteEl = createEl('div', 'snap-damage-vignette');

    // Directional damage arc (top-centered, rotated via damageAngleRad)
    const damageArcEl = createEl('div', 'snap-damage-arc');
    damageArcEl.setAttribute('data-testid', 'hud-damage-arc');
    const arcSvg = createSvgEl('svg', { viewBox: '0 0 240 240', fill: 'none', 'aria-hidden': 'true' });
    arcSvg.appendChild(
      createSvgEl('path', {
        d: 'M 76 34 A 96 96 0 0 1 164 34',
        stroke: '#e02438',
        'stroke-width': '3.5',
        'stroke-linecap': 'round',
        opacity: '0.92',
      }),
    );
    arcSvg.appendChild(
      createSvgEl('path', {
        d: 'M 94 26 A 100 100 0 0 1 146 26',
        stroke: '#f2efe8',
        'stroke-width': '1',
        'stroke-linecap': 'round',
        opacity: '0.55',
      }),
    );
    damageArcEl.appendChild(arcSvg);

    // Sniper Scope Overlay
    const scopeEl = createEl('div', 'snap-scope');
    scopeEl.setAttribute('data-testid', 'sniper-scope');
    const reticle = createSvgEl('svg', {
      viewBox: '0 0 400 400',
      fill: 'none',
      'aria-hidden': 'true',
    });
    reticle.classList.add('snap-scope__reticle');
    // Outer bezel
    reticle.appendChild(
      createSvgEl('circle', {
        cx: '200',
        cy: '200',
        r: '196',
        stroke: 'rgba(242, 239, 232, 0.22)',
        'stroke-width': '1',
      }),
    );
    reticle.appendChild(
      createSvgEl('circle', {
        cx: '200',
        cy: '200',
        r: '198',
        stroke: 'rgba(5, 6, 8, 0.92)',
        'stroke-width': '3',
      }),
    );
    // Razor-thin hairline crosshair lines with subtle center gap
    const lines: Array<[number, number, number, number, string, string]> = [
      [14, 200, 178, 200, 'rgba(18, 20, 24, 0.85)', '0.9'],
      [222, 200, 386, 200, 'rgba(18, 20, 24, 0.85)', '0.9'],
      [200, 14, 200, 178, 'rgba(18, 20, 24, 0.85)', '0.9'],
      [200, 222, 200, 386, 'rgba(18, 20, 24, 0.85)', '0.9'],
      // Subtle ivory counter-edge for readability against dark shadows
      [178, 200, 193, 200, 'rgba(18, 20, 24, 0.65)', '0.65'],
      [207, 200, 222, 200, 'rgba(18, 20, 24, 0.65)', '0.65'],
      [200, 178, 200, 193, 'rgba(18, 20, 24, 0.65)', '0.65'],
      [200, 207, 200, 222, 'rgba(18, 20, 24, 0.65)', '0.65'],
    ];
    for (const [x1, y1, x2, y2, stroke, width] of lines) {
      reticle.appendChild(
        createSvgEl('line', {
          x1: String(x1),
          y1: String(y1),
          x2: String(x2),
          y2: String(y2),
          stroke,
          'stroke-width': width,
        }),
      );
    }
    // Outer thicker stadia bars
    const outerBars: Array<[number, number, number, number]> = [
      [14, 200, 86, 200],
      [314, 200, 386, 200],
      [200, 314, 200, 386],
    ];
    for (const [x1, y1, x2, y2] of outerBars) {
      reticle.appendChild(
        createSvgEl('line', {
          x1: String(x1),
          y1: String(y1),
          x2: String(x2),
          y2: String(y2),
          stroke: 'rgba(10, 12, 16, 0.92)',
          'stroke-width': '2.4',
        }),
      );
    }
    // Subtle mil ticks
    const tickOffsets = [110, 134, 158, 242, 266, 290];
    for (const t of tickOffsets) {
      reticle.appendChild(
        createSvgEl('line', {
          x1: String(t),
          y1: '196.5',
          x2: String(t),
          y2: '203.5',
          stroke: 'rgba(18, 20, 24, 0.85)',
          'stroke-width': '0.9',
        }),
      );
      if (t > 200) {
        reticle.appendChild(
          createSvgEl('line', {
            x1: '196.5',
            y1: String(t),
            x2: '203.5',
            y2: String(t),
            stroke: 'rgba(18, 20, 24, 0.85)',
            'stroke-width': '0.9',
          }),
        );
      }
    }
    // Center precision dot
    reticle.appendChild(
      createSvgEl('circle', {
        cx: '200',
        cy: '200',
        r: '1.9',
        fill: '#e02438',
      }),
    );
    scopeEl.appendChild(reticle);

    // Dynamic 4-line Crosshair
    const crosshairEl = createEl('div', 'snap-crosshair');
    crosshairEl.setAttribute('data-testid', 'crosshair');
    const chTop = createEl('span', 'snap-crosshair__tick snap-crosshair__tick--top');
    const chBottom = createEl('span', 'snap-crosshair__tick snap-crosshair__tick--bottom');
    const chLeft = createEl('span', 'snap-crosshair__tick snap-crosshair__tick--left');
    const chRight = createEl('span', 'snap-crosshair__tick snap-crosshair__tick--right');
    const chDot = createEl('span', 'snap-crosshair__dot');
    crosshairEl.append(chTop, chBottom, chLeft, chRight, chDot);

    // Hitmarker SVG
    const hitmarkerEl = createEl('div', 'snap-hitmarker');
    hitmarkerEl.setAttribute('data-testid', 'hud-hitmarker');
    const hmSvg = createSvgEl('svg', { viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': 'true' });
    const hmPrimary = createSvgEl('g');
    hmPrimary.classList.add('snap-hitmarker__primary');
    for (const [x1, y1, x2, y2] of [
      [10, 10, 14.5, 14.5],
      [26, 10, 21.5, 14.5],
      [10, 26, 14.5, 21.5],
      [26, 26, 21.5, 21.5],
    ]) {
      hmPrimary.appendChild(
        createSvgEl('line', {
          x1: String(x1),
          y1: String(y1),
          x2: String(x2),
          y2: String(y2),
        }),
      );
    }
    const hmSecondary = createSvgEl('g');
    hmSecondary.classList.add('snap-hitmarker__secondary');
    for (const [x1, y1, x2, y2] of [
      [5.5, 5.5, 8.8, 8.8],
      [30.5, 5.5, 27.2, 8.8],
      [5.5, 30.5, 8.8, 27.2],
      [30.5, 30.5, 27.2, 27.2],
    ]) {
      hmSecondary.appendChild(
        createSvgEl('line', {
          x1: String(x1),
          y1: String(y1),
          x2: String(x2),
          y2: String(y2),
        }),
      );
    }
    hmSvg.append(hmPrimary, hmSecondary);
    hitmarkerEl.appendChild(hmSvg);

    // Top-Center Timer & Mode Pill
    const top = createEl('div', 'snap-hud__top');
    const hudTimerEl = createEl('div', 'snap-hud-timer', '00:00.00');
    hudTimerEl.setAttribute('data-testid', 'hud-timer');
    const hudPillEl = createEl('div', 'snap-hud-pill');
    hudPillEl.setAttribute('data-testid', 'hud-mode-pill');
    hudPillEl.appendChild(createEl('span', 'snap-hud-pill__dot'));
    const hudPillTextEl = createEl('span', undefined, 'TARGETS 0 / 0');
    hudPillEl.appendChild(hudPillTextEl);
    const hudMetaEl = createEl('div', 'snap-hud-meta is-standard', 'STANDARD');
    hudMetaEl.setAttribute('data-testid', 'hud-meta');
    top.append(hudTimerEl, hudPillEl, hudMetaEl);

    // Inter-wave Replay Highlight Prompt
    const wavePromptEl = createEl('div', 'snap-wave-prompt');
    wavePromptEl.setAttribute('data-testid', 'hud-wave-prompt');
    wavePromptEl.appendChild(createEl('span', 'snap-keycap', 'H'));
    wavePromptEl.appendChild(document.createTextNode('REPLAY HIGHLIGHT'));

    // Bottom-Left Health
    const hpBoxEl = createEl('div', 'snap-hud__bl');
    hpBoxEl.setAttribute('data-testid', 'hud-hp');
    const hpRow = createEl('div', 'snap-hp__row');
    hpRow.appendChild(createEl('span', 'snap-hp__label', 'HP'));
    const hpValueEl = createEl('span', 'snap-hp__value', '100');
    hpRow.appendChild(hpValueEl);
    const hpTrack = createEl('div', 'snap-hp__track');
    const hpFillEl = createEl('div', 'snap-hp__fill');
    hpTrack.appendChild(hpFillEl);
    hpBoxEl.append(hpRow, hpTrack);

    // Bottom-Right Ammo
    const ammoBoxEl = createEl('div', 'snap-hud__br');
    const ammoWeaponEl = createEl('span', 'snap-ammo__weapon', 'CARBINE');
    const ammoValueEl = createEl('span', 'snap-ammo__value', '15 / 15');
    ammoValueEl.setAttribute('data-testid', 'hud-ammo');
    const ammoHintEl = createEl('span', 'snap-ammo__hint', '');
    ammoBoxEl.append(ammoWeaponEl, ammoValueEl, ammoHintEl);

    // Bottom-Center Pointer Lock Hint
    const pointerHintEl = createEl('div', 'snap-pointer-hint', 'CLICK TO LOCK AIM');
    pointerHintEl.setAttribute('data-testid', 'hud-pointer-hint');

    screen.append(
      damageVignetteEl,
      damageArcEl,
      scopeEl,
      crosshairEl,
      hitmarkerEl,
      top,
      wavePromptEl,
      hpBoxEl,
      ammoBoxEl,
      pointerHintEl,
    );

    return {
      screen,
      damageVignetteEl,
      damageArcEl,
      scopeEl,
      crosshairEl,
      chTop,
      chBottom,
      chLeft,
      chRight,
      hitmarkerEl,
      hudTimerEl,
      hudPillEl,
      hudPillTextEl,
      hudMetaEl,
      wavePromptEl,
      hpBoxEl,
      hpValueEl,
      hpFillEl,
      ammoBoxEl,
      ammoWeaponEl,
      ammoValueEl,
      ammoHintEl,
      pointerHintEl,
    };
  }

  private buildPauseScreen() {
    const screen = createEl('div', 'snap-screen snap-screen--interactive snap-pause');
    screen.setAttribute('data-testid', 'pause-menu');

    const card = createEl('div', 'snap-pause__card');
    const head = createEl('div', 'snap-pause__head');
    head.appendChild(createEl('h2', 'snap-pause__title', 'PAUSED'));
    head.appendChild(createEl('span', 'snap-pause__hint', 'ESC TO RESUME'));

    const actions = createEl('div', 'snap-pause__actions');
    const resumeBtn = createEl('button', 'snap-btn snap-btn--primary snap-btn--block', 'Resume');
    resumeBtn.type = 'button';
    resumeBtn.setAttribute('data-testid', 'btn-resume');
    this.listen(resumeBtn, 'click', () => this.callbacks.onResume());

    const secondaryRow = createEl('div', 'snap-pause__row');
    const restartBtn = createEl('button', 'snap-btn', 'New Seed');
    restartBtn.type = 'button';
    restartBtn.setAttribute('data-testid', 'btn-restart');
    this.listen(restartBtn, 'click', () => this.callbacks.onRestart());

    const retrySeedBtn = createEl('button', 'snap-btn', 'Retry Same Seed');
    retrySeedBtn.type = 'button';
    retrySeedBtn.setAttribute('data-testid', 'btn-retry-seed');
    this.listen(retrySeedBtn, 'click', () => this.callbacks.onRestartSameSeed());
    secondaryRow.append(restartBtn, retrySeedBtn);

    const menuBtn = createEl('button', 'snap-btn snap-btn--ghost snap-btn--block', 'Main Menu');
    menuBtn.type = 'button';
    menuBtn.setAttribute('data-testid', 'btn-menu');
    this.listen(menuBtn, 'click', () => this.callbacks.onReturnToMenu());

    actions.append(resumeBtn, secondaryRow, menuBtn);

    const divider = createEl('div', 'snap-pause__divider');
    const settingsSlot = createEl('div');

    card.append(head, actions, divider, settingsSlot);
    screen.appendChild(card);

    return { screen, settingsSlot };
  }

  private buildReplayScreen() {
    const screen = createEl('div', 'snap-screen snap-screen--interactive snap-replay');
    screen.setAttribute('data-testid', 'replay-overlay');

    const frame = createEl('div', 'snap-replay__frame');

    const top = createEl('div', 'snap-replay__top');
    const badge = createEl('div', 'snap-replay__badge');
    badge.appendChild(createEl('span', 'snap-replay__dot'));
    badge.appendChild(document.createTextNode('REPLAY · 0.25×'));
    top.appendChild(badge);

    const bottom = createEl('div', 'snap-replay__bottom');
    const progressTrack = createEl('div', 'snap-replay__progress-track');
    const progressFillEl = createEl('div', 'snap-replay__progress-fill');
    progressFillEl.setAttribute('data-testid', 'replay-progress');
    progressTrack.appendChild(progressFillEl);

    const skipBtn = createEl('button', 'snap-replay__skip', '[SPACE / CLICK] SKIP');
    skipBtn.type = 'button';
    skipBtn.setAttribute('data-testid', 'btn-skip-replay');
    this.listen(skipBtn, 'click', (ev) => {
      ev.stopPropagation();
      this.callbacks.onSkipReplay();
    });

    this.listen(screen, 'click', () => {
      if (this.currentScreen === 'replay') {
        this.callbacks.onSkipReplay();
      }
    });

    bottom.append(progressTrack, skipBtn);
    screen.append(frame, top, bottom);

    return { screen, progressFillEl };
  }

  private buildSummaryScreen() {
    const screen = createEl('div', 'snap-screen snap-screen--interactive snap-summary');
    screen.setAttribute('data-testid', 'summary-screen');

    const cardEl = createEl('div', 'snap-summary__card');

    const eyebrowRow = createEl('div', 'snap-summary__eyebrow-row');
    const modeEl = createEl('span', 'snap-summary__mode', 'KILLHOUSE');
    const newBestEl = createEl('span', 'snap-summary__badge', 'NEW BEST');
    newBestEl.setAttribute('data-testid', 'summary-new-best');
    eyebrowRow.append(modeEl, newBestEl);

    const hero = createEl('div', 'snap-summary__hero');
    const primaryLabelEl = createEl('span', 'snap-summary__primary-label', 'CLEAR TIME');
    const primaryValueEl = createEl('span', 'snap-summary__primary-value', '00:00.00');
    const outcomeEl = createEl('span', 'snap-summary__outcome', 'COURSE CLEARED');
    hero.append(primaryLabelEl, primaryValueEl, outcomeEl);

    const grid = createEl('div', 'snap-summary__grid');
    const statKills = createEl('div', 'snap-stat');
    statKills.appendChild(createEl('span', 'snap-stat__label', 'KILLS'));
    const killsEl = createEl('span', 'snap-stat__value', '0');
    statKills.appendChild(killsEl);

    const statHs = createEl('div', 'snap-stat');
    statHs.appendChild(createEl('span', 'snap-stat__label', 'HEADSHOT'));
    const headshotEl = createEl('span', 'snap-stat__value', '0%');
    statHs.appendChild(headshotEl);

    const statAcc = createEl('div', 'snap-stat');
    statAcc.appendChild(createEl('span', 'snap-stat__label', 'ACCURACY'));
    const accuracyEl = createEl('span', 'snap-stat__value', '0%');
    statAcc.appendChild(accuracyEl);

    grid.append(statKills, statHs, statAcc);

    const subline = createEl('div', 'snap-summary__subline');
    const subLeftEl = createEl('span', undefined, 'TACTICAL CQB');
    const subRightEl = createEl('span', undefined, 'HITS  0 / 0');
    subline.append(subLeftEl, subRightEl);

    const actions = createEl('div', 'snap-summary__actions');
    const watchReplayBtn = createEl(
      'button',
      'snap-btn snap-btn--ochre snap-btn--block',
      'Watch Slow-Mo Replay',
    );
    watchReplayBtn.type = 'button';
    watchReplayBtn.setAttribute('data-testid', 'btn-watch-replay');
    this.listen(watchReplayBtn, 'click', () => this.callbacks.onWatchReplay());

    const bottomRow = createEl('div', 'snap-summary__row');
    const playAgainBtn = createEl('button', 'snap-btn snap-btn--primary', 'New Seed');
    playAgainBtn.type = 'button';
    playAgainBtn.setAttribute('data-testid', 'btn-play-again');
    this.listen(playAgainBtn, 'click', () => this.callbacks.onRestart());

    const retrySeedBtn = createEl('button', 'snap-btn', 'Retry Same Seed');
    retrySeedBtn.type = 'button';
    retrySeedBtn.setAttribute('data-testid', 'btn-summary-retry-seed');
    this.listen(retrySeedBtn, 'click', () => this.callbacks.onRestartSameSeed());
    bottomRow.append(playAgainBtn, retrySeedBtn);

    const menuBtn = createEl('button', 'snap-btn snap-btn--ghost snap-btn--block', 'Main Menu');
    menuBtn.type = 'button';
    menuBtn.setAttribute('data-testid', 'btn-summary-menu');
    this.listen(menuBtn, 'click', () => this.callbacks.onReturnToMenu());

    actions.append(watchReplayBtn, bottomRow, menuBtn);

    cardEl.append(eyebrowRow, hero, grid, subline, actions);
    screen.appendChild(cardEl);

    return {
      screen,
      cardEl,
      modeEl,
      newBestEl,
      primaryLabelEl,
      primaryValueEl,
      outcomeEl,
      killsEl,
      headshotEl,
      accuracyEl,
      subLeftEl,
      subRightEl,
      watchReplayBtn,
    };
  }
}
