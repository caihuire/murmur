import { describe, expect, it } from 'vitest';
import { clampConfig, DEFAULT_CONFIG } from '../types.ts';

describe('clampConfig', () => {
  it('preserves all three layerMode values and defaults unknown values to desktop', () => {
    expect(clampConfig({ layerMode: 'desktop' }).layerMode).toBe('desktop');
    expect(clampConfig({ layerMode: 'topmost' }).layerMode).toBe('topmost');
    expect(clampConfig({ layerMode: 'stage' }).layerMode).toBe('stage');
    expect(clampConfig({ layerMode: 'invalid' as never }).layerMode).toBe('desktop');
  });

  it('validates stageTheme and defaults unknown or missing values to dusk-marsh', () => {
    expect(clampConfig({}).stageTheme).toBe('dusk-marsh');
    expect(clampConfig({ stageTheme: 'dusk-marsh' }).stageTheme).toBe('dusk-marsh');
    expect(clampConfig({ stageTheme: 'twilight-lake' }).stageTheme).toBe('twilight-lake');
    expect(clampConfig({ stageTheme: 'golden-estuary' }).stageTheme).toBe('golden-estuary');
    expect(clampConfig({ stageTheme: 'random' }).stageTheme).toBe('random');
    expect(clampConfig({ stageTheme: 'neon-city' as never }).stageTheme).toBe('dusk-marsh');
  });

  it('clamps numeric bounds and falls back to DEFAULT_CONFIG on non-finite values', () => {
    const clamped = clampConfig({
      opacity: 5,
      flockSize: 99999,
      birdScale: 0.01,
      sensitivity: Number.NaN,
    });
    expect(clamped.opacity).toBe(1.0);
    expect(clamped.flockSize).toBe(12000);
    expect(clamped.birdScale).toBe(0.25);
    expect(clamped.sensitivity).toBe(DEFAULT_CONFIG.sensitivity);
  });
});
