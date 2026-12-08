import type { StageTheme } from '../../../shared/types.ts';

export type RgbTuple = readonly [number, number, number];

export interface StageThemePalette {
  readonly id: StageTheme;
  readonly name: string;
  readonly skyZenith: RgbTuple;
  readonly skyUpper: RgbTuple;
  readonly skyMid: RgbTuple;
  readonly skyHorizon: RgbTuple;
  readonly sunGlow: RgbTuple;
  readonly waterTint: RgbTuple;
  readonly waterDeep: RgbTuple;
  readonly treelineColor: RgbTuple;
  readonly reedColor: RgbTuple;
  readonly starlingRimTint: RgbTuple;
  readonly treelineHeight: number;
  readonly treelineDensity: number;
  readonly reedDensity: number;
  readonly sunX: number;
}

export const STAGE_THEMES: Record<StageTheme, StageThemePalette> = {
  'dusk-marsh': {
    id: 'dusk-marsh',
    name: 'Dusk Marsh',
    skyZenith: [0.24, 0.21, 0.34],
    skyUpper: [0.44, 0.34, 0.48],
    skyMid: [0.76, 0.51, 0.54],
    skyHorizon: [0.96, 0.72, 0.52],
    sunGlow: [1.0, 0.84, 0.62],
    waterTint: [0.92, 0.72, 0.56],
    waterDeep: [0.16, 0.13, 0.20],
    treelineColor: [0.09, 0.08, 0.13],
    reedColor: [0.05, 0.045, 0.075],
    starlingRimTint: [0.98, 0.72, 0.54],
    treelineHeight: 0.068,
    treelineDensity: 1.0,
    reedDensity: 1.0,
    sunX: 0.52,
  },
  'twilight-lake': {
    id: 'twilight-lake',
    name: 'Twilight Lake',
    skyZenith: [0.09, 0.14, 0.28],
    skyUpper: [0.17, 0.24, 0.42],
    skyMid: [0.34, 0.40, 0.58],
    skyHorizon: [0.68, 0.64, 0.78],
    sunGlow: [0.84, 0.80, 0.96],
    waterTint: [0.66, 0.70, 0.86],
    waterDeep: [0.07, 0.10, 0.19],
    treelineColor: [0.05, 0.07, 0.13],
    reedColor: [0.04, 0.05, 0.10],
    starlingRimTint: [0.72, 0.76, 0.94],
    treelineHeight: 0.105,
    treelineDensity: 1.35,
    reedDensity: 0.65,
    sunX: 0.48,
  },
  'golden-estuary': {
    id: 'golden-estuary',
    name: 'Golden Estuary',
    skyZenith: [0.32, 0.18, 0.19],
    skyUpper: [0.58, 0.30, 0.26],
    skyMid: [0.86, 0.52, 0.36],
    skyHorizon: [0.99, 0.78, 0.44],
    sunGlow: [1.0, 0.90, 0.62],
    waterTint: [0.94, 0.68, 0.44],
    waterDeep: [0.19, 0.12, 0.10],
    treelineColor: [0.11, 0.07, 0.06],
    reedColor: [0.07, 0.045, 0.04],
    starlingRimTint: [1.0, 0.78, 0.46],
    treelineHeight: 0.045,
    treelineDensity: 0.75,
    reedDensity: 0.82,
    sunX: 0.54,
  },
};

export const STAGE_THEME_LIST: readonly StageThemePalette[] = [
  STAGE_THEMES['dusk-marsh'],
  STAGE_THEMES['twilight-lake'],
  STAGE_THEMES['golden-estuary'],
];

export function getStageTheme(id: StageTheme | string): StageThemePalette {
  if (id === 'twilight-lake' || id === 'golden-estuary' || id === 'dusk-marsh') {
    return STAGE_THEMES[id];
  }
  return STAGE_THEMES['dusk-marsh'];
}
