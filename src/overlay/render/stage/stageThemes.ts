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

export type BuiltInStageTheme = Exclude<StageTheme, 'random'>;

export const STAGE_THEMES: Record<BuiltInStageTheme, StageThemePalette> = {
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

// ---------------------------------------------------------------------------
// Random theme: seeded jitter around the hand-tuned palettes (never raw RGB),
// so every roll keeps a believable dusk structure.
// ---------------------------------------------------------------------------

/** Small fast seeded PRNG returning floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Hsl = [number, number, number];

function rgbToHsl(rgb: RgbTuple): Hsl {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hueToChannel(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): RgbTuple {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = clamp01(s);
  const ll = clamp01(l);
  if (ss === 0) return [ll, ll, ll];
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  return [
    clamp01(hueToChannel(p, q, hh + 1 / 3)),
    clamp01(hueToChannel(p, q, hh)),
    clamp01(hueToChannel(p, q, hh - 1 / 3)),
  ];
}

function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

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

/**
 * Generates one Random Stage palette from `seed`: blends a hand-tuned base with
 * up to 35% of a second base, then applies one global hue shift (±24°) plus
 * gentle saturation/lightness scaling. Same seed → identical palette.
 */
export function generateRandomTheme(seed: number): StageThemePalette {
  const rand = mulberry32(seed);
  const baseA = STAGE_THEME_LIST[Math.floor(rand() * STAGE_THEME_LIST.length)];
  const baseB = STAGE_THEME_LIST[Math.floor(rand() * STAGE_THEME_LIST.length)];
  const blend = rand() * 0.35;
  const hueShift = (rand() * 2 - 1) * 24;
  const satScale = 0.8 + rand() * 0.4;
  const lightScale = 0.9 + rand() * 0.2;

  const colors = {} as Record<(typeof COLOR_KEYS)[number], RgbTuple>;
  for (const key of COLOR_KEYS) {
    const [h, s, l] = rgbToHsl(mixRgb(baseA[key], baseB[key], blend));
    colors[key] = hslToRgb(h + hueShift, s * satScale, l * lightScale);
  }

  return {
    id: 'random',
    name: 'Random',
    ...colors,
    treelineHeight: 0.04 + rand() * 0.07,
    treelineDensity: 0.7 + rand() * 0.7,
    reedDensity: 0.5 + rand() * 0.5,
    sunX: 0.4 + rand() * 0.2,
  };
}

function defaultSeedSource(): number {
  return Math.floor(Math.random() * 4294967296) >>> 0;
}

/**
 * Resolves the active Stage palette. Random rolls one palette per Stage session
 * (on switching to Random or entering Stage with Random selected) and re-rolls
 * on demand; config only ever stores the choice "random", never the palette.
 */
export class StageThemeSelector {
  private palette: StageThemePalette = STAGE_THEMES['dusk-marsh'];
  private lastTheme: StageTheme | null = null;
  private wasStage = false;

  constructor(private readonly nextSeed: () => number = defaultSeedSource) {}

  public update(theme: StageTheme, isStage: boolean): StageThemePalette {
    if (theme === 'random') {
      const enteringStage = isStage && !this.wasStage;
      if (this.lastTheme !== 'random' || enteringStage) {
        this.palette = generateRandomTheme(this.nextSeed());
      }
    } else {
      this.palette = getStageTheme(theme);
    }
    this.lastTheme = theme;
    this.wasStage = isStage;
    return this.palette;
  }

  /** Rolls a new Random palette; returns null when Random is not selected. */
  public reroll(): StageThemePalette | null {
    if (this.lastTheme !== 'random') return null;
    this.palette = generateRandomTheme(this.nextSeed());
    return this.palette;
  }

  public current(): StageThemePalette {
    return this.palette;
  }
}
