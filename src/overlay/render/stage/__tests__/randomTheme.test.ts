import { describe, expect, it } from 'vitest';
import {
  generateRandomTheme,
  StageThemeSelector,
  type StageThemePalette,
} from '../stageThemes.ts';

const COLOR_KEYS = [
  'skyZenith',
  'skyUpper',
  'skyMid',
  'skyHorizon',
  'sunGlow',
  'waterTint',
  'waterDeep',
  'treelineColor',
  'reedColor',
  'starlingRimTint',
] as const;

function luma(c: readonly number[]): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

describe('generateRandomTheme', () => {
  it('produces valid palettes within the built-in geometry spread for many seeds', () => {
    for (let seed = 0; seed < 500; seed++) {
      const p: StageThemePalette = generateRandomTheme(seed * 7919 + 13);
      expect(p.id).toBe('random');
      expect(p.name).toBe('Random');
      for (const key of COLOR_KEYS) {
        const rgb = p[key];
        expect(rgb).toHaveLength(3);
        for (const c of rgb) {
          expect(Number.isFinite(c)).toBe(true);
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThanOrEqual(1);
        }
      }
      expect(p.treelineHeight).toBeGreaterThanOrEqual(0.04);
      expect(p.treelineHeight).toBeLessThanOrEqual(0.11);
      expect(p.treelineDensity).toBeGreaterThanOrEqual(0.7);
      expect(p.treelineDensity).toBeLessThanOrEqual(1.4);
      expect(p.reedDensity).toBeGreaterThanOrEqual(0.5);
      expect(p.reedDensity).toBeLessThanOrEqual(1.0);
      expect(p.sunX).toBeGreaterThanOrEqual(0.4);
      expect(p.sunX).toBeLessThanOrEqual(0.6);
      // Dusk structure survives the jitter: sky brightens toward the horizon,
      // and silhouettes stay darker than the horizon glow.
      expect(luma(p.skyHorizon)).toBeGreaterThan(luma(p.skyZenith));
      expect(luma(p.treelineColor)).toBeLessThan(luma(p.skyHorizon) * 0.5);
      expect(luma(p.reedColor)).toBeLessThan(luma(p.skyHorizon) * 0.5);
    }
  });

  it('is deterministic per seed and varies across seeds', () => {
    expect(generateRandomTheme(42)).toEqual(generateRandomTheme(42));
    const horizons = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      horizons.add(generateRandomTheme(seed).skyHorizon.map((c) => c.toFixed(3)).join(','));
    }
    expect(horizons.size).toBeGreaterThan(15);
  });
});

describe('StageThemeSelector', () => {
  function seq(...seeds: number[]): () => number {
    let i = 0;
    return () => seeds[i++ % seeds.length];
  }

  it('returns built-in palettes unchanged and rolls Random once per Stage session', () => {
    const sel = new StageThemeSelector(seq(1, 2, 3));
    expect(sel.update('twilight-lake', true).id).toBe('twilight-lake');

    // Switching to Random rolls seed 1
    const first = sel.update('random', true);
    expect(first).toEqual(generateRandomTheme(1));
    // Unrelated config updates keep the same roll
    expect(sel.update('random', true)).toBe(first);

    // Leaving and re-entering Stage rolls a new palette (seed 2)
    sel.update('random', false);
    expect(sel.update('random', true)).toEqual(generateRandomTheme(2));
  });

  it('re-rolls only while Random is selected', () => {
    const sel = new StageThemeSelector(seq(10, 20, 30));
    sel.update('dusk-marsh', true);
    expect(sel.reroll()).toBeNull();

    sel.update('random', true); // seed 10
    expect(sel.reroll()).toEqual(generateRandomTheme(20));
    expect(sel.current()).toEqual(generateRandomTheme(20));
  });
});
