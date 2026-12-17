import { type AppConfig, type AudioFrame, DEFAULT_CONFIG } from '../../shared/types.ts';
import type { FlockSimulation } from '../sim/flock.ts';
import {
  compileProgram,
  getUniformLocations,
  mat4Identity,
  type MeshGeometry,
  PerspectiveCam,
} from './gl.ts';
import {
  createCompactStarlingGeometry,
  createStarlingGeometry,
} from './starlingGeometry.ts';
import { createMurmurationMaterial, type MurmurationUniforms } from './shaders.ts';
import { StageEnvironment } from './stage/stageEnvironment.ts';
import { StageThemeSelector } from './stage/stageThemes.ts';

export const MAX_BIRDS = 12000;

const FLOCK_VERT_PREFIX = `precision highp float;
#define USE_INSTANCING
attribute vec3 position;
attribute vec3 normal;
attribute mat4 instanceMatrix;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
`;

const FLOCK_FRAG_PREFIX = `precision highp float;
`;

const FLOCK_UNIFORMS = [
  'modelMatrix',
  'viewMatrix',
  'projectionMatrix',
  'cameraPosition',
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
  'uClipWaterY',
  'uStageTint',
  'uStageTintStrength',
] as const;

interface FlockVaoBundle {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  indexCount: number;
}

/**
 * Writes column-major 4x4 instance matrices directly into `outMatrices`
 * aligned to bird velocity and rolled by banking angle, with zero heap allocations.
 */
export function writeInstanceMatrices(
  count: number,
  pos: Float32Array,
  vel: Float32Array,
  bank: Float32Array,
  seed: Float32Array,
  outMatrices: Float32Array,
  scaleMultiplier = 1.0,
): void {
  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const m16 = i * 16;

    let fx = vel[i3];
    let fy = vel[i3 + 1];
    let fz = vel[i3 + 2];
    const fLenSq = fx * fx + fy * fy + fz * fz;

    if (fLenSq > 1e-8) {
      const invLen = 1.0 / Math.sqrt(fLenSq);
      fx *= invLen;
      fy *= invLen;
      fz *= invLen;
    } else {
      fx = 0.0;
      fy = 0.0;
      fz = 1.0;
    }

    // Reference up vector (fallback to +X during near-vertical climbs/dives)
    let refX = 0.0;
    let refY = 1.0;
    let refZ = 0.0;
    if (Math.abs(fy) > 0.985) {
      refX = 1.0;
      refY = 0.0;
      refZ = 0.0;
    }

    // R0 = normalize(cross(ref, F))
    let rx0 = refY * fz - refZ * fy;
    let ry0 = refZ * fx - refX * fz;
    let rz0 = refX * fy - refY * fx;
    const rLen = Math.sqrt(rx0 * rx0 + ry0 * ry0 + rz0 * rz0);
    if (rLen > 1e-6) {
      const invR = 1.0 / rLen;
      rx0 *= invR;
      ry0 *= invR;
      rz0 *= invR;
    } else {
      rx0 = 1.0;
      ry0 = 0.0;
      rz0 = 0.0;
    }

    // U0 = cross(F, R0)
    const ux0 = fy * rz0 - fz * ry0;
    const uy0 = fz * rx0 - fx * rz0;
    const uz0 = fx * ry0 - fy * rx0;

    // Roll around forward axis F by bank[i]
    const b = bank[i];
    const cb = Math.cos(b);
    const sb = Math.sin(b);

    const rx = rx0 * cb + ux0 * sb;
    const ry = ry0 * cb + uy0 * sb;
    const rz = rz0 * cb + uz0 * sb;

    const ux = ux0 * cb - rx0 * sb;
    const uy = uy0 * cb - ry0 * sb;
    const uz = uz0 * cb - rz0 * sb;

    const scale = (0.85 + 0.25 * seed[i]) * scaleMultiplier;

    outMatrices[m16 + 0] = rx * scale;
    outMatrices[m16 + 1] = ry * scale;
    outMatrices[m16 + 2] = rz * scale;
    outMatrices[m16 + 3] = 0.0;

    outMatrices[m16 + 4] = ux * scale;
    outMatrices[m16 + 5] = uy * scale;
    outMatrices[m16 + 6] = uz * scale;
    outMatrices[m16 + 7] = 0.0;

    outMatrices[m16 + 8] = fx * scale;
    outMatrices[m16 + 9] = fy * scale;
    outMatrices[m16 + 10] = fz * scale;
    outMatrices[m16 + 11] = 0.0;

    outMatrices[m16 + 12] = pos[i3];
    outMatrices[m16 + 13] = pos[i3 + 1];
    outMatrices[m16 + 14] = pos[i3 + 2];
    outMatrices[m16 + 15] = 1.0;
  }
}

export class MurmurationRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly camera: PerspectiveCam;
  private readonly identityMat = mat4Identity();

  private readonly program: WebGLProgram;
  private readonly locs: Record<string, WebGLUniformLocation | null>;
  private readonly uniforms: MurmurationUniforms;
  private readonly detailedBundle: FlockVaoBundle;
  private readonly compactBundle: FlockVaoBundle;
  private activeBundle: FlockVaoBundle;

  private readonly matrixBuf: WebGLBuffer;
  private readonly flapBuf: WebGLBuffer;
  private readonly glideBuf: WebGLBuffer;
  private readonly alphaBuf: WebGLBuffer;
  private readonly bandBuf: WebGLBuffer;
  private readonly seedBuf: WebGLBuffer;

  private readonly instanceMatrices = new Float32Array(MAX_BIRDS * 16);
  private readonly flapArray = new Float32Array(MAX_BIRDS);
  private readonly glideArray = new Float32Array(MAX_BIRDS);
  private readonly birdAlphaArray = new Float32Array(MAX_BIRDS).fill(1.0);
  private readonly bandArray = new Float32Array(MAX_BIRDS);
  private readonly seedArray = new Float32Array(MAX_BIRDS);

  private readonly stageEnv = new StageEnvironment();
  private readonly themeSelector = new StageThemeSelector();

  private config: AppConfig;
  private syncedSim: FlockSimulation | null = null;
  private activeCount = 0;
  private depthWrite = true;
  private clearAlpha = 0;
  private viewportW = 1;
  private viewportH = 1;
  private elapsedSec = 0;

  private readonly boundDrawFlock: (cam: PerspectiveCam, forceCompact?: boolean) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.config = { ...DEFAULT_CONFIG };

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable');
    }
    this.gl = gl;

    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    this.viewportW = width;
    this.viewportH = height;
    canvas.width = width;
    canvas.height = height;

    this.camera = new PerspectiveCam(45, width / height, 0.5, 600);
    this.camera.setPosition(0, 2, 128);
    this.camera.lookAt(0, 0, 0);

    const matDesc = createMurmurationMaterial();
    this.uniforms = matDesc.uniforms;
    this.program = compileProgram(
      gl,
      matDesc.vertexShader,
      matDesc.fragmentShader,
      FLOCK_VERT_PREFIX,
      FLOCK_FRAG_PREFIX,
    );
    this.locs = getUniformLocations(gl, this.program, FLOCK_UNIFORMS);

    // Allocate shared instanced VBOs once
    const makeDynBuf = (data: Float32Array, usage: number): WebGLBuffer => {
      const b = gl.createBuffer();
      if (!b) throw new Error('Failed to create WebGL buffer');
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      return b;
    };

    this.matrixBuf = makeDynBuf(this.instanceMatrices, gl.DYNAMIC_DRAW);
    this.flapBuf = makeDynBuf(this.flapArray, gl.DYNAMIC_DRAW);
    this.glideBuf = makeDynBuf(this.glideArray, gl.DYNAMIC_DRAW);
    this.alphaBuf = makeDynBuf(this.birdAlphaArray, gl.DYNAMIC_DRAW);
    this.bandBuf = makeDynBuf(this.bandArray, gl.STATIC_DRAW);
    this.seedBuf = makeDynBuf(this.seedArray, gl.STATIC_DRAW);

    const detailedGeom = createStarlingGeometry();
    const compactGeom = createCompactStarlingGeometry();
    this.detailedBundle = this.buildFlockVao(detailedGeom);
    this.compactBundle = this.buildFlockVao(compactGeom);
    detailedGeom.dispose();
    compactGeom.dispose();
    this.activeBundle = this.compactBundle;

    this.boundDrawFlock = (cam: PerspectiveCam, forceCompact = false) =>
      this.drawFlock(cam, forceCompact);
    this.updateConfig(this.config);
  }

  private buildFlockVao(geom: MeshGeometry): FlockVaoBundle {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create flock VAO');
    gl.bindVertexArray(vao);

    const buffers: WebGLBuffer[] = [];
    for (const [name, attr] of geom.entries()) {
      const loc = gl.getAttribLocation(this.program, name);
      if (loc < 0) continue;
      const buf = gl.createBuffer();
      if (!buf) throw new Error(`Failed to create buffer for ${name}`);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, attr.array, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, attr.itemSize, gl.FLOAT, false, 0, 0);
      buffers.push(buf);
    }

    const idx = geom.getIndex();
    if (!idx) throw new Error('Starling geometry missing index buffer');
    const idxBuf = gl.createBuffer();
    if (!idxBuf) throw new Error('Failed to create index buffer');
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx.array, gl.STATIC_DRAW);
    buffers.push(idxBuf);

    // Bind instanced matrix (4 vec4 columns)
    const matLoc = gl.getAttribLocation(this.program, 'instanceMatrix');
    if (matLoc >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.matrixBuf);
      for (let c = 0; c < 4; c++) {
        gl.enableVertexAttribArray(matLoc + c);
        gl.vertexAttribPointer(matLoc + c, 4, gl.FLOAT, false, 64, c * 16);
        gl.vertexAttribDivisor(matLoc + c, 1);
      }
    }

    const bindInstFloat = (buf: WebGLBuffer, name: string): void => {
      const loc = gl.getAttribLocation(this.program, name);
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, 1);
    };

    bindInstFloat(this.flapBuf, 'aFlapPhase');
    bindInstFloat(this.glideBuf, 'aGlideBlend');
    bindInstFloat(this.alphaBuf, 'aBirdAlpha');
    bindInstFloat(this.bandBuf, 'aBandIndex');
    bindInstFloat(this.seedBuf, 'aSeed');

    gl.bindVertexArray(null);
    return { vao, buffers, indexCount: idx.count };
  }

  public updateConfig(cfg: AppConfig): void {
    this.config = { ...cfg };

    const clampedCount = Math.min(MAX_BIRDS, Math.max(1, Math.round(cfg.flockSize)));
    this.activeCount = cfg.dynamicFlockSize
      ? Math.min(this.activeCount, clampedCount)
      : clampedCount;

    const useCompact = cfg.flockSize > 2500 || cfg.birdScale <= 0.65;
    this.activeBundle = useCompact ? this.compactBundle : this.detailedBundle;

    const isLuminous = cfg.visualMode === 'luminous';
    this.uniforms.uVisualMode.value = isLuminous ? 1.0 : 0.0;
    this.uniforms.uTint.value = cfg.starlingTint === 'light' ? 1.0 : 0.0;
    this.uniforms.uOpacity.value = Math.min(1.0, Math.max(0.2, cfg.opacity));
    this.depthWrite = !isLuminous;

    const isStage = cfg.layerMode === 'stage';
    this.stageEnv.setPalette(this.themeSelector.update(cfg.stageTheme, isStage));
    if (isStage) {
      this.stageEnv.activate(this.viewportW, this.viewportH);
      this.clearAlpha = 1;
    } else {
      if (this.stageEnv.isActive()) {
        this.stageEnv.deactivate();
      }
      this.uniforms.uClipWaterY.value = -9999.0;
      this.uniforms.uStageTintStrength.value = 0.0;
      this.clearAlpha = 0;
    }
  }

  private syncFlockBuffers(sim: FlockSimulation, audio: AudioFrame): number {
    const gl = this.gl;
    const activeCount = Math.min(MAX_BIRDS, sim.count, Math.round(this.config.flockSize));
    this.activeCount = activeCount;
    if (activeCount <= 0) {
      return 0;
    }

    if (this.syncedSim !== sim) {
      const nStatic = Math.min(MAX_BIRDS, sim.maxBirds);
      const srcBand = sim.bandIndex;
      const srcSeed = sim.seed;
      for (let i = 0; i < nStatic; i++) {
        this.bandArray[i] = srcBand[i];
        this.seedArray[i] = srcSeed[i];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bandBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.bandArray);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.seedBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.seedArray);
      this.syncedSim = sim;
    }

    writeInstanceMatrices(
      activeCount,
      sim.pos,
      sim.vel,
      sim.bank,
      sim.seed,
      this.instanceMatrices,
      this.config.birdScale,
    );

    const srcFlap = sim.flapPhase;
    const srcGlide = sim.glideBlend;
    const srcAlpha = sim.birdAlpha;
    const dstFlap = this.flapArray;
    const dstGlide = this.glideArray;
    const dstAlpha = this.birdAlphaArray;
    let alphaChanged = false;
    for (let i = 0; i < activeCount; i++) {
      dstFlap[i] = srcFlap[i];
      dstGlide[i] = srcGlide[i];
      const a = srcAlpha[i];
      if (dstAlpha[i] !== a) {
        dstAlpha[i] = a;
        alphaChanged = true;
      }
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.matrixBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.instanceMatrices.subarray(0, activeCount * 16));

    gl.bindBuffer(gl.ARRAY_BUFFER, this.flapBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dstFlap.subarray(0, activeCount));

    gl.bindBuffer(gl.ARRAY_BUFFER, this.glideBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dstGlide.subarray(0, activeCount));

    if (alphaChanged) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.alphaBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dstAlpha.subarray(0, activeCount));
    }

    this.uniforms.uVisibility.value = Math.min(1.0, Math.max(0.0, sim.visibilityAlpha));
    this.uniforms.uBass.value = audio.isSilent ? 0.0 : audio.bass;
    this.uniforms.uMid.value = audio.isSilent ? 0.0 : audio.mid;
    this.uniforms.uHigh.value = audio.isSilent ? 0.0 : audio.high;
    this.uniforms.uBeat.value = audio.isSilent ? 0.0 : audio.beat;
    this.uniforms.uArousal.value = audio.isSilent ? 0.0 : (audio.arousal ?? audio.energy);
    this.uniforms.uValence.value = audio.isSilent ? 0.5 : (audio.valence ?? 0.5);
    return activeCount;
  }

  private drawFlock(cam: PerspectiveCam, forceCompact = false): void {
    if (this.activeCount <= 0) return;
    const gl = this.gl;
    const u = this.uniforms;
    const l = this.locs;
    const bundle = forceCompact ? this.compactBundle : this.activeBundle;

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(this.depthWrite);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    // Premultiplied alpha blending (matches Three.js premultipliedAlpha: true + NormalBlending)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(l.modelMatrix, false, this.identityMat);
    gl.uniformMatrix4fv(l.viewMatrix, false, cam.viewMatrix);
    gl.uniformMatrix4fv(l.projectionMatrix, false, cam.projectionMatrix);
    gl.uniform3f(l.cameraPosition, cam.position.x, cam.position.y, cam.position.z);

    gl.uniform1f(l.uVisualMode, u.uVisualMode.value);
    gl.uniform1f(l.uTint, u.uTint.value);
    gl.uniform1f(l.uOpacity, u.uOpacity.value);
    gl.uniform1f(l.uVisibility, u.uVisibility.value);
    gl.uniform1f(l.uBass, u.uBass.value);
    gl.uniform1f(l.uMid, u.uMid.value);
    gl.uniform1f(l.uHigh, u.uHigh.value);
    gl.uniform1f(l.uBeat, u.uBeat.value);
    gl.uniform1f(l.uArousal, u.uArousal.value);
    gl.uniform1f(l.uValence, u.uValence.value);
    gl.uniform1f(l.uTime, u.uTime.value);
    gl.uniform1f(l.uClipWaterY, u.uClipWaterY.value);
    gl.uniform3f(l.uStageTint, u.uStageTint.value[0], u.uStageTint.value[1], u.uStageTint.value[2]);
    gl.uniform1f(l.uStageTintStrength, u.uStageTintStrength.value);

    gl.bindVertexArray(bundle.vao);
    gl.drawElementsInstanced(
      gl.TRIANGLES,
      bundle.indexCount,
      gl.UNSIGNED_SHORT,
      0,
      this.activeCount,
    );
    gl.bindVertexArray(null);
  }

  public render(sim: FlockSimulation, audio: AudioFrame, dt = 1 / 60): void {
    const activeCount = this.syncFlockBuffers(sim, audio);
    this.elapsedSec += dt;
    this.uniforms.uTime.value = this.elapsedSec;

    if (this.config.layerMode === 'stage') {
      this.stageEnv.renderStage(
        this.gl,
        this.viewportW,
        this.viewportH,
        this.camera,
        this.boundDrawFlock,
        activeCount,
        this.uniforms,
        sim,
        audio,
        dt,
        this.elapsedSec,
        true,
      );
      return;
    }

    if (activeCount <= 0) {
      this.clear();
      return;
    }

    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.viewportW, this.viewportH);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawFlock(this.camera);
  }

  public renderStaticStage(sim: FlockSimulation, audio: AudioFrame): void {
    if (this.config.layerMode !== 'stage') return;
    const activeCount = this.syncFlockBuffers(sim, audio);
    this.uniforms.uTime.value = this.elapsedSec;
    this.stageEnv.renderStage(
      this.gl,
      this.viewportW,
      this.viewportH,
      this.camera,
      this.boundDrawFlock,
      activeCount,
      this.uniforms,
      sim,
      audio,
      0,
      this.elapsedSec,
      false,
    );
  }

  /** Rolls a new Random Stage palette; returns false when Random is not selected. */
  public rerollRandomTheme(): boolean {
    const palette = this.themeSelector.reroll();
    if (!palette) return false;
    this.stageEnv.setPalette(palette);
    return true;
  }

  public clear(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.viewportW, this.viewportH);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, this.clearAlpha);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  public resize(w: number, h: number): void {
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    this.viewportW = Math.round(w);
    this.viewportH = Math.round(h);
    this.canvas.width = this.viewportW;
    this.canvas.height = this.viewportH;
    this.camera.aspect = this.viewportW / this.viewportH;
    this.camera.updateProjection();
    this.stageEnv.resize(this.viewportW, this.viewportH);
  }

  public dispose(): void {
    const gl = this.gl;
    for (const bundle of [this.detailedBundle, this.compactBundle]) {
      gl.deleteVertexArray(bundle.vao);
      for (const b of bundle.buffers) gl.deleteBuffer(b);
    }
    gl.deleteBuffer(this.matrixBuf);
    gl.deleteBuffer(this.flapBuf);
    gl.deleteBuffer(this.glideBuf);
    gl.deleteBuffer(this.alphaBuf);
    gl.deleteBuffer(this.bandBuf);
    gl.deleteBuffer(this.seedBuf);
    gl.deleteProgram(this.program);
    this.stageEnv.dispose();
  }
}
