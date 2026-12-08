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
  /** Sun elevation above horizon in normalized sky units (-0.04..0.14). */
  readonly sunElevation: number;
  /** Cloud deck density (0 = clear sky, 1 = dramatic full deck). */
  readonly cloudCoverage: number;
  /** Low-lying atmospheric horizon mist intensity (0..1). */
  readonly mistDensity: number;
  /** Far mountain / headland silhouette prominence (0..1). */
  readonly mountainHeight: number;
  /** Treeline silhouette character: 0 = rounded deciduous/willow, 1 = serrated conifers. */
  readonly treeStyle: number;
  /** Upper-sky twilight star visibility (0..1). */
  readonly starVisibility: number;
  /** Crescent moon presence in upper sky (0..1). */
  readonly moonPresence: number;
  /** Water surface calmness (0 = breezy ripples, 1 = near-mirror glass). */
  readonly waterCalmness: number;
  /** Cattail / bulrush prominence in foreground reeds (0..1). */
  readonly cattailDensity: number;
  /** Deterministic seed for foreground botanical layout & sky noise offset. */
  readonly landscapeSeed: number;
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
    sunElevation: 0.042,
    cloudCoverage: 0.56,
    mistDensity: 0.72,
    mountainHeight: 0.24,
    treeStyle: 0.12,
    starVisibility: 0.18,
    moonPresence: 0.0,
    waterCalmness: 0.62,
    cattailDensity: 0.9,
    landscapeSeed: 1.37,
  },
  'twilight-lake': {
    id: 'twilight-lake',
    name: 'Twilight Lake',
    skyZenith: [0.06, 0.10, 0.23],
    skyUpper: [0.14, 0.20, 0.38],
    skyMid: [0.32, 0.37, 0.56],
    skyHorizon: [0.68, 0.62, 0.76],
    sunGlow: [0.88, 0.80, 0.96],
    waterTint: [0.68, 0.72, 0.88],
    waterDeep: [0.05, 0.08, 0.16],
    treelineColor: [0.04, 0.06, 0.12],
    reedColor: [0.03, 0.045, 0.09],
    starlingRimTint: [0.74, 0.78, 0.96],
    treelineHeight: 0.105,
    treelineDensity: 1.35,
    reedDensity: 0.65,
    sunX: 0.48,
    sunElevation: -0.055,
    cloudCoverage: 0.30,
    mistDensity: 0.54,
    mountainHeight: 0.92,
    treeStyle: 0.92,
    starVisibility: 0.92,
    moonPresence: 1.0,
    waterCalmness: 0.82,
    cattailDensity: 0.15,
    landscapeSeed: 4.81,
  },
  'golden-estuary': {
    id: 'golden-estuary',
    name: 'Golden Estuary',
    skyZenith: [0.28, 0.16, 0.19],
    skyUpper: [0.56, 0.28, 0.24],
    skyMid: [0.88, 0.50, 0.33],
    skyHorizon: [1.0, 0.79, 0.42],
    sunGlow: [1.0, 0.92, 0.64],
    waterTint: [0.95, 0.70, 0.44],
    waterDeep: [0.17, 0.11, 0.09],
    treelineColor: [0.10, 0.065, 0.055],
    reedColor: [0.065, 0.042, 0.036],
    starlingRimTint: [1.0, 0.80, 0.48],
    treelineHeight: 0.045,
    treelineDensity: 0.75,
    reedDensity: 0.82,
    sunX: 0.54,
    sunElevation: 0.068,
    cloudCoverage: 0.68,
    mistDensity: 0.58,
    mountainHeight: 0.38,
    treeStyle: 0.25,
    starVisibility: 0.04,
    moonPresence: 0.0,
    waterCalmness: 0.42,
    cattailDensity: 0.45,
    landscapeSeed: 8.23,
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

  const lerpNum = (a: number, b: number, t: number) => a + (b - a) * t;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  return {
    id: 'random',
    name: 'Random',
    ...colors,
    treelineHeight: 0.04 + rand() * 0.07,
    treelineDensity: 0.7 + rand() * 0.7,
    reedDensity: 0.5 + rand() * 0.5,
    sunX: 0.4 + rand() * 0.2,
    sunElevation: -0.04 + rand() * 0.115,
    cloudCoverage: clamp01(lerpNum(baseA.cloudCoverage, baseB.cloudCoverage, blend) + (rand() - 0.5) * 0.35),
    mistDensity: clamp01(0.35 + rand() * 0.5),
    mountainHeight: clamp01(lerpNum(baseA.mountainHeight, baseB.mountainHeight, blend) + (rand() - 0.5) * 0.45),
    treeStyle: clamp01(lerpNum(baseA.treeStyle, baseB.treeStyle, blend) + (rand() - 0.5) * 0.4),
    starVisibility: clamp01(lerpNum(baseA.starVisibility, baseB.starVisibility, blend) + (rand() - 0.5) * 0.25),
    moonPresence: rand() < 0.38 ? 1.0 : 0.0,
    waterCalmness: clamp01(0.35 + rand() * 0.55),
    cattailDensity: clamp01(rand()),
    landscapeSeed: rand() * 40.0,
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
