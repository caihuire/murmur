import { describe, expect, it } from 'vitest';
import { mat4Identity, PerspectiveCam, projectWorldPoint } from '../../gl.ts';
import { Y_WATER, Z_WATER_FAR } from '../stageConstants.ts';
import { bakeLandscapeLut, LANDSCAPE_LUT_WIDTH } from '../landscapeLut.ts';
import { getStageTheme } from '../stageThemes.ts';
import {
  computeHorizonScreenY,
  computeTextureMatrix,
  StageEnvironment,
  syncReflectionCamera,
} from '../stageEnvironment.ts';

describe('stageEnvironment math', () => {
  it('mirrors reflection camera across Y_WATER and matches aspect/fov', () => {
    const mainCam = new PerspectiveCam(45, 16 / 9, 0.5, 600);
    mainCam.setPosition(0, 2, 128);
    mainCam.lookAt(0, 0, 0);

    const reflCam = new PerspectiveCam(45, 1, 0.5, 600);
    syncReflectionCamera(mainCam, reflCam, Y_WATER);

    expect(reflCam.position.x).toBeCloseTo(0, 5);
    expect(reflCam.position.y).toBeCloseTo(2 * Y_WATER - 2, 5);
    expect(reflCam.position.z).toBeCloseTo(128, 5);
    expect(reflCam.aspect).toBeCloseTo(16 / 9, 5);
    expect(reflCam.fov).toBe(45);
  });

  it('projects a water-plane reflection point to the exact UV of the mirrored bird', () => {
    const mainCam = new PerspectiveCam(45, 16 / 9, 0.5, 600);
    mainCam.setPosition(0, 2, 128);
    mainCam.lookAt(0, 0, 0);

    const reflCam = new PerspectiveCam(45, 16 / 9, 0.5, 600);
    syncReflectionCamera(mainCam, reflCam, Y_WATER);

    const texMat = mat4Identity();
    computeTextureMatrix(reflCam, texMat);

    // Bird at B = (10, -2, 0). Mirrored image below water is B' = (10, 2 * Y_WATER - (-2), 0).
    // Intersect the MAIN camera's ray (mainCam -> B') with y = Y_WATER to test true optical reflection.
    const birdX = 10;
    const birdY = -2;
    const birdZ = 0;
    const mirroredY = 2 * Y_WATER - birdY;
    const t = (Y_WATER - mainCam.position.y) / (mirroredY - mainCam.position.y);
    const wx = mainCam.position.x + (birdX - mainCam.position.x) * t;
    const wy = mainCam.position.y + (mirroredY - mainCam.position.y) * t;
    const wz = mainCam.position.z + (birdZ - mainCam.position.z) * t;
    expect(wy).toBeCloseTo(Y_WATER, 5);

    // Expected UV of bird as rendered by reflCam
    const birdNdc = projectWorldPoint(
      birdX,
      birdY,
      birdZ,
      reflCam.viewMatrix,
      reflCam.projectionMatrix,
      { x: 0, y: 0, z: 0 },
    );
    const expectedU = birdNdc.x * 0.5 + 0.5;
    const expectedV = birdNdc.y * 0.5 + 0.5;

    // Projective UV of waterPoint via textureMatrix
    const px = texMat[0] * wx + texMat[4] * wy + texMat[8] * wz + texMat[12];
    const py = texMat[1] * wx + texMat[5] * wy + texMat[9] * wz + texMat[13];
    const pw = texMat[3] * wx + texMat[7] * wy + texMat[11] * wz + texMat[15];
    const actualU = px / pw;
    const actualV = py / pw;

    expect(actualU).toBeCloseTo(expectedU, 5);
    expect(actualV).toBeCloseTo(expectedV, 5);
  });

  it('computes dynamic uHorizonScreenY cleanly inside (0.05, 0.95) matching water far edge', () => {
    const mainCam = new PerspectiveCam(45, 16 / 9, 0.5, 600);
    mainCam.setPosition(0, 2, 128);
    mainCam.lookAt(0, 0, 0);

    const scratch = { x: 0, y: 0, z: 0 };
    const horizonY = computeHorizonScreenY(mainCam, Y_WATER, Z_WATER_FAR, scratch);
    expect(horizonY).toBeGreaterThan(0.3);
    expect(horizonY).toBeLessThan(0.5);

    // Narrower FOV shifts horizon downward in screen space
    mainCam.fov = 30;
    mainCam.updateProjection();
    const narrowHorizonY = computeHorizonScreenY(mainCam, Y_WATER, Z_WATER_FAR, scratch);
    expect(narrowHorizonY).toBeLessThan(horizonY);
  });

  it('activates lazily, switches themes, and disposes cleanly on deactivate()', () => {
    const env = new StageEnvironment();
    expect(env.isActive()).toBe(false);
    expect(env.getTheme().id).toBe('dusk-marsh');

    env.activate(1920, 1080);
    expect(env.isActive()).toBe(true);

    env.setTheme('twilight-lake');
    expect(env.getTheme().id).toBe('twilight-lake');

    env.deactivate();
    expect(env.isActive()).toBe(false);
    env.dispose();
  });

  it('pre-bakes finite, non-negative 1D landscape LUT profiles for deciduous and conifer themes', () => {
    const out = new Float32Array(LANDSCAPE_LUT_WIDTH * 4);
    for (const themeId of ['dusk-marsh', 'twilight-lake', 'golden-estuary'] as const) {
      const palette = getStageTheme(themeId);
      bakeLandscapeLut(palette, 16 / 9, out, LANDSCAPE_LUT_WIDTH);
      let maxFar = 0;
      let maxMid = 0;
      let maxSpit = 0;
      for (let i = 0; i < LANDSCAPE_LUT_WIDTH; i++) {
        const o = i * 4;
        const farH = out[o];
        const midH = out[o + 1];
        const spitH = out[o + 2];
        expect(Number.isFinite(farH)).toBe(true);
        expect(Number.isFinite(midH)).toBe(true);
        expect(Number.isFinite(spitH)).toBe(true);
        expect(farH).toBeGreaterThanOrEqual(0);
        expect(midH).toBeGreaterThanOrEqual(0);
        expect(spitH).toBeGreaterThanOrEqual(0);
        expect(farH).toBeLessThan(0.5);
        expect(midH).toBeLessThan(0.5);
        if (farH > maxFar) maxFar = farH;
        if (midH > maxMid) maxMid = midH;
        if (spitH > maxSpit) maxSpit = spitH;
      }
      expect(maxFar).toBeGreaterThan(0.02);
      expect(maxMid).toBeGreaterThan(0.02);
      expect(maxSpit).toBeGreaterThan(0.005);
    }
  });
});
