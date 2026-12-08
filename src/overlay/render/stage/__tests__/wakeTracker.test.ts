import { describe, expect, it } from 'vitest';
import {
  MAX_WAKES,
  SWOOP_HEIGHT_THRESHOLD,
  WAKE_LIFETIME_SEC,
  WAKE_MIN_SPACING,
  WAKE_SPAWN_COOLDOWN_SEC,
  Y_WATER,
} from '../stageConstants.ts';
import { WakeTracker } from '../wakeTracker.ts';

function fillPos(pos: Float32Array, x: number, y: number, z: number): void {
  const n = Math.floor(pos.length / 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
  }
}

describe('WakeTracker', () => {
  it('spawns a wake when a strided bird swoops within SWOOP_HEIGHT_THRESHOLD above Y_WATER and keeps zero-alloc buffer identity', () => {
    const tracker = new WakeTracker();
    const initialDataRef = tracker.data;
    const pos = new Float32Array(32 * 3);
    // Bird 0 high above water; bird 16 swooping low over water
    pos[0] = 0; pos[1] = 20; pos[2] = 0;
    pos[16 * 3] = 12;
    pos[16 * 3 + 1] = Y_WATER + SWOOP_HEIGHT_THRESHOLD - 3.0;
    pos[16 * 3 + 2] = -10;

    tracker.update(1 / 60, 32, pos);
    expect(tracker.data).toBe(initialDataRef);
    expect(tracker.activeCount).toBe(1);
    expect(tracker.data[0]).toBeCloseTo(12, 4);
    expect(tracker.data[1]).toBeCloseTo(-10, 4);
    expect(tracker.data[2]).toBeCloseTo(0, 4);
    expect(tracker.data[3]).toBeGreaterThan(0);

    // Advance dt and verify age progression without reallocating
    pos[16 * 3 + 1] = 20;
    tracker.update(0.25, 32, pos);
    expect(tracker.data).toBe(initialDataRef);
    expect(tracker.data[2]).toBeCloseTo(0.25, 4);

    // Reset clears all active wakes
    tracker.reset();
    expect(tracker.activeCount).toBe(0);
    expect(tracker.data[3]).toBe(0);
  });

  it('enforces spawn cooldown and minimum spatial separation between wakes', () => {
    const tracker = new WakeTracker();
    const pos = new Float32Array(16 * 3);
    fillPos(pos, 0, Y_WATER + 3.0, 0);

    tracker.update(0.016, 16, pos);
    expect(tracker.activeCount).toBe(1);

    // Move far away, but still inside cooldown -> no second wake yet
    fillPos(pos, 40, Y_WATER + 3.0, 0);
    tracker.update(0.1, 16, pos);
    expect(tracker.activeCount).toBe(1);

    // Past cooldown, but within WAKE_MIN_SPACING of existing wake -> rejected
    fillPos(pos, WAKE_MIN_SPACING * 0.5, Y_WATER + 3.0, 0);
    tracker.update(WAKE_SPAWN_COOLDOWN_SEC + 0.05, 16, pos);
    expect(tracker.activeCount).toBe(1);

    // Past cooldown and well outside WAKE_MIN_SPACING -> spawns second wake
    fillPos(pos, WAKE_MIN_SPACING + 10.0, Y_WATER + 3.0, 0);
    tracker.update(0.05, 16, pos);
    expect(tracker.activeCount).toBe(2);
  });

  it('caps active wakes at MAX_WAKES (8), replaces the oldest live wake on overflow, and expires wakes past WAKE_LIFETIME_SEC', () => {
    const tracker = new WakeTracker();
    const pos = new Float32Array(16 * 3);

    // Spawn 8 well-spaced wakes with dt = WAKE_SPAWN_COOLDOWN_SEC + 0.01 (8 * 0.29 = 2.32s < WAKE_LIFETIME_SEC 2.6s)
    // so all 8 wakes remain simultaneously alive before the 9th spawn.
    const stepDt = WAKE_SPAWN_COOLDOWN_SEC + 0.01;
    for (let k = 0; k < MAX_WAKES; k++) {
      fillPos(pos, -100 + k * 25, Y_WATER + 2.5, k % 2 === 0 ? -20 : 20);
      tracker.update(stepDt, 16, pos);
    }
    expect(tracker.activeCount).toBe(MAX_WAKES);
    // Slot 0 holds the oldest wake (x = -100), still alive
    expect(tracker.data[0]).toBeCloseTo(-100, 3);
    expect(tracker.data[3]).toBeGreaterThan(0);

    // 9th spawn while all 8 are alive must overwrite the oldest slot (slot 0)
    fillPos(pos, 150, Y_WATER + 2.5, 10);
    tracker.update(stepDt, 16, pos);
    expect(tracker.activeCount).toBe(MAX_WAKES);
    expect(tracker.data[0]).toBeCloseTo(150, 3);
    expect(tracker.data[2]).toBe(0);

    // Move birds high above water and advance past WAKE_LIFETIME_SEC -> all expire
    fillPos(pos, 0, 30, 0);
    for (let f = 0; f < 200; f++) {
      tracker.update(WAKE_LIFETIME_SEC / 100, 16, pos);
    }
    expect(tracker.activeCount).toBe(0);
    for (let i = 0; i < MAX_WAKES; i++) {
      expect(tracker.data[i * 4 + 3]).toBe(0);
    }
  });
});
