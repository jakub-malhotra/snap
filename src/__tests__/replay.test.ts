import { describe, expect, it } from 'vitest';
import type { ReplayEvent, ReplayFrame } from '../engine/types';
import { ReplaySystem, SLOW_MO_SCALE, lerpAngle } from '../replay/ReplaySystem';

function makeFrame(time: number, overrides: Partial<ReplayFrame> = {}): ReplayFrame {
  return {
    time,
    px: time,
    py: 1.6,
    pz: -time,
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
    ...overrides,
  };
}

describe('ReplaySystem', () => {
  it('exposes SLOW_MO_SCALE = 0.25', () => {
    expect(SLOW_MO_SCALE).toBe(0.25);
  });

  it('wraps ring buffer cleanly when pushing >480 frames and trims stale history', () => {
    const replay = new ReplaySystem(480);
    const totalFrames = 620;
    const dt = 1 / 60;

    for (let i = 0; i < totalFrames; i++) {
      const t = i * dt;
      replay.recordFrame(makeFrame(t));
      if (i === 50) {
        replay.markKill(t);
        replay.recordEvent({ type: 'hitmarker', time: t, isHeadshot: false });
      }
      if (i === 580) {
        replay.markKill(t);
        replay.recordEvent({ type: 'hitmarker', time: t, isHeadshot: true });
      }
    }

    expect(replay.getFrameCount()).toBe(480);
    // Kill and event from frame 50 should be evicted after wrap-around
    expect(replay.getKillCount()).toBe(1);
    expect(replay.getEventCount()).toBe(1);

    expect(replay.prepareHighlight(3.2)).toBe(true);
    const bounds = replay.getWindowBounds();
    expect(bounds).not.toBeNull();
    const oldestExpected = (totalFrames - 480) * dt;
    const latestExpected = (totalFrames - 1) * dt;
    expect(bounds!.start).toBeGreaterThanOrEqual(oldestExpected - 1e-6);
    expect(bounds!.end).toBeLessThanOrEqual(latestExpected + 1e-6);
    expect(bounds!.end - bounds!.start).toBeCloseTo(3.2, 4);
  });

  it('selects dense multi-kill cluster over isolated final kill', () => {
    const replay = new ReplaySystem(480);
    const dt = 1 / 60;

    // 7.5 seconds of frames (450 frames)
    for (let i = 0; i <= 450; i++) {
      replay.recordFrame(makeFrame(i * dt));
    }

    // 3-kill cluster around t=2.0..2.8s vs single isolated final kill at t=7.0s
    replay.markKill(2.0);
    replay.markKill(2.4);
    replay.markKill(2.8);
    replay.markKill(7.0);

    expect(replay.prepareHighlight(3.2)).toBe(true);
    const bounds = replay.getWindowBounds()!;
    expect(bounds.start).toBeLessThanOrEqual(2.0);
    expect(bounds.end).toBeGreaterThanOrEqual(2.8);
    expect(bounds.end).toBeLessThan(7.0);
  });

  it('falls back to final kill when no multi-kill cluster exists', () => {
    const replay = new ReplaySystem(480);
    const dt = 1 / 60;

    for (let i = 0; i <= 450; i++) {
      replay.recordFrame(makeFrame(i * dt));
    }

    replay.markKill(1.0);
    replay.markKill(5.5);

    expect(replay.prepareHighlight(3.2)).toBe(true);
    const bounds = replay.getWindowBounds()!;
    // Window should frame the most recent kill (5.5s)
    expect(bounds.start).toBeLessThanOrEqual(5.5);
    expect(bounds.end).toBeGreaterThanOrEqual(5.5);
    expect(bounds.start).toBeGreaterThan(1.0);
  });

  it('advances playback at 0.25x speed', () => {
    const replay = new ReplaySystem(120);
    for (let i = 0; i <= 100; i++) {
      replay.recordFrame(makeFrame(i * 0.1));
    }

    // Window [6.8, 10.0] of duration 3.2s
    expect(replay.prepareHighlight(3.2)).toBe(true);
    const step = replay.updatePlayback(2.0);
    expect(step).not.toBeNull();
    // 2.0s real time * 0.25 = 0.5s replay time
    expect(step!.frame.time).toBeCloseTo(6.8 + 0.5, 4);
    expect(step!.progress).toBeCloseTo(0.5 / 3.2, 4);
    expect(step!.done).toBe(false);
  });

  it('interpolates angles across ±π via shortest arc', () => {
    const a = Math.PI - 0.1;
    const b = -Math.PI + 0.1;
    const mid = lerpAngle(a, b, 0.5);
    // Shortest path goes through +π / -π, not through 0
    expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(1e-5);

    // Also verify opposite direction
    const midRev = lerpAngle(b, a, 0.5);
    expect(Math.abs(Math.abs(midRev) - Math.PI)).toBeLessThan(1e-5);

    // And verify frame interpolation uses shortest arc
    const replay = new ReplaySystem(60);
    replay.recordFrame(makeFrame(0, { yaw: a }));
    replay.recordFrame(makeFrame(1, { yaw: b }));
    replay.prepareHighlight(1.0);
    const step = replay.updatePlayback(2.0); // 0.5s replay time
    expect(Math.abs(Math.abs(step!.frame.yaw) - Math.PI)).toBeLessThan(1e-4);
  });

  it('delivers each discrete ReplayEvent exactly once in order', () => {
    const replay = new ReplaySystem(120);
    for (let i = 0; i <= 40; i++) {
      replay.recordFrame(makeFrame(i * 0.1));
    }

    const evs: ReplayEvent[] = [
      { type: 'audio', time: 0.2, cue: 'carbine' }, // before window [0.8, 4.0]
      { type: 'audio', time: 1.0, cue: 'sniper' },
      { type: 'shot', time: 1.5, start: { x: 0, y: 1, z: 0 }, end: { x: 0, y: 1, z: -10 }, isEnemy: false },
      { type: 'hitmarker', time: 2.0, isHeadshot: true },
      { type: 'shatter', time: 2.0, position: { x: 0, y: 1, z: -10 }, impulse: { x: 0, y: 2, z: -5 }, isHeadshot: true, count: 22 },
      { type: 'audio', time: 3.9, cue: 'bolt0' },
    ];
    for (const ev of evs) {
      replay.recordEvent(ev);
    }

    expect(replay.prepareHighlight(3.2)).toBe(true);
    const received: ReplayEvent[] = [];
    for (let stepIdx = 0; stepIdx < 40; stepIdx++) {
      const res = replay.updatePlayback(0.5, (ev) => received.push(ev));
      if (!res || res.done) break;
    }

    // Event at t=0.2 is before playbackStart (0.8), all 5 remaining should fire exactly once
    expect(received).toHaveLength(5);
    expect(received.map((e) => `${e.type}@${e.time}`)).toEqual([
      'audio@1',
      'shot@1.5',
      'hitmarker@2',
      'shatter@2',
      'audio@3.9',
    ]);
  });

  it('returns null from getWindowBounds() before prepareHighlight() is called', () => {
    const replay = new ReplaySystem(120);
    expect(replay.getWindowBounds()).toBeNull();
    for (let i = 0; i < 30; i++) {
      replay.recordFrame(makeFrame(i * (1 / 60)));
    }
    expect(replay.getWindowBounds()).toBeNull();
    expect(replay.prepareHighlight(0.5)).toBe(true);
    expect(replay.getWindowBounds()).not.toBeNull();
    replay.reset();
    expect(replay.getWindowBounds()).toBeNull();
  });

  it('trims stale kills and events accurately via head-index compaction over >1000 frames', () => {
    const replay = new ReplaySystem(120);
    const dt = 1 / 60;
    const totalFrames = 1100;

    for (let i = 0; i < totalFrames; i++) {
      const t = i * dt;
      replay.recordFrame(makeFrame(t));
      replay.markKill(t);
      replay.recordEvent({ type: 'hitmarker', time: t, isHeadshot: i % 2 === 0 });
    }

    expect(replay.getFrameCount()).toBe(120);
    expect(replay.getKillCount()).toBe(120);
    expect(replay.getEventCount()).toBe(120);
    expect(replay.prepareHighlight(1.0)).toBe(true);
    const bounds = replay.getWindowBounds()!;
    expect(bounds.end).toBeCloseTo((totalFrames - 1) * dt, 4);
  });

  it('records and interpolates sniper adsProgress, scopeAlpha, and fov smoothly during replay', () => {
    const replay = new ReplaySystem(60);
    replay.recordFrame(
      makeFrame(0.0, {
        weaponId: 'sniper',
        adsProgress: 0.0,
        scopeAlpha: 0.0,
        fov: 90,
      }),
    );
    replay.recordFrame(
      makeFrame(1.0, {
        weaponId: 'sniper',
        adsProgress: 1.0,
        scopeAlpha: 1.0,
        fov: 28,
      }),
    );

    expect(replay.prepareHighlight(1.0)).toBe(true);
    // 2.0s real time * 0.25 slow-mo = 0.5s replay midpoint
    const step = replay.updatePlayback(2.0);
    expect(step).not.toBeNull();
    expect(step!.frame.weaponId).toBe('sniper');
    expect(step!.frame.adsProgress).toBeCloseTo(0.5, 4);
    expect(step!.frame.scopeAlpha).toBeCloseTo(0.5, 4);
    expect(step!.frame.fov).toBeCloseTo(59, 4);
  });

  it('includes terminal-tick kill and events when a terminal frame is flushed at runTimeSec', () => {
    const replay = new ReplaySystem(120);
    for (let i = 0; i < 30; i++) {
      replay.recordFrame(makeFrame(i * 0.05));
    }

    const terminalTime = 30 * 0.05 + 0.008;
    replay.markKill(terminalTime);
    replay.recordEvent({
      type: 'shot',
      time: terminalTime,
      start: { x: 0, y: 1.6, z: 0 },
      end: { x: 0, y: 1.6, z: -12 },
      isEnemy: false,
    });
    replay.recordEvent({ type: 'hitmarker', time: terminalTime, isHeadshot: true });
    replay.recordEvent({
      type: 'shatter',
      time: terminalTime,
      position: { x: 0, y: 1.6, z: -12 },
      impulse: { x: 0, y: 2, z: -6 },
      isHeadshot: true,
      count: 22,
    });
    // Flush terminal frame matching finishRun()/startReplay()
    replay.recordFrame(makeFrame(terminalTime));

    expect(replay.prepareHighlight(1.0)).toBe(true);
    const bounds = replay.getWindowBounds()!;
    expect(bounds.end).toBeCloseTo(terminalTime, 6);

    const received: ReplayEvent[] = [];
    for (let i = 0; i < 30; i++) {
      const res = replay.updatePlayback(0.25, (ev) => received.push(ev));
      if (!res || res.done) break;
    }

    expect(received.map((e) => e.type)).toEqual(['shot', 'hitmarker', 'shatter']);
  });
});
