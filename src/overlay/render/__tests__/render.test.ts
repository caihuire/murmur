import { describe, expect, it } from 'vitest';
import {
  createCompactStarlingGeometry,
  createStarlingGeometry,
} from '../starlingGeometry.ts';
import { createMurmurationMaterial } from '../shaders.ts';
import {
  CLOUD_FRAGMENT_SHADER,
  SKY_FRAGMENT_SHADER,
  SKY_VERTEX_SHADER,
  WATER_FRAGMENT_SHADER,
  WATER_VERTEX_SHADER,
} from '../stage/stageShaders.ts';
import { writeInstanceMatrices } from '../renderer.ts';

describe('createStarlingGeometry', () => {
  it('builds a ~90-triangle sculpted 3D starling mesh with finite wing attributes and smooth normals', () => {
    const geom = createStarlingGeometry();
    const index = geom.getIndex();
    expect(index).not.toBeNull();

    const triCount = index!.count / 3;
    expect(triCount).toBeGreaterThanOrEqual(80);
    expect(triCount).toBeLessThanOrEqual(105);

    const pos = geom.getAttribute('position');
    const norm = geom.getAttribute('normal');
    const span = geom.getAttribute('aWingSpan');
    const side = geom.getAttribute('aWingSide');
    const chord = geom.getAttribute('aWingChord');

    expect(pos).toBeDefined();
    expect(norm).toBeDefined();
    expect(span).toBeDefined();
    expect(side).toBeDefined();
    expect(chord).toBeDefined();

    expect(norm.count).toBe(pos.count);
    expect(span.count).toBe(pos.count);
    expect(side.count).toBe(pos.count);
    expect(chord.count).toBe(pos.count);

    let hasBody = false;
    let hasLeftWing = false;
    let hasRightWing = false;
    let hasSpanZero = false;
    let hasSpanWrist = false;
    let hasSpanTip = false;
    let wingNormalYSum = 0;
    let wingVertCount = 0;

    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      expect(Number.isFinite(px)).toBe(true);
      expect(Number.isFinite(py)).toBe(true);
      expect(Number.isFinite(pz)).toBe(true);

      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
      expect(nLen).toBeCloseTo(1.0, 4);

      const sp = span.getX(i);
      const sd = side.getX(i);
      const ch = chord.getX(i);

      expect(sp).toBeGreaterThanOrEqual(0.0);
      expect(sp).toBeLessThanOrEqual(1.0);
      expect(ch).toBeGreaterThanOrEqual(0.0);
      expect(ch).toBeLessThanOrEqual(1.0);
      expect([-1, 0, 1]).toContain(sd);

      if (sd === 0) hasBody = true;
      if (sd === -1) {
        hasLeftWing = true;
        expect(px).toBeLessThan(0);
      }
      if (sd === 1) {
        hasRightWing = true;
        expect(px).toBeGreaterThan(0);
      }

      if (sd !== 0) {
        wingNormalYSum += ny;
        wingVertCount++;
        if (Math.abs(sp - 0.0) < 1e-4) hasSpanZero = true;
        if (Math.abs(sp - 0.5) < 1e-4) hasSpanWrist = true;
        if (Math.abs(sp - 1.0) < 1e-4) hasSpanTip = true;
      }
    }

    expect(hasBody).toBe(true);
    expect(hasLeftWing).toBe(true);
    expect(hasRightWing).toBe(true);
    expect(hasSpanZero).toBe(true);
    expect(hasSpanWrist).toBe(true);
    expect(hasSpanTip).toBe(true);

    // Dorsal wing normals should point upward (+Y)
    expect(wingNormalYSum / wingVertCount).toBeGreaterThan(0.8);

    // Every triangle index must be in-bounds and non-degenerate
    for (let t = 0; t < index!.count; t += 3) {
      const i0 = index!.getX(t);
      const i1 = index!.getX(t + 1);
      const i2 = index!.getX(t + 2);
      expect(i0).toBeLessThan(pos.count);
      expect(i1).toBeLessThan(pos.count);
      expect(i2).toBeLessThan(pos.count);
      const ax = pos.getX(i1) - pos.getX(i0);
      const ay = pos.getY(i1) - pos.getY(i0);
      const az = pos.getZ(i1) - pos.getZ(i0);
      const bx = pos.getX(i2) - pos.getX(i0);
      const by = pos.getY(i2) - pos.getY(i0);
      const bz = pos.getZ(i2) - pos.getZ(i0);
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const area = 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
      expect(area).toBeGreaterThan(1e-6);
    }

    geom.dispose();
  });

  it('builds a lightweight 14-triangle compact starling silhouette mesh with valid wing attributes', () => {
    const geom = createCompactStarlingGeometry();
    const index = geom.getIndex();
    expect(index).not.toBeNull();
    expect(index!.count / 3).toBe(14);

    const pos = geom.getAttribute('position');
    const span = geom.getAttribute('aWingSpan');
    const side = geom.getAttribute('aWingSide');
    const chord = geom.getAttribute('aWingChord');
    expect(span.count).toBe(pos.count);
    expect(side.count).toBe(pos.count);
    expect(chord.count).toBe(pos.count);

    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
      expect([-1, 0, 1]).toContain(side.getX(i));
    }

    geom.dispose();
  });
});

describe('createMurmurationMaterial', () => {
  it('configures premultiplied alpha ShaderMaterial with all required uniforms and wing-flex shader logic', () => {
    const mat = createMurmurationMaterial();

    expect(mat.transparent).toBe(true);
    expect(mat.premultipliedAlpha).toBe(true);

    const requiredUniforms = [
      'uVisualMode',
      'uTint',
      'uOpacity',
      'uVisibility',
      'uBass',
      'uMid',
      'uHigh',
      'uBeat',
      'uArousal',
      'uValence',
      'uTime',
    ];
    for (const key of requiredUniforms) {
      expect(mat.uniforms[key]).toBeDefined();
    }

    expect(mat.vertexShader).toContain('aWingSpan');
    expect(mat.vertexShader).toContain('aWingSide');
    expect(mat.vertexShader).toContain('aWingChord');
    expect(mat.vertexShader).toContain('aFlapPhase');
    expect(mat.vertexShader).toContain('aGlideBlend');
    expect(mat.vertexShader).toContain('aBirdAlpha');
    expect(mat.vertexShader).toContain('0.85');
    expect(mat.fragmentShader).toContain('uVisualMode');
    expect(mat.fragmentShader).toContain('uTint');
    expect(mat.fragmentShader).toContain('uOpacity');
    expect(mat.fragmentShader).toContain('uVisibility');

    mat.dispose();
  });

  it('exposes Stage water clipping and dusk rim-tint uniforms on starling material', () => {
    const mat = createMurmurationMaterial();
    expect(mat.uniforms.uClipWaterY).toBeDefined();
    expect(mat.uniforms.uClipWaterY.value).toBeLessThan(-1000);
    expect(mat.uniforms.uStageTint).toBeDefined();
    expect(mat.uniforms.uStageTintStrength).toBeDefined();
    expect(mat.uniforms.uStageTintStrength.value).toBe(0.0);

    expect(mat.vertexShader).toContain('vWorldPos');
    expect(mat.fragmentShader).toContain('uClipWaterY');
    expect(mat.fragmentShader).toContain('uStageTint');
    expect(mat.fragmentShader).toContain('uStageTintStrength');
    mat.dispose();
  });
});

describe('stageShaders', () => {
  it('defines decoupled cloud, sky-band, and analytic water shaders with LUT/FBO sampling and 8-wake uniforms', () => {
    expect(CLOUD_FRAGMENT_SHADER).toContain('evalCloudDensity');
    expect(CLOUD_FRAGMENT_SHADER).toContain('uCloudCoverage');
    expect(CLOUD_FRAGMENT_SHADER).toContain('uMistDensity');

    expect(SKY_VERTEX_SHADER).toContain('vUv');
    expect(SKY_FRAGMENT_SHADER).toContain('uCloudMap');
    expect(SKY_FRAGMENT_SHADER).toContain('uLandscapeLut');
    expect(SKY_FRAGMENT_SHADER).toContain('uHorizonScreenY');
    expect(SKY_FRAGMENT_SHADER).toContain('uSkyHorizon');
    expect(SKY_FRAGMENT_SHADER).toContain('uCloudCoverage');

    expect(WATER_VERTEX_SHADER).toContain('uTextureMatrix');
    expect(WATER_VERTEX_SHADER).toContain('vReflCoord');
    expect(WATER_VERTEX_SHADER).toContain('vClipPos');
    expect(WATER_FRAGMENT_SHADER).toContain('uReflectionMap');
    expect(WATER_FRAGMENT_SHADER).toContain('uSkyMap');
    expect(WATER_FRAGMENT_SHADER).toContain('uHorizonScreenY');
    expect(WATER_FRAGMENT_SHADER).toContain('uActiveWakeCount');
    expect(WATER_FRAGMENT_SHADER).toContain('uWakes[8]');
    expect(WATER_FRAGMENT_SHADER).toContain('uBass');
    expect(WATER_FRAGMENT_SHADER).toContain('evalWaterGrad');
    expect(WATER_FRAGMENT_SHADER).toContain('uWaterCalmness');
    expect(WATER_FRAGMENT_SHADER).not.toContain('evalCloudDensity');
  });
});

describe('writeInstanceMatrices', () => {
  it('writes right-handed finite instance matrices including near-vertical and zero-velocity edge cases', () => {
    const count = 3;
    const pos = new Float32Array([
      10, 20, 30,
      -5, 2, 8,
      0, 0, 0,
    ]);
    const vel = new Float32Array([
      12, 3, -4,      // normal flight
      0.01, 25, 0.01, // near-vertical climb
      0, 0, 0,        // zero-velocity fallback
    ]);
    const bank = new Float32Array([0.65, -0.4, 0.0]);
    const seed = new Float32Array([0.0, 0.5, 1.0]);
    const out = new Float32Array(count * 16);

    writeInstanceMatrices(count, pos, vel, bank, seed, out);

    for (let i = 0; i < count; i++) {
      const m = i * 16;
      for (let k = 0; k < 16; k++) {
        expect(Number.isFinite(out[m + k])).toBe(true);
      }

      // Position in column 3
      expect(out[m + 12]).toBeCloseTo(pos[i * 3], 5);
      expect(out[m + 13]).toBeCloseTo(pos[i * 3 + 1], 5);
      expect(out[m + 14]).toBeCloseTo(pos[i * 3 + 2], 5);
      expect(out[m + 15]).toBe(1);

      // Basis columns should be orthogonal with equal scale and positive determinant
      const rLen = Math.hypot(out[m + 0], out[m + 1], out[m + 2]);
      const uLen = Math.hypot(out[m + 4], out[m + 5], out[m + 6]);
      const fLen = Math.hypot(out[m + 8], out[m + 9], out[m + 10]);
      const expectedScale = 0.85 + 0.25 * seed[i];

      expect(rLen).toBeCloseTo(expectedScale, 4);
      expect(uLen).toBeCloseTo(expectedScale, 4);
      expect(fLen).toBeCloseTo(expectedScale, 4);

      const dotRU = out[m + 0] * out[m + 4] + out[m + 1] * out[m + 5] + out[m + 2] * out[m + 6];
      const dotRF = out[m + 0] * out[m + 8] + out[m + 1] * out[m + 9] + out[m + 2] * out[m + 10];
      const dotUF = out[m + 4] * out[m + 8] + out[m + 5] * out[m + 9] + out[m + 6] * out[m + 10];
      expect(Math.abs(dotRU)).toBeLessThan(1e-4);
      expect(Math.abs(dotRF)).toBeLessThan(1e-4);
      expect(Math.abs(dotUF)).toBeLessThan(1e-4);

      const det =
        out[m + 0] * (out[m + 5] * out[m + 10] - out[m + 6] * out[m + 9]) -
        out[m + 4] * (out[m + 1] * out[m + 10] - out[m + 2] * out[m + 9]) +
        out[m + 8] * (out[m + 1] * out[m + 6] - out[m + 2] * out[m + 5]);
      expect(det).toBeGreaterThan(0);
    }

    // Custom birdScale multiplier scales basis vectors proportionally
    const scaledOut = new Float32Array(count * 16);
    writeInstanceMatrices(count, pos, vel, bank, seed, scaledOut, 0.42);
    for (let i = 0; i < count; i++) {
      const m = i * 16;
      const rLen = Math.hypot(scaledOut[m + 0], scaledOut[m + 1], scaledOut[m + 2]);
      expect(rLen).toBeCloseTo((0.85 + 0.25 * seed[i]) * 0.42, 4);
    }
  });
});
