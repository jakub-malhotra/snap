import {
  DEFAULT_SETTINGS,
  DIFFICULTY_TIERS,
  FOV_MAX,
  FOV_MIN,
  SENSITIVITY_MAX,
  SENSITIVITY_MIN,
  SETTINGS_STORAGE_KEY,
  type DifficultyTier,
  type Settings,
  type WeaponId,
} from './types';

export const CARBINE_ADS_SENS_SCALE = 0.72;
export const SNIPER_ADS_SENS_SCALE = 0.45;

const MAX_MOUSE_DELTA = 250;

const PREVENT_DEFAULT_CODES = new Set([
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Tab',
]);

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function computeAdsSensitivityScale(adsProgress: number, weaponId: WeaponId): number {
  const t = clamp(adsProgress, 0, 1);
  const smooth = t * t * (3 - 2 * t);
  const target = weaponId === 'sniper' ? SNIPER_ADS_SENS_SCALE : CARBINE_ADS_SENS_SCALE;
  return 1 + (target - 1) * smooth;
}

function sanitizeSettings(raw: Partial<Settings> | null | undefined): Settings {
  const base = DEFAULT_SETTINGS;
  return {
    sensitivity:
      typeof raw?.sensitivity === 'number' && Number.isFinite(raw.sensitivity)
        ? clamp(raw.sensitivity, SENSITIVITY_MIN, SENSITIVITY_MAX)
        : base.sensitivity,
    fov:
      typeof raw?.fov === 'number' && Number.isFinite(raw.fov)
        ? clamp(raw.fov, FOV_MIN, FOV_MAX)
        : base.fov,
    volume:
      typeof raw?.volume === 'number' && Number.isFinite(raw.volume)
        ? clamp(raw.volume, 0, 1)
        : base.volume,
    leanMode: raw?.leanMode === 'toggle' || raw?.leanMode === 'hold' ? raw.leanMode : base.leanMode,
    invertY: typeof raw?.invertY === 'boolean' ? raw.invertY : base.invertY,
    difficulty:
      typeof raw?.difficulty === 'string' &&
      DIFFICULTY_TIERS.includes(raw.difficulty as DifficultyTier)
        ? (raw.difficulty as DifficultyTier)
        : base.difficulty,
  };
}

function loadSettings(): Settings {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_SETTINGS };
    }
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return sanitizeSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings: Settings): void {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function normalizeMouseCode(button: number): string {
  return `Mouse${button}`;
}

export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private readonly keysDown = new Set<string>();
  private readonly keysPressed = new Set<string>();
  private readonly mouseDown = new Set<number>();
  private readonly mousePressed = new Set<number>();
  private readonly lockListeners = new Set<(locked: boolean) => void>();

  private mouseDeltaX = 0;
  private mouseDeltaY = 0;
  private pointerLocked = false;
  private disposed = false;
  private settings: Settings;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.settings = loadSettings();
    this.pointerLocked = this.readDocumentPointerLock();

    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('blur', this.handleBlur);
    this.canvas.addEventListener('contextmenu', this.handleContextMenu);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);
  }

  private readDocumentPointerLock(): boolean {
    return typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (this.disposed) return;

    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return;
    }

    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault();
    }

    if (!e.repeat && !this.keysDown.has(e.code)) {
      this.keysPressed.add(e.code);
    }
    this.keysDown.add(e.code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.disposed) return;
    if (e.target !== this.canvas && !this.pointerLocked) {
      return;
    }
    if (!this.mouseDown.has(e.button)) {
      this.mousePressed.add(e.button);
      this.keysPressed.add(normalizeMouseCode(e.button));
    }
    this.mouseDown.add(e.button);
    this.keysDown.add(normalizeMouseCode(e.button));
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    this.mouseDown.delete(e.button);
    this.keysDown.delete(normalizeMouseCode(e.button));
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (this.disposed || !this.pointerLocked) return;
    const dx = clamp(e.movementX || 0, -MAX_MOUSE_DELTA, MAX_MOUSE_DELTA);
    const dy = clamp(e.movementY || 0, -MAX_MOUSE_DELTA, MAX_MOUSE_DELTA);
    this.mouseDeltaX += dx;
    this.mouseDeltaY += dy;
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly handleBlur = (): void => {
    this.keysDown.clear();
    this.keysPressed.clear();
    this.mouseDown.clear();
    this.mousePressed.clear();
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
  };

  private readonly handlePointerLockChange = (): void => {
    const locked = this.readDocumentPointerLock();
    if (locked !== this.pointerLocked) {
      this.pointerLocked = locked;
      this.mouseDeltaX = 0;
      this.mouseDeltaY = 0;
      if (!locked) {
        this.mouseDown.clear();
        this.keysDown.delete('Mouse0');
        this.keysDown.delete('Mouse2');
      }
      for (const cb of this.lockListeners) {
        cb(locked);
      }
    }
  };

  private readonly handlePointerLockError = (): void => {
    // Gracefully ignore pointer lock errors (e.g. headless Chromium / rapid ESC re-lock)
  };

  isDown(code: string): boolean {
    if (code === 'lmb') return this.mouseDown.has(0);
    if (code === 'rmb') return this.mouseDown.has(2);
    return this.keysDown.has(code);
  }

  wasPressed(code: string): boolean {
    if (code === 'lmb') return this.mousePressed.has(0);
    if (code === 'rmb') return this.mousePressed.has(2);
    return this.keysPressed.has(code);
  }

  isMouseDown(button: number): boolean {
    return this.mouseDown.has(button);
  }

  wasMousePressed(button: number): boolean {
    return this.mousePressed.has(button);
  }

  consumeMouseDelta(out?: { dx: number; dy: number }): { dx: number; dy: number } {
    const dx = clamp(this.mouseDeltaX, -MAX_MOUSE_DELTA, MAX_MOUSE_DELTA);
    const dy = clamp(this.mouseDeltaY, -MAX_MOUSE_DELTA, MAX_MOUSE_DELTA);
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    if (out) {
      out.dx = dx;
      out.dy = dy;
      return out;
    }
    return { dx, dy };
  }

  clearPressed(): void {
    this.keysPressed.clear();
    this.mousePressed.clear();
  }

  endFrame(): void {
    this.clearPressed();
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  getSettingsReadonly(): Readonly<Settings> {
    return this.settings;
  }

  updateSettings(partial: Partial<Settings>): Settings {
    this.settings = sanitizeSettings({ ...this.settings, ...partial });
    saveSettings(this.settings);
    return this.getSettings();
  }

  requestPointerLock(): void {
    if (this.disposed) return;
    if (this.isPointerLocked()) return;
    try {
      const fn = this.canvas.requestPointerLock as (() => Promise<void> | void) | undefined;
      if (typeof fn !== 'function') return;
      const result = fn.call(this.canvas);
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch(() => {
          // Swallow SecurityError / NotSupportedError in headless or restricted contexts
        });
      }
    } catch {
      // Gracefully ignore synchronous SecurityError / NotSupportedError
    }
  }

  exitPointerLock(): void {
    try {
      if (typeof document !== 'undefined' && document.pointerLockElement) {
        document.exitPointerLock?.();
      }
    } catch {
      // Ignore exit errors
    }
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  onPointerLockChange(cb: (locked: boolean) => void): () => void {
    this.lockListeners.add(cb);
    return () => {
      this.lockListeners.delete(cb);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('blur', this.handleBlur);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);
    this.lockListeners.clear();
    this.keysDown.clear();
    this.keysPressed.clear();
    this.mouseDown.clear();
    this.mousePressed.clear();
  }
}
