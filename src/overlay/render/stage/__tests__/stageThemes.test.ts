import { describe, expect, it } from 'vitest';
import { getStageTheme, STAGE_THEME_LIST, STAGE_THEMES } from '../stageThemes.ts';

describe('stageThemes', () => {
  it('defines complete RGB palettes for all three built-in themes', () => {
    expect(STAGE_THEME_LIST.map((t) => t.id)).toEqual([
      'dusk-marsh',
      'twilight-lake',
      'golden-estuary',
    ]);

    for (const id of ['dusk-marsh', 'twilight-lake', 'golden-estuary'] as const) {
      const p = STAGE_THEMES[id];
      expect(p.id).toBe(id);
      expect(p.name.length).toBeGreaterThan(0);
      for (const rgb of [
        p.skyZenith,
        p.skyUpper,
        p.skyMid,
        p.skyHorizon,
        p.sunGlow,
        p.waterTint,
        p.waterDeep,
        p.treelineColor,
        p.reedColor,
        p.starlingRimTint,
      ]) {
        expect(rgb).toHaveLength(3);
        for (const c of rgb) {
          expect(Number.isFinite(c)).toBe(true);
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThanOrEqual(1);
        }
      }
      expect(p.treelineHeight).toBeGreaterThan(0);
      expect(p.treelineDensity).toBeGreaterThan(0);
      expect(p.reedDensity).toBeGreaterThanOrEqual(0);
    }
  });

  it('falls back to dusk-marsh for unknown theme IDs', () => {
    expect(getStageTheme('unknown-theme').id).toBe('dusk-marsh');
    expect(getStageTheme('twilight-lake').id).toBe('twilight-lake');
    expect(getStageTheme('golden-estuary').id).toBe('golden-estuary');
  });
});
