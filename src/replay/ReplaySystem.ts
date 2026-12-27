import type { EnemySnapshot, ReplayEvent, ReplayFrame, Vec3Like } from '../engine/types';

export const SLOW_MO_SCALE = 0.25;

const DEFAULT_BUFFER_CAPACITY = 480; // 8.0s at 60Hz
const SCORE_WINDOW_SEC = 2.5;
const DEFAULT_HIGHLIGHT_DURATION_SEC = 3.2;
const DEFAULT_POST_KILL_PAD_SEC = 0.85; // yields ~2.35s pre-kill padding at 3.2s duration
const MIN_FRAMES_FOR_HIGHLIGHT = 12;

export function lerpAngle(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) {
    diff -= Math.PI * 2;
  } else if (diff < -Math.PI) {
    diff += Math.PI * 2;
  }
  return a + diff * t;
}

export interface ReplayPlaybackStep {
  frame: ReplayFrame;
  progress: number;
  done: boolean;
}

export class ReplaySystem {
  private readonly capacity: number;
  private readonly buffer: ReplayFrame[];
  private head = 0;
  private count = 0;

  private events: ReplayEvent[] = [];
  private kills: number[] = [];

  private playbackActive = false;
  private playbackStart = 0;
  private playbackEnd = 0;
  private playbackTime = 0;
  private nextEventIndex = 0;

  constructor(capacity: number = DEFAULT_BUFFER_CAPACITY) {
    this.capacity = Math.max(2, Math.floor(capacity));
    this.buffer = new Array<ReplayFrame>(this.capacity);
    for (let i = 0; i < this.capacity; i++) {
      this.buffer[i] = createEmptyFrame();
    }
  }

  public reset(): void {
    this.head = 0;
    this.count = 0;
    this.events.length = 0;
    this.kills.length = 0;
    this.playbackActive = false;
    this.playbackStart = 0;
    this.playbackEnd = 0;
    this.playbackTime = 0;
    this.nextEventIndex = 0;
  }

  public markKill(timeSec: number): void {
    this.kills.push(timeSec);
    this.trimHistoryToBuffer();
  }

  public recordFrame(frame: ReplayFrame): void {
    const slot = this.buffer[this.head];
    slot.time = frame.time;
    slot.px = frame.px;
    slot.py = frame.py;
    slot.pz = frame.pz;
    slot.yaw = frame.yaw;
    slot.pitch = frame.pitch;
    slot.roll = frame.roll;
    slot.leanOffset = frame.leanOffset;
    slot.fov = frame.fov;
    slot.weaponId = frame.weaponId;
    slot.adsProgress = frame.adsProgress;
    slot.recoilZ = frame.recoilZ;
    slot.recoilPitch = frame.recoilPitch;
    slot.boltProgress = frame.boltProgress;
    slot.muzzleFlash = frame.muzzleFlash;

    const srcEnemies = frame.enemies;
    const dstEnemies = slot.enemies;
    const n = srcEnemies.length;
    for (let i = 0; i < n; i++) {
      const src = srcEnemies[i];
      if (i < dstEnemies.length) {
        copyEnemyInto(dstEnemies[i], src);
      } else {
        dstEnemies.push({
          id: src.id,
          x: src.x,
          y: src.y,
          z: src.z,
          yaw: src.yaw,
          alive: src.alive,
          telegraphAlpha: src.telegraphAlpha,
          legPhase: src.legPhase,
          archetype: src.archetype,
        });
      }
    }
    if (dstEnemies.length > n) {
      dstEnemies.length = n;
    }

    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }

    this.trimHistoryToBuffer();
  }

  public recordEvent(event: ReplayEvent): void {
    this.events.push(cloneEvent(event));
    this.trimHistoryToBuffer();
  }

  public hasHighlight(): boolean {
    if (this.count === 0) {
      return false;
    }
    return this.kills.length > 0 || this.count >= MIN_FRAMES_FOR_HIGHLIGHT;
  }

  public prepareHighlight(durationSec: number = DEFAULT_HIGHLIGHT_DURATION_SEC): boolean {
    if (this.count === 0) {
      this.playbackActive = false;
      return false;
    }

    const oldestTime = this.getFrameAt(0).time;
    const latestTime = this.getFrameAt(this.count - 1).time;
    const windowDur = Math.max(0.1, durationSec);
    const totalSpan = Math.max(0, latestTime - oldestTime);

    let start: number;
    let end: number;

    const validKills = this.kills.filter((k) => k >= oldestTime && k <= latestTime);

    if (validKills.length > 0) {
      const scale = windowDur / DEFAULT_HIGHLIGHT_DURATION_SEC;
      const postPad = DEFAULT_POST_KILL_PAD_SEC * scale;
      const prePad = windowDur - postPad;

      // Sliding 2.5s window maximizing kill count (ties broken by most recent)
      const scoreWin = Math.min(SCORE_WINDOW_SEC, windowDur);
      let bestCount = 0;
      let bestEndKill = validKills[validKills.length - 1];
      let bestFirstKill = bestEndKill;

      for (let i = 0; i < validKills.length; i++) {
        const endK = validKills[i];
        const minK = endK - scoreWin;
        let j = i;
        while (j > 0 && validKills[j - 1] >= minK) {
          j--;
        }
        const killCount = i - j + 1;
        // >= breaks ties in favor of the most recent kill window
        if (killCount >= bestCount) {
          bestCount = killCount;
          bestEndKill = endK;
          bestFirstKill = validKills[j];
        }
      }

      if (bestCount > 1) {
        const clusterSpan = bestEndKill - bestFirstKill;
        const leftover = Math.max(0, windowDur - clusterSpan);
        const afterBias = Math.min(postPad, leftover * 0.35);
        end = bestEndKill + afterBias;
        start = end - windowDur;
      } else {
        const lastKill = validKills[validKills.length - 1];
        start = lastKill - prePad;
        end = lastKill + postPad;
      }

      if (totalSpan <= windowDur) {
        start = oldestTime;
        end = latestTime;
      } else if (end > latestTime) {
        end = latestTime;
        start = latestTime - windowDur;
      } else if (start < oldestTime) {
        start = oldestTime;
        end = oldestTime + windowDur;
      }
    } else {
      end = latestTime;
      start = Math.max(oldestTime, latestTime - windowDur);
    }

    this.playbackStart = start;
    this.playbackEnd = end;
    this.playbackTime = start;
    this.playbackActive = true;

    // Position event cursor at the first event inside or after playbackStart
    this.nextEventIndex = 0;
    while (
      this.nextEventIndex < this.events.length &&
      this.events[this.nextEventIndex].time < this.playbackStart
    ) {
      this.nextEventIndex++;
    }

    return true;
  }

  public updatePlayback(
    dt: number,
    onEvent?: (ev: ReplayEvent) => void,
  ): ReplayPlaybackStep | null {
    if (!this.playbackActive || this.count === 0) {
      return null;
    }

    const safeDt = dt > 0 ? dt : 0;
    this.playbackTime += safeDt * SLOW_MO_SCALE;

    const span = this.playbackEnd - this.playbackStart;
    const done = this.playbackTime >= this.playbackEnd;
    if (done) {
      this.playbackTime = this.playbackEnd;
    }

    const progress =
      span > 1e-6 ? Math.max(0, Math.min(1, (this.playbackTime - this.playbackStart) / span)) : 1;

    while (
      this.nextEventIndex < this.events.length &&
      this.events[this.nextEventIndex].time <= this.playbackTime
    ) {
      const ev = this.events[this.nextEventIndex];
      this.nextEventIndex++;
      if (onEvent) {
        onEvent(ev);
      }
    }

    const frame = this.sampleFrame(this.playbackTime);

    if (done) {
      this.playbackActive = false;
    }

    return { frame, progress, done };
  }

  public stopPlayback(): void {
    this.playbackActive = false;
  }

  public isPlaying(): boolean {
    return this.playbackActive;
  }

  public getFrameCount(): number {
    return this.count;
  }

  public getEventCount(): number {
    return this.events.length;
  }

  public getKillCount(): number {
    return this.kills.length;
  }

  public getWindowBounds(): { start: number; end: number } | null {
    if (!this.playbackActive && this.playbackEnd <= this.playbackStart && this.count === 0) {
      return null;
    }
    return { start: this.playbackStart, end: this.playbackEnd };
  }

  private getFrameAt(logicalIndex: number): ReplayFrame {
    const startIdx = this.count < this.capacity ? 0 : this.head;
    return this.buffer[(startIdx + logicalIndex) % this.capacity];
  }

  private trimHistoryToBuffer(): void {
    if (this.count === 0) {
      return;
    }
    const oldestTime = this.getFrameAt(0).time;

    let dropEvents = 0;
    while (dropEvents < this.events.length && this.events[dropEvents].time < oldestTime) {
      dropEvents++;
    }
    if (dropEvents > 0) {
      this.events.splice(0, dropEvents);
    }

    let dropKills = 0;
    while (dropKills < this.kills.length && this.kills[dropKills] < oldestTime) {
      dropKills++;
    }
    if (dropKills > 0) {
      this.kills.splice(0, dropKills);
    }
  }

  private sampleFrame(timeSec: number): ReplayFrame {
    const n = this.count;
    const first = this.getFrameAt(0);
    if (n === 1 || timeSec <= first.time) {
      return cloneFrame(first, timeSec);
    }

    const last = this.getFrameAt(n - 1);
    if (timeSec >= last.time) {
      return cloneFrame(last, timeSec);
    }

    // Binary search for bracketing frames a.time <= timeSec <= b.time
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.getFrameAt(mid).time <= timeSec) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const a = this.getFrameAt(lo);
    const b = this.getFrameAt(hi);
    const dt = b.time - a.time;
    const t = dt > 1e-6 ? Math.max(0, Math.min(1, (timeSec - a.time) / dt)) : 0;

    return {
      time: timeSec,
      px: lerp(a.px, b.px, t),
      py: lerp(a.py, b.py, t),
      pz: lerp(a.pz, b.pz, t),
      yaw: lerpAngle(a.yaw, b.yaw, t),
      pitch: lerpAngle(a.pitch, b.pitch, t),
      roll: lerpAngle(a.roll, b.roll, t),
      leanOffset: lerp(a.leanOffset, b.leanOffset, t),
      fov: lerp(a.fov, b.fov, t),
      weaponId: t < 1 ? a.weaponId : b.weaponId,
      adsProgress: lerp(a.adsProgress, b.adsProgress, t),
      recoilZ: lerp(a.recoilZ, b.recoilZ, t),
      recoilPitch: lerp(a.recoilPitch, b.recoilPitch, t),
      boltProgress: lerp(a.boltProgress, b.boltProgress, t),
      muzzleFlash: lerp(a.muzzleFlash, b.muzzleFlash, t),
      enemies: interpolateEnemies(a.enemies, b.enemies, t),
    };
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function createEmptyFrame(): ReplayFrame {
  return {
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
    recoilZ: 0,
    recoilPitch: 0,
    boltProgress: 0,
    muzzleFlash: 0,
    enemies: [],
  };
}

function copyEnemyInto(dst: EnemySnapshot, src: EnemySnapshot): void {
  dst.id = src.id;
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
  dst.yaw = src.yaw;
  dst.alive = src.alive;
  dst.telegraphAlpha = src.telegraphAlpha;
  dst.legPhase = src.legPhase;
  dst.archetype = src.archetype;
}

function cloneEnemy(src: EnemySnapshot): EnemySnapshot {
  return {
    id: src.id,
    x: src.x,
    y: src.y,
    z: src.z,
    yaw: src.yaw,
    alive: src.alive,
    telegraphAlpha: src.telegraphAlpha,
    legPhase: src.legPhase,
    archetype: src.archetype,
  };
}

function cloneFrame(src: ReplayFrame, overrideTime?: number): ReplayFrame {
  return {
    time: overrideTime ?? src.time,
    px: src.px,
    py: src.py,
    pz: src.pz,
    yaw: src.yaw,
    pitch: src.pitch,
    roll: src.roll,
    leanOffset: src.leanOffset,
    fov: src.fov,
    weaponId: src.weaponId,
    adsProgress: src.adsProgress,
    recoilZ: src.recoilZ,
    recoilPitch: src.recoilPitch,
    boltProgress: src.boltProgress,
    muzzleFlash: src.muzzleFlash,
    enemies: src.enemies.map(cloneEnemy),
  };
}

function cloneVec3(v: Vec3Like): Vec3Like {
  return { x: v.x, y: v.y, z: v.z };
}

function cloneEvent(event: ReplayEvent): ReplayEvent {
  switch (event.type) {
    case 'shot':
      return {
        type: 'shot',
        time: event.time,
        start: cloneVec3(event.start),
        end: cloneVec3(event.end),
        isEnemy: event.isEnemy,
      };
    case 'shatter':
      return {
        type: 'shatter',
        time: event.time,
        position: cloneVec3(event.position),
        impulse: cloneVec3(event.impulse),
        isHeadshot: event.isHeadshot,
        count: event.count,
      };
    case 'hitmarker':
      return {
        type: 'hitmarker',
        time: event.time,
        isHeadshot: event.isHeadshot,
      };
    case 'audio':
      return {
        type: 'audio',
        time: event.time,
        cue: event.cue,
      };
  }
}

function interpolateEnemies(
  aList: EnemySnapshot[],
  bList: EnemySnapshot[],
  t: number,
): EnemySnapshot[] {
  if (aList.length === 0 && bList.length === 0) {
    return [];
  }

  const out: EnemySnapshot[] = new Array<EnemySnapshot>(aList.length);
  for (let i = 0; i < aList.length; i++) {
    const a = aList[i];
    // Fast path: aligned index match (most common case)
    let b: EnemySnapshot | undefined =
      i < bList.length && bList[i].id === a.id ? bList[i] : undefined;
    if (!b) {
      for (let j = 0; j < bList.length; j++) {
        if (bList[j].id === a.id) {
          b = bList[j];
          break;
        }
      }
    }

    if (b) {
      out[i] = {
        id: a.id,
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        z: lerp(a.z, b.z, t),
        yaw: lerpAngle(a.yaw, b.yaw, t),
        alive: t < 1 ? a.alive : b.alive,
        telegraphAlpha: lerp(a.telegraphAlpha, b.telegraphAlpha, t),
        legPhase: lerp(a.legPhase, b.legPhase, t),
        archetype: a.archetype,
      };
    } else {
      out[i] = cloneEnemy(a);
    }
  }

  if (t >= 1) {
    for (let j = 0; j < bList.length; j++) {
      const b = bList[j];
      let exists = false;
      for (let i = 0; i < aList.length; i++) {
        if (aList[i].id === b.id) {
          exists = true;
          break;
        }
      }
      if (!exists) {
        out.push(cloneEnemy(b));
      }
    }
  }

  return out;
}
