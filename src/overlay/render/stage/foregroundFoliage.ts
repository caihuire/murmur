import { compileProgram, getUniformLocations, type RgbColor } from '../gl.ts';
import type { StageThemePalette } from './stageThemes.ts';

const MAX_REEDS = 220;
const BLADE_SEGMENTS = 14;
const MOTE_COUNT = 44;

const REED_VERTEX_SHADER = /* glsl */ `
attribute vec3 aAnchor;    // x in [-1.06, 1.06], y root in [-1.05, -0.94], z depth in [0, 1]
attribute vec4 aShape;     // x: height, y: baseWidth, z: lean, w: arch
attribute vec4 aMeta;      // x: phase, y: freq, z: cattailFlag (0..1), w: clusterOrder (0..1)

uniform float uTime;
uniform float uAspect;
uniform float uBass;
uniform float uReedDensity;
uniform float uCattailDensity;
uniform float uSunX;

varying float vT;
varying float vSide;
varying float vDepth;
varying float vSunFacing;
varying float vIsCattailBody;
varying float vVisible;

void main() {
  // Position.x is [-1, 1] across blade width, Position.y is t in [0, 1] along stem
  float t = position.y;
  float side = position.x;

  // Hide excess instances smoothly when theme has lower reedDensity
  float vis = step(aMeta.w, clamp(uReedDensity, 0.0, 1.0));
  vVisible = vis;

  float height = aShape.x * mix(0.75, 1.05, clamp(uReedDensity, 0.0, 1.0));
  float baseW = aShape.y / max(uAspect, 0.5);
  float lean = aShape.z;
  float arch = aShape.w;

  // Cattail seed head bulge near upper stem (t in 0.72..0.88) when enabled by theme
  float hasCattail = step(0.05, aMeta.z) * step(aMeta.z, clamp(uCattailDensity, 0.0, 1.0));
  float ctU = clamp((t - 0.72) / 0.16, 0.0, 1.0);
  float cattailProfile = step(0.72, t) * step(t, 0.88) * pow(sin(ctU * 3.14159265), 0.42);
  float isCattail = hasCattail * cattailProfile;
  vIsCattailBody = isCattail;

  // Organic blade taper: slender stem, graceful needle tip, smooth cylindrical cattail head
  float taper = pow(max(0.0, 1.0 - t), 0.78);
  float halfW = baseW * mix(taper, 1.85, isCattail * 0.92);
  // Thin spike extending just above the cattail head
  if (hasCattail > 0.5 && t > 0.88) {
    halfW = baseW * 0.24 * (1.0 - (t - 0.88) / 0.12);
  }

  // Traveling evening wind gusts with quadratic stem deflection (roots stay fixed)
  float wind1 = sin(uTime * aMeta.y + aAnchor.x * 3.1 + aMeta.x);
  float wind2 = sin(uTime * (aMeta.y * 1.9 + 0.5) - aAnchor.x * 6.4 + aMeta.x * 1.7);
  float gust = (wind1 * 0.7 + wind2 * 0.3) * (0.022 + 0.014 * clamp(uBass, 0.0, 1.0));
  float bend = (lean * t + arch * t * t + gust * t * t) / max(uAspect * 0.65, 0.5);

  // Slight vertical foreshortening as the blade arches over
  float yOffset = height * t - abs(bend) * 0.14 * t;

  // Tangent perpendicular for clean blade thickness
  float dBendDt = (lean + 2.0 * (arch + gust) * t) / max(uAspect * 0.65, 0.5);
  vec2 tangent = normalize(vec2(dBendDt, max(0.05, height)));
  vec2 normal2D = vec2(tangent.y, -tangent.x);

  vec2 pos = aAnchor.xy + vec2(bend, yOffset) + normal2D * (side * halfW);
  if (vis < 0.5) {
    pos = vec2(-10.0, -10.0);
  }

  // Determine whether this edge of the blade faces the sunset for warm rim-lighting
  float sunNdcX = uSunX * 2.0 - 1.0;
  float dirToSun = sign(sunNdcX - pos.x);
  vSunFacing = clamp(side * dirToSun * 0.5 + 0.5, 0.0, 1.0);

  vT = t;
  vSide = side;
  vDepth = aAnchor.z;

  gl_Position = vec4(pos, 0.1 + aAnchor.z * 0.2, 1.0);
}
`;

const REED_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uReedColor;
uniform vec3 uSunGlow;
uniform vec3 uSkyHorizon;
uniform float uAudioEnergy;

varying float vT;
varying float vSide;
varying float vDepth;
varying float vSunFacing;
varying float vIsCattailBody;
varying float vVisible;

void main() {
  if (vVisible < 0.5) discard;

  // Soft anti-aliased edge feathering across blade width
  float edgeAlpha = 1.0 - smoothstep(0.72, 1.0, abs(vSide));
  if (edgeAlpha < 0.01) discard;

  // Base deep silhouette with subtle atmospheric depth lift on slightly farther reeds
  vec3 baseCol = mix(uReedColor * 0.72, mix(uReedColor, uSkyHorizon, 0.14), vDepth);
  // Cattail seed heads have a velvety darker brown-umber body
  baseCol = mix(baseCol, baseCol * 0.75, vIsCattailBody * 0.65);

  // Delicate warm sunset backlit rim light along the sun-facing blade edge & upper tip
  float rimEdge = smoothstep(0.32, 0.92, abs(vSide)) * vSunFacing;
  float tipTranslucency = smoothstep(0.28, 0.96, vT) * (1.0 - vIsCattailBody * 0.65);
  float rimStrength = (rimEdge * 0.82 + tipTranslucency * 0.28) * (0.55 + 0.22 * clamp(uAudioEnergy, 0.0, 1.0));
  vec3 col = baseCol + uSunGlow * rimStrength * mix(0.62, 1.0, vDepth);

  gl_FragColor = vec4(col, edgeAlpha * 0.96);
}
`;

const MOTE_VERTEX_SHADER = /* glsl */ `
attribute vec4 aMote; // x: baseX, y: baseY, z: phase, w: size

uniform float uTime;
uniform float uAspect;
uniform float uAudioEnergy;

varying float vAlpha;

void main() {
  float t = uTime * 0.22 + aMote.z * 6.2831;
  float x = aMote.x + sin(t * 0.7 + aMote.z * 11.0) * 0.075 + fract(uTime * 0.008 + aMote.z) * 0.12 - 0.06;
  float y = aMote.y + cos(t * 0.55 + aMote.z * 7.3) * 0.055;

  float pulse = 0.45 + 0.55 * sin(uTime * (0.9 + aMote.z * 1.4) + aMote.z * 19.0);
  vAlpha = pulse * (0.20 + 0.14 * clamp(uAudioEnergy, 0.0, 1.0));

  gl_Position = vec4(x, y, 0.05, 1.0);
  gl_PointSize = aMote.w * (1.0 + 0.25 * pulse);
}
`;

const MOTE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunGlow;
varying float vAlpha;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c);
  float soft = smoothstep(0.5, 0.04, r);
  if (soft < 0.01) discard;
  vec3 col = mix(uSunGlow, vec3(1.0, 0.97, 0.88), 0.35);
  gl_FragColor = vec4(col, soft * vAlpha);
}
`;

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

const REED_VERT_PREFIX = `precision highp float;
attribute vec3 position;
`;
const REED_FRAG_PREFIX = `precision highp float;
`;
const MOTE_VERT_PREFIX = `precision highp float;
`;
const MOTE_FRAG_PREFIX = `precision highp float;
`;

const REED_UNIFORMS = [
  'uTime',
  'uAspect',
  'uBass',
  'uAudioEnergy',
  'uReedDensity',
  'uCattailDensity',
  'uSunX',
  'uReedColor',
  'uSunGlow',
  'uSkyHorizon',
] as const;

const MOTE_UNIFORMS = ['uTime', 'uAspect', 'uAudioEnergy', 'uSunGlow'] as const;

/**
 * Lightweight 3D-layered foreground botanical framing (curved swaying reeds,
 * cattails/bulrushes with sunset rim-light, and drifting dusk air motes).
 * Zero per-frame heap allocations; rendered in Pass 5 over the flock & water.
 */
export class ForegroundFoliage {
  private readonly basePos: Float32Array;
  private readonly baseIndices: Uint16Array;
  private readonly anchors = new Float32Array(MAX_REEDS * 3);
  private readonly shapes = new Float32Array(MAX_REEDS * 4);
  private readonly metas = new Float32Array(MAX_REEDS * 4);
  private readonly moteData = new Float32Array(MOTE_COUNT * 4);

  private layoutDirty = true;
  private lastLayoutSeed = -1;

  private uTime = 0;
  private uAspect = 16 / 9;
  private uBass = 0;
  private uAudioEnergy = 0;
  private uReedDensity = 1.0;
  private uCattailDensity = 0.9;
  private uSunX = 0.52;
  private uReedColor: RgbColor = [0, 0, 0];
  private uSunGlow: RgbColor = [0, 0, 0];
  private uSkyHorizon: RgbColor = [0, 0, 0];

  // Lazily initialized WebGL2 resources
  private gl: WebGL2RenderingContext | null = null;
  private reedProgram: WebGLProgram | null = null;
  private reedLocs: Record<string, WebGLUniformLocation | null> = {};
  private reedVao: WebGLVertexArrayObject | null = null;
  private reedPosBuf: WebGLBuffer | null = null;
  private reedIdxBuf: WebGLBuffer | null = null;
  private anchorBuf: WebGLBuffer | null = null;
  private shapeBuf: WebGLBuffer | null = null;
  private metaBuf: WebGLBuffer | null = null;

  private moteProgram: WebGLProgram | null = null;
  private moteLocs: Record<string, WebGLUniformLocation | null> = {};
  private moteVao: WebGLVertexArrayObject | null = null;
  private moteBuf: WebGLBuffer | null = null;

  constructor() {
    // Build shared multi-segment blade strip geometry (x in [-1, 1], y in [0, 1])
    const basePos: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= BLADE_SEGMENTS; i++) {
      const t = i / BLADE_SEGMENTS;
      basePos.push(-1, t, 0);
      basePos.push(1, t, 0);
      if (i < BLADE_SEGMENTS) {
        const row = i * 2;
        indices.push(row, row + 1, row + 2);
        indices.push(row + 1, row + 3, row + 2);
      }
    }
    this.basePos = new Float32Array(basePos);
    this.baseIndices = new Uint16Array(indices);

    // Subtle drifting dusk air motes near the foreground reedbeds
    const rand = mulberry32(90210);
    for (let i = 0; i < MOTE_COUNT; i++) {
      const side = rand() < 0.5 ? -1 : 1;
      const mx = side * (0.28 + rand() * 0.72);
      const my = -0.88 + rand() * 0.82;
      this.moteData[i * 4 + 0] = mx;
      this.moteData[i * 4 + 1] = my;
      this.moteData[i * 4 + 2] = rand();
      this.moteData[i * 4 + 3] = 2.0 + rand() * 2.8;
    }

    this.rebuildLayout(1.37);
  }

  private ensureGl(gl: WebGL2RenderingContext): void {
    if (this.reedProgram && this.gl === gl) return;
    this.gl = gl;

    this.reedProgram = compileProgram(
      gl,
      REED_VERTEX_SHADER,
      REED_FRAGMENT_SHADER,
      REED_VERT_PREFIX,
      REED_FRAG_PREFIX,
    );
    this.reedLocs = getUniformLocations(gl, this.reedProgram, REED_UNIFORMS);

    this.reedVao = gl.createVertexArray();
    gl.bindVertexArray(this.reedVao);

    const bindAttr = (
      buf: WebGLBuffer | null,
      name: string,
      size: number,
      divisor: number,
    ): void => {
      const loc = gl.getAttribLocation(this.reedProgram!, name);
      if (loc < 0 || !buf) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      if (divisor > 0) gl.vertexAttribDivisor(loc, divisor);
    };

    this.reedPosBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.reedPosBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.basePos, gl.STATIC_DRAW);
    bindAttr(this.reedPosBuf, 'position', 3, 0);

    this.reedIdxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.reedIdxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.baseIndices, gl.STATIC_DRAW);

    this.anchorBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.anchorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.anchors, gl.STATIC_DRAW);
    bindAttr(this.anchorBuf, 'aAnchor', 3, 1);

    this.shapeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.shapes, gl.STATIC_DRAW);
    bindAttr(this.shapeBuf, 'aShape', 4, 1);

    this.metaBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.metas, gl.STATIC_DRAW);
    bindAttr(this.metaBuf, 'aMeta', 4, 1);

    this.layoutDirty = false;

    // Motes
    this.moteProgram = compileProgram(
      gl,
      MOTE_VERTEX_SHADER,
      MOTE_FRAGMENT_SHADER,
      MOTE_VERT_PREFIX,
      MOTE_FRAG_PREFIX,
    );
    this.moteLocs = getUniformLocations(gl, this.moteProgram, MOTE_UNIFORMS);

    this.moteVao = gl.createVertexArray();
    gl.bindVertexArray(this.moteVao);
    this.moteBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.moteBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.moteData, gl.STATIC_DRAW);
    const moteLoc = gl.getAttribLocation(this.moteProgram, 'aMote');
    if (moteLoc >= 0) {
      gl.enableVertexAttribArray(moteLoc);
      gl.vertexAttribPointer(moteLoc, 4, gl.FLOAT, false, 0, 0);
    }

    gl.bindVertexArray(null);
  }

  private rebuildLayout(seedFloat: number): void {
    const seedInt = Math.floor(seedFloat * 10000) >>> 0;
    if (seedInt === this.lastLayoutSeed) return;
    this.lastLayoutSeed = seedInt;

    const rand = mulberry32(seedInt ^ 0x51f15e);
    const anchors = this.anchors;
    const shapes = this.shapes;
    const metas = this.metas;

    const clumps = [
      -0.96, -0.82, -0.66, -0.48,
      0.48, 0.66, 0.82, 0.96,
    ];

    for (let i = 0; i < MAX_REEDS; i++) {
      const i3 = i * 3;
      const i4 = i * 4;

      let x: number;
      let edgeWeight: number;
      if (i < MAX_REEDS * 0.84) {
        const clump = clumps[Math.floor(rand() * clumps.length)];
        x = clump + (rand() - 0.5) * 0.24;
        edgeWeight = Math.min(1, Math.max(0, (Math.abs(x) - 0.34) / 0.64));
      } else {
        x = (rand() * 2 - 1) * 0.62;
        edgeWeight = 0.14 + rand() * 0.18;
      }

      const depth = rand();
      const yRoot = -1.03 + depth * 0.04;
      const height = (0.14 + rand() * 0.44) * (0.28 + 0.86 * edgeWeight) * (1.0 - depth * 0.22);
      const baseWidth = (0.0055 + rand() * 0.0065) * (1.1 - depth * 0.35);

      const inward = x < 0 ? 1 : -1;
      const lean = inward * (0.02 + rand() * 0.09) + (rand() - 0.5) * 0.08;
      const arch = inward * (0.03 + rand() * 0.11) * (rand() < 0.72 ? 1 : -0.6);

      const isTallEnough = height > 0.24 && Math.abs(x) > 0.46;
      const cattailFlag = isTallEnough && rand() < 0.22 ? 0.08 + rand() * 0.88 : 0.0;

      anchors[i3 + 0] = x;
      anchors[i3 + 1] = yRoot;
      anchors[i3 + 2] = depth;

      shapes[i4 + 0] = height;
      shapes[i4 + 1] = baseWidth;
      shapes[i4 + 2] = lean;
      shapes[i4 + 3] = arch;

      metas[i4 + 0] = rand() * Math.PI * 2;
      metas[i4 + 1] = 0.85 + rand() * 0.85;
      metas[i4 + 2] = cattailFlag;
      metas[i4 + 3] = i / MAX_REEDS;
    }

    this.layoutDirty = true;
  }

  public applyTheme(p: StageThemePalette): void {
    this.uReedColor = [p.reedColor[0], p.reedColor[1], p.reedColor[2]];
    this.uSunGlow = [p.sunGlow[0], p.sunGlow[1], p.sunGlow[2]];
    this.uSkyHorizon = [p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2]];
    this.uReedDensity = p.reedDensity;
    this.uCattailDensity = p.cattailDensity;
    this.uSunX = p.sunX;
    this.rebuildLayout(p.landscapeSeed);
  }

  public update(elapsedSec: number, aspect: number, bass: number, energy: number): void {
    this.uTime = elapsedSec;
    this.uAspect = aspect;
    this.uBass = bass;
    this.uAudioEnergy = energy;
  }

  public render(gl: WebGL2RenderingContext): void {
    this.ensureGl(gl);

    if (this.layoutDirty && this.anchorBuf && this.shapeBuf && this.metaBuf) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.anchorBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.anchors);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.shapes);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.metas);
      this.layoutDirty = false;
    }

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);

    // 1. Reeds (standard alpha blending, non-premultiplied) — draw only active instances
    const activeReeds = Math.min(
      MAX_REEDS,
      Math.max(0, Math.ceil(MAX_REEDS * Math.min(1.0, Math.max(0.0, this.uReedDensity)))),
    );
    if (activeReeds > 0) {
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.reedProgram);
      const rl = this.reedLocs;
      gl.uniform1f(rl.uTime, this.uTime);
      gl.uniform1f(rl.uAspect, this.uAspect);
      gl.uniform1f(rl.uBass, this.uBass);
      gl.uniform1f(rl.uAudioEnergy, this.uAudioEnergy);
      gl.uniform1f(rl.uReedDensity, this.uReedDensity);
      gl.uniform1f(rl.uCattailDensity, this.uCattailDensity);
      gl.uniform1f(rl.uSunX, this.uSunX);
      gl.uniform3f(rl.uReedColor, this.uReedColor[0], this.uReedColor[1], this.uReedColor[2]);
      gl.uniform3f(rl.uSunGlow, this.uSunGlow[0], this.uSunGlow[1], this.uSunGlow[2]);
      gl.uniform3f(rl.uSkyHorizon, this.uSkyHorizon[0], this.uSkyHorizon[1], this.uSkyHorizon[2]);

      gl.bindVertexArray(this.reedVao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.baseIndices.length, gl.UNSIGNED_SHORT, 0, activeReeds);
    }

    // 2. Dusk air motes (additive blending)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.useProgram(this.moteProgram);
    const ml = this.moteLocs;
    gl.uniform1f(ml.uTime, this.uTime);
    gl.uniform1f(ml.uAspect, this.uAspect);
    gl.uniform1f(ml.uAudioEnergy, this.uAudioEnergy);
    gl.uniform3f(ml.uSunGlow, this.uSunGlow[0], this.uSunGlow[1], this.uSunGlow[2]);

    gl.bindVertexArray(this.moteVao);
    gl.drawArrays(gl.POINTS, 0, MOTE_COUNT);
    gl.bindVertexArray(null);
  }

  public dispose(): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.reedProgram) gl.deleteProgram(this.reedProgram);
    if (this.reedVao) gl.deleteVertexArray(this.reedVao);
    if (this.reedPosBuf) gl.deleteBuffer(this.reedPosBuf);
    if (this.reedIdxBuf) gl.deleteBuffer(this.reedIdxBuf);
    if (this.anchorBuf) gl.deleteBuffer(this.anchorBuf);
    if (this.shapeBuf) gl.deleteBuffer(this.shapeBuf);
    if (this.metaBuf) gl.deleteBuffer(this.metaBuf);
    if (this.moteProgram) gl.deleteProgram(this.moteProgram);
    if (this.moteVao) gl.deleteVertexArray(this.moteVao);
    if (this.moteBuf) gl.deleteBuffer(this.moteBuf);
    this.reedProgram = null;
    this.moteProgram = null;
    this.gl = null;
  }
}
