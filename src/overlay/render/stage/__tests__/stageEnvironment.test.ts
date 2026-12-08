import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Y_WATER, Z_WATER_FAR } from '../stageConstants.ts';
import {
  computeHorizonScreenY,
  computeTextureMatrix,
  StageEnvironment,
  syncReflectionCamera,
} from '../stageEnvironment.ts';

describe('stageEnvironment math', () => {
  it('mirrors reflection camera across Y_WATER and matches aspect/fov', () => {
    const mainCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 600);
    mainCam.position.set(0, 2, 128);
    mainCam.lookAt(0, 0, 0);
    mainCam.updateMatrixWorld();

    const reflCam = new THREE.PerspectiveCamera(45, 1, 0.5, 600);
    syncReflectionCamera(mainCam, reflCam, Y_WATER);

    expect(reflCam.position.x).toBeCloseTo(0, 5);
    expect(reflCam.position.y).toBeCloseTo(2 * Y_WATER - 2, 5);
    expect(reflCam.position.z).toBeCloseTo(128, 5);
    expect(reflCam.aspect).toBeCloseTo(16 / 9, 5);
    expect(reflCam.fov).toBe(45);
  });

  it('projects a water-plane reflection point to the exact UV of the mirrored bird', () => {
    const mainCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 600);
    mainCam.position.set(0, 2, 128);
    mainCam.lookAt(0, 0, 0);
    mainCam.updateMatrixWorld();

    const reflCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 600);
    syncReflectionCamera(mainCam, reflCam, Y_WATER);

    const texMat = new THREE.Matrix4();
    computeTextureMatrix(reflCam, texMat);

    // Bird at B = (10, -2, 0). Mirrored image below water is B' = (10, 2 * Y_WATER - (-2), 0) = (10, -42, 0).
    // Intersect the MAIN camera's ray (mainCam -> B') with the water plane y = Y_WATER to test true optical reflection.
    const bird = new THREE.Vector3(10, -2, 0);
    const mirroredBird = new THREE.Vector3(bird.x, 2 * Y_WATER - bird.y, bird.z);
    const t = (Y_WATER - mainCam.position.y) / (mirroredBird.y - mainCam.position.y);
    const waterPoint = new THREE.Vector3().lerpVectors(mainCam.position, mirroredBird, t);
    expect(waterPoint.y).toBeCloseTo(Y_WATER, 5);

    // Expected UV of bird as rendered by reflCam
    const birdNdc = bird.clone().project(reflCam);
    const expectedU = birdNdc.x * 0.5 + 0.5;
    const expectedV = birdNdc.y * 0.5 + 0.5;

    // Projective UV of waterPoint via textureMatrix
    const p4 = new THREE.Vector4(waterPoint.x, waterPoint.y, waterPoint.z, 1.0).applyMatrix4(texMat);
    const actualU = p4.x / p4.w;
    const actualV = p4.y / p4.w;

    expect(actualU).toBeCloseTo(expectedU, 5);
    expect(actualV).toBeCloseTo(expectedV, 5);
  });

  it('computes dynamic uHorizonScreenY cleanly inside (0.05, 0.95) matching water far edge', () => {
    const mainCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 600);
    mainCam.position.set(0, 2, 128);
    mainCam.lookAt(0, 0, 0);
    mainCam.updateMatrixWorld();

    const scratch = new THREE.Vector3();
    const horizonY = computeHorizonScreenY(mainCam, Y_WATER, Z_WATER_FAR, scratch);
    expect(horizonY).toBeGreaterThan(0.3);
    expect(horizonY).toBeLessThan(0.5);

    // Narrower FOV shifts horizon downward in screen space
    mainCam.fov = 30;
    mainCam.updateProjectionMatrix();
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
});
