import type { AudioFrame, StageTheme } from '../../../shared/types.ts';
import type { FlockSimulation } from '../../sim/flock.ts';
import {
  compileProgram,
  getUniformLocations,
  GlRenderTarget,
  mat4Identity,
  mat4Multiply,
  PerspectiveCam,
  projectWorldPoint,
  type Vec3,
} from '../gl.ts';
import type { MurmurationUniforms } from '../shaders.ts';
import { bakeLandscapeLut, LANDSCAPE_LUT_WIDTH } from './landscapeLut.ts';
import { Y_WATER, Z_WATER_FAR, Z_WATER_NEAR } from './stageConstants.ts';
import {
  CLOUD_FRAGMENT_SHADER,
  SKY_FRAGMENT_SHADER,
  SKY_VERTEX_SHADER,
  WATER_FRAGMENT_SHADER,
  WATER_VERTEX_SHADER,
} from './stageShaders.ts';
import { getStageTheme, type StageThemePalette } from './stageThemes.ts';
import { ForegroundFoliage } from './foregroundFoliage.ts';
import { WakeTracker } from './wakeTracker.ts';

// Column-major bias matrix mapping NDC [-1, 1] -> UV [0, 1]
const BIAS_MATRIX = new Float32Array([
  0.5, 0.0, 0.0, 0.0,
  0.0, 0.5, 0.0, 0.0,
  0.0, 0.0, 0.5, 0.0,
  0.5, 0.5, 0.5, 1.0,
]);

const WATER_WIDTH = 900.0; // Covers ultrawide 32:9 frustums cleanly

const SKY_VERT_PREFIX = `precision highp float;
attribute vec3 position;
attribute vec2 uv;
`;
const SKY_FRAG_PREFIX = `precision highp float;
`;

const WATER_VERT_PREFIX = `precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
`;
const WATER_FRAG_PREFIX = `precision highp float;
uniform vec3 cameraPosition;
`;

const CLOUD_UNIFORMS = [
  'uTime',
  'uAspect',
  'uSunX',
  'uSunElevation',
  'uCloudCoverage',
  'uMistDensity',
  'uLandscapeSeed',
] as const;

const SKY_UNIFORMS = [
  'uCloudMap',
  'uLandscapeLut',
  'uTime',
  'uAspect',
  'uHorizonScreenY',
  'uAudioEnergy',
  'uBass',
  'uSkyZenith',
  'uSkyUpper',
  'uSkyMid',
  'uSkyHorizon',
  'uSunGlow',
  'uTreelineColor',
  'uSunX',
  'uSunElevation',
  'uCloudCoverage',
  'uMistDensity',
  'uStarVisibility',
  'uMoonPresence',
  'uLandscapeSeed',
] as const;

const WATER_UNIFORMS = [
  'modelMatrix',
  'viewMatrix',
  'projectionMatrix',
  'cameraPosition',
  'uTextureMatrix',
  'uReflectionMap',
  'uSkyMap',
  'uTime',
  'uAspect',
  'uHorizonScreenY',
  'uBass',
  'uAudioEnergy',
  'uSkyHorizon',
  'uSunGlow',
  'uWaterTint',
  'uWaterDeep',
  'uSunX',
  'uSunElevation',
  'uMistDensity',
  'uMoonPresence',
  'uWaterCalmness',
  'uLandscapeSeed',
  'uActiveWakeCount',
  'uWakes',
] as const;

export function syncReflectionCamera(
  mainCam: PerspectiveCam,
  reflCam: PerspectiveCam,
  waterY = Y_WATER,
): void {
  reflCam.setPosition(mainCam.position.x, 2 * waterY - mainCam.position.y, mainCam.position.z);
  reflCam.up.x = 0;
  reflCam.up.y = 1;
  reflCam.up.z = 0;
  reflCam.lookAt(0, 2 * waterY, 0);
  if (
    reflCam.aspect !== mainCam.aspect ||
    reflCam.fov !== mainCam.fov ||
    reflCam.near !== mainCam.near ||
    reflCam.far !== mainCam.far
  ) {
    reflCam.aspect = mainCam.aspect;
    reflCam.fov = mainCam.fov;
    reflCam.near = mainCam.near;
    reflCam.far = mainCam.far;
    reflCam.updateProjection();
  }
}

export function computeTextureMatrix(
  reflCam: PerspectiveCam,
  outMatrix: Float32Array,
): Float32Array {
  mat4Multiply(BIAS_MATRIX, reflCam.projectionMatrix, outMatrix);
  mat4Multiply(outMatrix, reflCam.viewMatrix, outMatrix);
  return outMatrix;
}

export function computeHorizonScreenY(
  mainCam: PerspectiveCam,
  waterY: number,
  waterFarZ: number,
  scratch: Vec3,
): number {
  projectWorldPoint(0, waterY, waterFarZ, mainCam.viewMatrix, mainCam.projectionMatrix, scratch);
  const screenY = scratch.y * 0.5 + 0.5;
  return Math.min(0.95, Math.max(0.05, screenY));
}

export class StageEnvironment {
  private readonly foliage = new ForegroundFoliage();
  private readonly reflCamera = new PerspectiveCam(45, 16 / 9, 0.5, 600);
  private readonly textureMatrix = mat4Identity();
  private readonly waterModelMatrix = mat4Identity();
  private readonly horizonScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly wakeTracker = new WakeTracker();
  private readonly landscapeData = new Float32Array(LANDSCAPE_LUT_WIDTH * 4);

  private gl: WebGL2RenderingContext | null = null;
  private reflectionTarget: GlRenderTarget | null = null;
  private skyTarget: GlRenderTarget | null = null;
  private cloudTarget: GlRenderTarget | null = null;
  private landscapeTex: WebGLTexture | null = null;

  private cloudProgram: WebGLProgram | null = null;
  private cloudLocs: Record<string, WebGLUniformLocation | null> = {};
  private cloudVao: WebGLVertexArrayObject | null = null;

  private skyProgram: WebGLProgram | null = null;
  private skyLocs: Record<string, WebGLUniformLocation | null> = {};
  private skyVao: WebGLVertexArrayObject | null = null;
  private skyBuf: WebGLBuffer | null = null;

  private waterProgram: WebGLProgram | null = null;
  private waterLocs: Record<string, WebGLUniformLocation | null> = {};
  private waterVao: WebGLVertexArrayObject | null = null;
  private waterBuf: WebGLBuffer | null = null;

  private active = false;
  private theme: StageThemePalette = getStageTheme('dusk-marsh');
  private desiredWidth = 1;
  private desiredHeight = 1;
  private landscapeDirty = true;
  private lastLandscapeAspect = -1;
  private cloudDirty = true;
  private cloudFrameCounter = 0;

  constructor() {
    this.waterModelMatrix[13] = Y_WATER;
    this.waterModelMatrix[14] = (Z_WATER_NEAR + Z_WATER_FAR) * 0.5;
    this.foliage.applyTheme(this.theme);
  }

  public isActive(): boolean {
    return this.active;
  }

  public activate(width: number, height: number): void {
    this.active = true;
    this.desiredWidth = Math.max(1, width);
    this.desiredHeight = Math.max(1, height);
    this.landscapeDirty = true;
    this.cloudDirty = true;
    if (this.gl) {
      this.ensureRenderTargets(this.gl, this.desiredWidth, this.desiredHeight, 0.4);
    }
  }

  public deactivate(): void {
    this.active = false;
    this.wakeTracker.reset();
    this.disposeGlResources();
  }

  public setTheme(themeId: StageTheme): void {
    this.setPalette(getStageTheme(themeId));
  }

  /** Applies a resolved palette (built-in or a generated Random roll). */
  public setPalette(palette: StageThemePalette): void {
    this.theme = palette;
    this.landscapeDirty = true;
    this.cloudDirty = true;
    this.foliage.applyTheme(palette);
  }

  public getTheme(): StageThemePalette {
    return this.theme;
  }

  public resize(width: number, height: number): void {
    this.desiredWidth = Math.max(1, width);
    this.desiredHeight = Math.max(1, height);
    this.landscapeDirty = true;
    this.cloudDirty = true;
    if (!this.active || !this.gl) return;
    this.ensureRenderTargets(this.gl, this.desiredWidth, this.desiredHeight, 0.4);
  }

  private ensureRenderTargets(
    gl: WebGL2RenderingContext,
    width: number,
    height: number,
    horizonScreenY: number,
  ): number {
    const rw = Math.max(1, Math.floor(width * 0.5));
    const rh = Math.max(1, Math.floor(height * 0.5));
    if (!this.reflectionTarget || this.reflectionTarget.width !== rw || this.reflectionTarget.height !== rh) {
      this.reflectionTarget?.dispose(gl);
      this.reflectionTarget = new GlRenderTarget(gl, rw, rh, true);
    }

    // 1px overlap below horizonScreenY guarantees zero seam at the water far edge
    const horizonPx = Math.max(0, Math.min(height - 1, Math.floor(horizonScreenY * height) - 1));
    const skyW = Math.max(1, width);
    const skyH = Math.max(1, height - horizonPx);
    if (!this.skyTarget || this.skyTarget.width !== skyW || this.skyTarget.height !== skyH) {
      this.skyTarget?.dispose(gl);
      this.skyTarget = new GlRenderTarget(gl, skyW, skyH, false);
    }

    const cloudW = Math.max(128, Math.round(skyW * 0.25));
    const cloudH = Math.max(64, Math.round(skyH * 0.25));
    if (!this.cloudTarget || this.cloudTarget.width !== cloudW || this.cloudTarget.height !== cloudH) {
      this.cloudTarget?.dispose(gl);
      this.cloudTarget = new GlRenderTarget(gl, cloudW, cloudH, false);
      this.cloudDirty = true;
    }

    return horizonPx;
  }

  private ensureLandscapeLut(gl: WebGL2RenderingContext, aspect: number): void {
    if (!this.landscapeTex) return;
    if (!this.landscapeDirty && Math.abs(aspect - this.lastLandscapeAspect) <= 1e-4) {
      return;
    }
    bakeLandscapeLut(this.theme, aspect, this.landscapeData, LANDSCAPE_LUT_WIDTH);
    gl.bindTexture(gl.TEXTURE_2D, this.landscapeTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      LANDSCAPE_LUT_WIDTH,
      1,
      0,
      gl.RGBA,
      gl.FLOAT,
      this.landscapeData,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.landscapeDirty = false;
    this.lastLandscapeAspect = aspect;
  }

  private ensureGl(gl: WebGL2RenderingContext): void {
    if (this.skyProgram && this.gl === gl) return;
    this.gl = gl;

    // Shared fullscreen quad buffer (pos.xyz, uv.xy) for Cloud & Sky passes
    const skyVerts = new Float32Array([
      -1, -1, 0, 0, 0,
       1, -1, 0, 1, 0,
      -1,  1, 0, 0, 1,
       1,  1, 0, 1, 1,
    ]);
    this.skyBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skyBuf);
    gl.bufferData(gl.ARRAY_BUFFER, skyVerts, gl.STATIC_DRAW);

    const bindQuadVao = (program: WebGLProgram): WebGLVertexArrayObject | null => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.skyBuf);
      const posLoc = gl.getAttribLocation(program, 'position');
      if (posLoc >= 0) {
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 20, 0);
      }
      const uvLoc = gl.getAttribLocation(program, 'uv');
      if (uvLoc >= 0) {
        gl.enableVertexAttribArray(uvLoc);
        gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 20, 12);
      }
      return vao;
    };

    // 1a. Quarter-res Cloud & Horizon Mist program
    this.cloudProgram = compileProgram(
      gl,
      SKY_VERTEX_SHADER,
      CLOUD_FRAGMENT_SHADER,
      SKY_VERT_PREFIX,
      SKY_FRAG_PREFIX,
    );
    this.cloudLocs = getUniformLocations(gl, this.cloudProgram, CLOUD_UNIFORMS);
    this.cloudVao = bindQuadVao(this.cloudProgram);

    // 1b. Sky-band program
    this.skyProgram = compileProgram(
      gl,
      SKY_VERTEX_SHADER,
      SKY_FRAGMENT_SHADER,
      SKY_VERT_PREFIX,
      SKY_FRAG_PREFIX,
    );
    this.skyLocs = getUniformLocations(gl, this.skyProgram, SKY_UNIFORMS);
    this.skyVao = bindQuadVao(this.skyProgram);

    // 1c. Pre-baked 1D landscape height LUT (2048 x 1 RGBA16F)
    this.landscapeTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.landscapeTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.landscapeDirty = true;
    this.cloudDirty = true;

    // 2. Water horizontal plane rotated -PI/2 around X (matches PlaneGeometry.rotateX(-PI/2))
    this.waterProgram = compileProgram(
      gl,
      WATER_VERTEX_SHADER,
      WATER_FRAGMENT_SHADER,
      WATER_VERT_PREFIX,
      WATER_FRAG_PREFIX,
    );
    this.waterLocs = getUniformLocations(gl, this.waterProgram, WATER_UNIFORMS);

    const halfW = WATER_WIDTH * 0.5;
    const halfD = (Z_WATER_NEAR - Z_WATER_FAR) * 0.5;
    const waterVerts = new Float32Array([
      -halfW, 0,  halfD, 0, 0,
       halfW, 0,  halfD, 1, 0,
      -halfW, 0, -halfD, 0, 1,
       halfW, 0, -halfD, 1, 1,
    ]);
    this.waterVao = gl.createVertexArray();
    gl.bindVertexArray(this.waterVao);
    this.waterBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.waterBuf);
    gl.bufferData(gl.ARRAY_BUFFER, waterVerts, gl.STATIC_DRAW);
    const wPos = gl.getAttribLocation(this.waterProgram, 'position');
    if (wPos >= 0) {
      gl.enableVertexAttribArray(wPos);
      gl.vertexAttribPointer(wPos, 3, gl.FLOAT, false, 20, 0);
    }
    const wUv = gl.getAttribLocation(this.waterProgram, 'uv');
    if (wUv >= 0) {
      gl.enableVertexAttribArray(wUv);
      gl.vertexAttribPointer(wUv, 2, gl.FLOAT, false, 20, 12);
    }
    gl.bindVertexArray(null);
  }

  public renderStage(
    gl: WebGL2RenderingContext,
    viewportW: number,
    viewportH: number,
    mainCam: PerspectiveCam,
    drawFlock: (cam: PerspectiveCam, forceCompact?: boolean) => void,
    activeCount: number,
    flockUniforms: MurmurationUniforms,
    sim: FlockSimulation,
    audio: AudioFrame,
    dt: number,
    elapsedSec: number,
    stepWakes: boolean,
  ): void {
    this.ensureGl(gl);

    const horizonScreenY = computeHorizonScreenY(mainCam, Y_WATER, Z_WATER_FAR, this.horizonScratch);
    const horizonPx = this.ensureRenderTargets(gl, viewportW, viewportH, horizonScreenY);
    this.ensureLandscapeLut(gl, mainCam.aspect);

    const bass = audio.isSilent ? 0 : audio.bass;
    const energy = audio.isSilent ? 0 : audio.energy;

    if (stepWakes) {
      this.wakeTracker.update(dt, sim.visibilityAlpha > 0.01 ? activeCount : 0, sim.pos);
    }

    syncReflectionCamera(mainCam, this.reflCamera, Y_WATER);
    computeTextureMatrix(this.reflCamera, this.textureMatrix);

    this.foliage.update(elapsedSec, mainCam.aspect, bass, energy);

    const p = this.theme;
    const rim = p.starlingRimTint;
    flockUniforms.uStageTint.value[0] = rim[0];
    flockUniforms.uStageTint.value[1] = rim[1];
    flockUniforms.uStageTint.value[2] = rim[2];
    flockUniforms.uStageTintStrength.value = 0.28;

    const showFlock = activeCount > 0 && sim.visibilityAlpha > 0.001;
    const reflRt = this.reflectionTarget!;
    const skyRt = this.skyTarget!;
    const cloudRt = this.cloudTarget!;

    // Pass 1: Planar bird reflection into half-res transparent render target (always compact mesh)
    gl.bindFramebuffer(gl.FRAMEBUFFER, reflRt.fbo);
    gl.viewport(0, 0, reflRt.width, reflRt.height);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (showFlock) {
      flockUniforms.uClipWaterY.value = Y_WATER;
      drawFlock(this.reflCamera, true);
      flockUniforms.uClipWaterY.value = -9999.0;
    }

    // Pass 2a: Quarter-res Cloud & Horizon Mist FBO (updated at 30 Hz or on theme/resize/static)
    const shouldUpdateClouds = this.cloudDirty || !stepWakes || (this.cloudFrameCounter & 1) === 0;
    if (stepWakes) {
      this.cloudFrameCounter = (this.cloudFrameCounter + 1) | 0;
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    if (shouldUpdateClouds) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, cloudRt.fbo);
      gl.viewport(0, 0, cloudRt.width, cloudRt.height);
      gl.useProgram(this.cloudProgram);
      const cl = this.cloudLocs;
      gl.uniform1f(cl.uTime, elapsedSec);
      gl.uniform1f(cl.uAspect, mainCam.aspect);
      gl.uniform1f(cl.uSunX, p.sunX);
      gl.uniform1f(cl.uSunElevation, p.sunElevation);
      gl.uniform1f(cl.uCloudCoverage, p.cloudCoverage);
      gl.uniform1f(cl.uMistDensity, p.mistDensity);
      gl.uniform1f(cl.uLandscapeSeed, p.landscapeSeed);
      gl.bindVertexArray(this.cloudVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.cloudDirty = false;
    }

    // Pass 2b: Sky & Distant Landscape into sky-band FBO (zero below-horizon pixels shaded)
    gl.bindFramebuffer(gl.FRAMEBUFFER, skyRt.fbo);
    gl.viewport(0, 0, skyRt.width, skyRt.height);
    gl.useProgram(this.skyProgram);
    const sl = this.skyLocs;
    gl.uniform1f(sl.uTime, elapsedSec);
    gl.uniform1f(sl.uAspect, mainCam.aspect);
    gl.uniform1f(sl.uHorizonScreenY, horizonScreenY);
    gl.uniform1f(sl.uAudioEnergy, energy);
    gl.uniform1f(sl.uBass, bass);
    gl.uniform3f(sl.uSkyZenith, p.skyZenith[0], p.skyZenith[1], p.skyZenith[2]);
    gl.uniform3f(sl.uSkyUpper, p.skyUpper[0], p.skyUpper[1], p.skyUpper[2]);
    gl.uniform3f(sl.uSkyMid, p.skyMid[0], p.skyMid[1], p.skyMid[2]);
    gl.uniform3f(sl.uSkyHorizon, p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2]);
    gl.uniform3f(sl.uSunGlow, p.sunGlow[0], p.sunGlow[1], p.sunGlow[2]);
    gl.uniform3f(sl.uTreelineColor, p.treelineColor[0], p.treelineColor[1], p.treelineColor[2]);
    gl.uniform1f(sl.uSunX, p.sunX);
    gl.uniform1f(sl.uSunElevation, p.sunElevation);
    gl.uniform1f(sl.uCloudCoverage, p.cloudCoverage);
    gl.uniform1f(sl.uMistDensity, p.mistDensity);
    gl.uniform1f(sl.uStarVisibility, p.starVisibility);
    gl.uniform1f(sl.uMoonPresence, p.moonPresence);
    gl.uniform1f(sl.uLandscapeSeed, p.landscapeSeed);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, cloudRt.texture);
    gl.uniform1i(sl.uCloudMap, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.landscapeTex);
    gl.uniform1i(sl.uLandscapeLut, 1);

    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Clear main framebuffer depth (and color), then hardware-blit sky band to top [horizonPx, viewportH]
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, viewportW, viewportH);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, skyRt.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(
      0,
      0,
      skyRt.width,
      skyRt.height,
      0,
      horizonPx,
      viewportW,
      viewportH,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // Pass 3: Reflective Water Surface (samples skyRt directly, analytic wave gradients)
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(this.waterProgram);
    const wl = this.waterLocs;
    gl.uniformMatrix4fv(wl.modelMatrix, false, this.waterModelMatrix);
    gl.uniformMatrix4fv(wl.viewMatrix, false, mainCam.viewMatrix);
    gl.uniformMatrix4fv(wl.projectionMatrix, false, mainCam.projectionMatrix);
    gl.uniform3f(wl.cameraPosition, mainCam.position.x, mainCam.position.y, mainCam.position.z);
    gl.uniformMatrix4fv(wl.uTextureMatrix, false, this.textureMatrix);
    gl.uniform1f(wl.uTime, elapsedSec);
    gl.uniform1f(wl.uAspect, mainCam.aspect);
    gl.uniform1f(wl.uHorizonScreenY, horizonScreenY);
    gl.uniform1f(wl.uBass, bass);
    gl.uniform1f(wl.uAudioEnergy, energy);
    gl.uniform3f(wl.uSkyHorizon, p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2]);
    gl.uniform3f(wl.uSunGlow, p.sunGlow[0], p.sunGlow[1], p.sunGlow[2]);
    gl.uniform3f(wl.uWaterTint, p.waterTint[0], p.waterTint[1], p.waterTint[2]);
    gl.uniform3f(wl.uWaterDeep, p.waterDeep[0], p.waterDeep[1], p.waterDeep[2]);
    gl.uniform1f(wl.uSunX, p.sunX);
    gl.uniform1f(wl.uSunElevation, p.sunElevation);
    gl.uniform1f(wl.uMistDensity, p.mistDensity);
    gl.uniform1f(wl.uMoonPresence, p.moonPresence);
    gl.uniform1f(wl.uWaterCalmness, p.waterCalmness);
    gl.uniform1f(wl.uLandscapeSeed, p.landscapeSeed);
    gl.uniform1i(wl.uActiveWakeCount, this.wakeTracker.activeCount);
    gl.uniform4fv(wl.uWakes, this.wakeTracker.data);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, reflRt.texture);
    gl.uniform1i(wl.uReflectionMap, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, skyRt.texture);
    gl.uniform1i(wl.uSkyMap, 1);

    gl.bindVertexArray(this.waterVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Pass 4: Main 3D Flock on top
    if (showFlock) {
      drawFlock(mainCam, false);
    }

    // Pass 5: Foreground 3D botanical reed/cattail silhouettes & dusk motes
    this.foliage.render(gl);

    gl.bindVertexArray(null);
  }

  private disposeGlResources(): void {
    const gl = this.gl;
    if (gl) {
      this.reflectionTarget?.dispose(gl);
      this.skyTarget?.dispose(gl);
      this.cloudTarget?.dispose(gl);
      if (this.landscapeTex) gl.deleteTexture(this.landscapeTex);
      if (this.cloudProgram) gl.deleteProgram(this.cloudProgram);
      if (this.cloudVao) gl.deleteVertexArray(this.cloudVao);
      if (this.skyProgram) gl.deleteProgram(this.skyProgram);
      if (this.skyVao) gl.deleteVertexArray(this.skyVao);
      if (this.skyBuf) gl.deleteBuffer(this.skyBuf);
      if (this.waterProgram) gl.deleteProgram(this.waterProgram);
      if (this.waterVao) gl.deleteVertexArray(this.waterVao);
      if (this.waterBuf) gl.deleteBuffer(this.waterBuf);
    }
    this.reflectionTarget = null;
    this.skyTarget = null;
    this.cloudTarget = null;
    this.landscapeTex = null;
    this.cloudProgram = null;
    this.cloudVao = null;
    this.skyProgram = null;
    this.waterProgram = null;
    this.skyVao = null;
    this.waterVao = null;
    this.skyBuf = null;
    this.waterBuf = null;
    this.gl = null;
    this.landscapeDirty = true;
    this.lastLandscapeAspect = -1;
    this.cloudDirty = true;
    this.foliage.dispose();
  }

  public dispose(): void {
    this.deactivate();
  }
}
