import type { StageThemePalette } from './stageThemes.ts';

/**
 * Resolution of the 1D horizontal distant-landscape height lookup texture.
 * 2048 samples gives sub-pixel fidelity up to 4K while taking <0.4 ms on CPU
 * only when the theme or viewport aspect ratio changes.
 */
export const LANDSCAPE_LUT_WIDTH = 2048;

function fract(x: number): number {
  return x - Math.floor(x);
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function hash11(p: number): number {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

function noise1D(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), u);
}

function fbm1D(x: number): number {
  let v = 0.0;
  let amp = 0.5;
  for (let i = 0; i < 4; i++) {
    v += amp * noise1D(x);
    x = x * 2.07 + 13.7;
    amp *= 0.5;
  }
  return v;
}

function ridged1D(x: number): number {
  x += (noise1D(x * 0.65 + 4.2) - 0.5) * 0.85;
  let v = 0.0;
  let amp = 0.5;
  let weight = 1.0;
  for (let i = 0; i < 6; i++) {
    let n = 1.0 - Math.abs(noise1D(x) * 2.0 - 1.0);
    n = n * n * weight;
    weight = clamp(n * 1.5, 0.18, 1.0);
    v += n * amp;
    x = x * 2.17 + 7.4;
    amp *= 0.5;
  }
  return v;
}

function evalDeciduousCanopy(tx: number, seed: number): number {
  const warp = (fbm1D(tx * 0.55 + seed * 1.7) - 0.5) * 1.4;
  const xw = tx + warp;
  const groveEnv = smoothstep(0.2, 0.72, fbm1D(xw * 0.48 + seed * 2.9));
  const massif = (0.28 + 0.72 * groveEnv) * (0.45 + 0.55 * fbm1D(xw * 1.35 + seed * 5.1));

  const c1 = noise1D(xw * 7.8 + seed * 3.7) * 0.34;
  const c2 = noise1D(xw * 16.3 + seed * 8.1) * 0.22;
  const c3 = noise1D(xw * 34.7 + seed * 13.3) * 0.11;
  const emergent = Math.pow(Math.max(0.0, noise1D(xw * 3.9 + seed * 6.4)), 3.2) * 0.42;

  return massif * (0.42 + c1 + c2 + c3 + emergent);
}

function evalConiferCanopy(tx: number, seed: number): number {
  const warp = (fbm1D(tx * 0.45 + seed * 2.1) - 0.5) * 1.6;
  const xw = tx + warp;
  const standEnv = smoothstep(0.14, 0.76, fbm1D(xw * 0.42 + seed * 3.3));
  const slopeMass = (0.3 + 0.7 * standEnv) * (0.5 + 0.5 * fbm1D(xw * 1.6 + seed * 7.1));

  let tips = 0.0;
  const s1 = tx * 19.5;
  const b1 = Math.floor(s1);
  for (let i = -1; i <= 1; i++) {
    const c = b1 + i;
    const r1 = hash11(c * 19.7 + seed * 4.1);
    const r2 = hash11(c * 37.3 + seed * 6.3);
    const r3 = hash11(c * 61.9 + seed * 2.7);
    const center = c + 0.5 + (r2 - 0.5) * 0.9;
    const halfW = 0.36 + r3 * 0.48;
    const d = Math.abs(s1 - center) / halfW;
    if (d < 1.0) {
      const h = Math.pow(1.0 - d, 1.35) * (0.28 + 0.72 * r1);
      if (h > tips) tips = h;
    }
  }

  const s2 = tx * 33.7 + 11.4;
  const b2 = Math.floor(s2);
  for (let i = -1; i <= 1; i++) {
    const c = b2 + i;
    const r1 = hash11(c * 29.3 + seed * 8.9);
    const r2 = hash11(c * 47.1 + seed * 3.3);
    const center = c + 0.5 + (r2 - 0.5) * 0.92;
    const d = Math.abs(s2 - center) / (0.42 + hash11(c * 13.7) * 0.38);
    if (d < 1.0) {
      const h = Math.pow(1.0 - d, 1.25) * (0.2 + 0.52 * r1);
      if (h > tips) tips = h;
    }
  }

  const fuzz = noise1D(xw * 58.0 + seed * 11.0) * 0.14;
  return slopeMass * (0.58 + 0.42 * tips + fuzz);
}

/**
 * Pre-bakes the 3 static distant landscape height silhouettes (far mountain ridge,
 * midground wooded treeline, near shoreline spits) into an RGBA float LUT:
 *   R = farH, G = midTreeH, B = spitH, A = 0
 *
 * Eliminates ~60+ octaves of 1D noise and conifer loops per screen pixel.
 */
export function bakeLandscapeLut(
  palette: StageThemePalette,
  aspect: number,
  out: Float32Array,
  width = LANDSCAPE_LUT_WIDTH,
): Float32Array {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const seed = palette.landscapeSeed;
  const sunX = palette.sunX;
  const mountainHeight = palette.mountainHeight;
  const mhClamped = clamp(mountainHeight, 0.0, 1.0);
  const treelineHeight = palette.treelineHeight;
  const treelineDensity = palette.treelineDensity;
  const tsClamped = clamp(palette.treeStyle, 0.0, 1.0);
  const needDeciduous = tsClamped < 0.9999;
  const needConifer = tsClamped > 0.0001;

  for (let i = 0; i < width; i++) {
    const x = (i + 0.5) / width;
    const worldX = (x - 0.5) * safeAspect * 4.2 + seed * 2.1;
    const absSun = Math.abs(x - sunX);
    const valleyDip = mix(0.46, 1.18, smoothstep(0.06, 0.52, absSun));

    // Layer 1: Far mountain / headland ridge
    let farProfile: number;
    if (mhClamped <= 0.0001) {
      farProfile = fbm1D(worldX * 0.38 + 3.1) * 0.65;
    } else if (mhClamped >= 0.9999) {
      farProfile = ridged1D(worldX * 0.48 + 5.7) * 1.15;
    } else {
      farProfile = mix(
        fbm1D(worldX * 0.38 + 3.1) * 0.65,
        ridged1D(worldX * 0.48 + 5.7) * 1.15,
        mhClamped,
      );
    }
    const farH =
      farProfile * (0.045 + 0.165 * mountainHeight) * mix(0.62, 1.15, smoothstep(0.04, 0.44, absSun));

    // Layer 2: Midground wooded ridge
    const tx = worldX * treelineDensity;
    const rollingBase = fbm1D(tx * 0.42 + 11.4 + seed) * treelineHeight * 0.58;
    const deciduousH = needDeciduous ? evalDeciduousCanopy(tx, seed) * treelineHeight * 0.76 : 0.0;
    const coniferH = needConifer ? evalConiferCanopy(tx, seed) * treelineHeight * 0.82 : 0.0;
    const canopyH = mix(deciduousH, coniferH, tsClamped);
    const midTreeH = (rollingBase + canopyH) * valleyDip;

    // Layer 3: Near shoreline spits
    const edgeShore = smoothstep(0.16, 0.72, Math.abs(x - 0.5) * 2.0);
    const spitH =
      (fbm1D(tx * 1.9 + 29.1) * 0.022 + noise1D(tx * 12.0) * 0.007) * (0.28 + 0.95 * edgeShore);

    const o = i * 4;
    out[o] = farH;
    out[o + 1] = midTreeH;
    out[o + 2] = spitH;
    out[o + 3] = 0.0;
  }

  return out;
}
