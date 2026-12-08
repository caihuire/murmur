import {
  MAX_WAKES,
  SWOOP_HEIGHT_THRESHOLD,
  WAKE_LIFETIME_SEC,
  WAKE_MIN_SPACING,
  WAKE_SCAN_STRIDE,
  WAKE_SPAWN_COOLDOWN_SEC,
  Y_WATER,
  Z_WATER_FAR,
  Z_WATER_NEAR,
} from './stageConstants.ts';

const MIN_SPACING_SQ = WAKE_MIN_SPACING * WAKE_MIN_SPACING;

/**
 * Pure TypeScript, zero-allocation tracker for expanding water wakes
 * triggered when low-flying birds swoop near the water surface.
 *
 * Packed layout in `data` (length MAX_WAKES * 4):
 *   [i*4 + 0] = worldX
 *   [i*4 + 1] = worldZ
 *   [i*4 + 2] = ageSec (99.0 when inactive)
 *   [i*4 + 3] = strength (0.0 when inactive, 0..1 when active)
 */
export class WakeTracker {
  public readonly data = new Float32Array(MAX_WAKES * 4);
  public activeCount = 0;

  private cooldown = 0;
  private scanOffset = 0;

  constructor() {
    this.reset();
  }

  public reset(): void {
    this.activeCount = 0;
    this.cooldown = 0;
    this.scanOffset = 0;
    for (let i = 0; i < MAX_WAKES; i++) {
      const o = i * 4;
      this.data[o] = 0;
      this.data[o + 1] = 0;
      this.data[o + 2] = 99.0;
      this.data[o + 3] = 0;
    }
  }

  public update(dt: number, count: number, pos: Float32Array): void {
    if (!Number.isFinite(dt) || dt <= 0) return;

    const d = this.data;
    let alive = 0;
    for (let i = 0; i < MAX_WAKES; i++) {
      const o = i * 4;
      if (d[o + 3] > 0) {
        const nextAge = d[o + 2] + dt;
        if (nextAge >= WAKE_LIFETIME_SEC) {
          d[o + 2] = 99.0;
          d[o + 3] = 0;
        } else {
          d[o + 2] = nextAge;
          alive++;
        }
      }
    }
    this.activeCount = alive;

    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - dt);
    }
    if (this.cooldown > 0 || count <= 0) {
      return;
    }

    const maxY = Y_WATER + SWOOP_HEIGHT_THRESHOLD;
    const maxIndex = Math.min(count, Math.floor(pos.length / 3));
    const start = maxIndex >= WAKE_SCAN_STRIDE ? this.scanOffset % WAKE_SCAN_STRIDE : 0;
    this.scanOffset = (this.scanOffset + 1) % WAKE_SCAN_STRIDE;

    let bestX = 0;
    let bestZ = 0;
    let bestHeight = SWOOP_HEIGHT_THRESHOLD;
    let found = false;

    for (let i = start; i < maxIndex; i += WAKE_SCAN_STRIDE) {
      const i3 = i * 3;
      const y = pos[i3 + 1];
      if (y > maxY) continue;
      const z = pos[i3 + 2];
      if (z < Z_WATER_FAR + 6.0 || z > Z_WATER_NEAR - 6.0) continue;

      const height = Math.max(0, y - Y_WATER);
      if (height < bestHeight) {
        const x = pos[i3];
        if (!this.isTooClose(x, z)) {
          bestHeight = height;
          bestX = x;
          bestZ = z;
          found = true;
        }
      }
    }

    if (!found) return;

    const slot = this.findSlot();
    const o = slot * 4;
    const wasInactive = d[o + 3] <= 0;
    const proximity = 1.0 - bestHeight / SWOOP_HEIGHT_THRESHOLD;
    d[o] = bestX;
    d[o + 1] = bestZ;
    d[o + 2] = 0;
    d[o + 3] = 0.35 + 0.65 * Math.min(1.0, Math.max(0.0, proximity));
    if (wasInactive) {
      this.activeCount++;
    }
    this.cooldown = WAKE_SPAWN_COOLDOWN_SEC;
  }

  private isTooClose(x: number, z: number): boolean {
    const d = this.data;
    for (let i = 0; i < MAX_WAKES; i++) {
      const o = i * 4;
      if (d[o + 3] <= 0) continue;
      const dx = x - d[o];
      const dz = z - d[o + 1];
      if (dx * dx + dz * dz < MIN_SPACING_SQ) {
        return true;
      }
    }
    return false;
  }

  private findSlot(): number {
    const d = this.data;
    let oldestIdx = 0;
    let oldestAge = -1;
    for (let i = 0; i < MAX_WAKES; i++) {
      const o = i * 4;
      if (d[o + 3] <= 0) {
        return i;
      }
      if (d[o + 2] > oldestAge) {
        oldestAge = d[o + 2];
        oldestIdx = i;
      }
    }
    return oldestIdx;
  }
}
