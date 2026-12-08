import * as THREE from 'three';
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

/**
 * Lightweight 3D-layered foreground botanical framing (curved swaying reeds,
 * cattails/bulrushes with sunset rim-light, and drifting dusk air motes).
 * Zero per-frame heap allocations; rendered in Pass 5 over the flock & water.
 */
export class ForegroundFoliage {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.OrthographicCamera;

  private readonly reedGeo: THREE.InstancedBufferGeometry;
  private readonly reedMat: THREE.ShaderMaterial;
  private readonly moteGeo: THREE.BufferGeometry;
  private readonly moteMat: THREE.ShaderMaterial;

  private readonly anchorAttr: THREE.InstancedBufferAttribute;
  private readonly shapeAttr: THREE.InstancedBufferAttribute;
  private readonly metaAttr: THREE.InstancedBufferAttribute;
  private lastLayoutSeed = -1;

  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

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

    this.reedGeo = new THREE.InstancedBufferGeometry();
    this.reedGeo.setAttribute('position', new THREE.Float32BufferAttribute(basePos, 3));
    this.reedGeo.setIndex(indices);
    this.reedGeo.instanceCount = MAX_REEDS;

    this.anchorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_REEDS * 3), 3);
    this.shapeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_REEDS * 4), 4);
    this.metaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_REEDS * 4), 4);

    this.reedGeo.setAttribute('aAnchor', this.anchorAttr);
    this.reedGeo.setAttribute('aShape', this.shapeAttr);
    this.reedGeo.setAttribute('aMeta', this.metaAttr);

    this.reedMat = new THREE.ShaderMaterial({
      vertexShader: REED_VERTEX_SHADER,
      fragmentShader: REED_FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uBass: { value: 0 },
        uAudioEnergy: { value: 0 },
        uReedDensity: { value: 1.0 },
        uCattailDensity: { value: 0.9 },
        uSunX: { value: 0.52 },
        uReedColor: { value: new THREE.Color() },
        uSunGlow: { value: new THREE.Color() },
        uSkyHorizon: { value: new THREE.Color() },
      },
    });

    const reedMesh = new THREE.Mesh(this.reedGeo, this.reedMat);
    reedMesh.frustumCulled = false;
    this.scene.add(reedMesh);

    // Subtle drifting dusk air motes near the foreground reedbeds
    const moteData = new Float32Array(MOTE_COUNT * 4);
    const dummyPos = new Float32Array(MOTE_COUNT * 3);
    const rand = mulberry32(90210);
    for (let i = 0; i < MOTE_COUNT; i++) {
      // Bias motes gently toward left/right reed clusters and lower half
      const side = rand() < 0.5 ? -1 : 1;
      const mx = side * (0.28 + rand() * 0.72);
      const my = -0.88 + rand() * 0.82;
      moteData[i * 4 + 0] = mx;
      moteData[i * 4 + 1] = my;
      moteData[i * 4 + 2] = rand();
      moteData[i * 4 + 3] = 2.0 + rand() * 2.8;
    }

    this.moteGeo = new THREE.BufferGeometry();
    this.moteGeo.setAttribute('position', new THREE.BufferAttribute(dummyPos, 3));
    this.moteGeo.setAttribute('aMote', new THREE.BufferAttribute(moteData, 4));

    this.moteMat = new THREE.ShaderMaterial({
      vertexShader: MOTE_VERTEX_SHADER,
      fragmentShader: MOTE_FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uAspect: { value: 16 / 9 },
        uAudioEnergy: { value: 0 },
        uSunGlow: { value: new THREE.Color() },
      },
    });

    const motePoints = new THREE.Points(this.moteGeo, this.moteMat);
    motePoints.frustumCulled = false;
    this.scene.add(motePoints);

    this.rebuildLayout(1.37);
  }

  private rebuildLayout(seedFloat: number): void {
    const seedInt = Math.floor(seedFloat * 10000) >>> 0;
    if (seedInt === this.lastLayoutSeed) return;
    this.lastLayoutSeed = seedInt;

    const rand = mulberry32(seedInt ^ 0x51f15e);
    const anchors = this.anchorAttr.array as Float32Array;
    const shapes = this.shapeAttr.array as Float32Array;
    const metas = this.metaAttr.array as Float32Array;

    // Create 6 organic clump centers along left & right foreground banks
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
        // Organic reed & cattail clumps framing the left and right edges
        const clump = clumps[Math.floor(rand() * clumps.length)];
        x = clump + (rand() - 0.5) * 0.24;
        edgeWeight = Math.min(1, Math.max(0, (Math.abs(x) - 0.34) / 0.64));
      } else {
        // Low sparse foreground grasses along bottom center shoreline
        x = (rand() * 2 - 1) * 0.62;
        edgeWeight = 0.14 + rand() * 0.18;
      }

      const depth = rand(); // 0 = very close foreground, 1 = slightly farther reedbed
      const yRoot = -1.03 + depth * 0.04;

      // Taller reeds on outer margins (can reach gently across horizon!), shorter toward center
      const height = (0.14 + rand() * 0.44) * (0.28 + 0.86 * edgeWeight) * (1.0 - depth * 0.22);
      const baseWidth = (0.0055 + rand() * 0.0065) * (1.1 - depth * 0.35);

      // Natural inward lean toward open water + organic arch
      const inward = x < 0 ? 1 : -1;
      const lean = inward * (0.02 + rand() * 0.09) + (rand() - 0.5) * 0.08;
      const arch = inward * (0.03 + rand() * 0.11) * (rand() < 0.72 ? 1 : -0.6);

      // ~18% of tall outer-clump stalks carry a cattail seed head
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

    this.anchorAttr.needsUpdate = true;
    this.shapeAttr.needsUpdate = true;
    this.metaAttr.needsUpdate = true;
  }

  public applyTheme(p: StageThemePalette): void {
    const r = this.reedMat.uniforms;
    (r.uReedColor.value as THREE.Color).setRGB(p.reedColor[0], p.reedColor[1], p.reedColor[2]);
    (r.uSunGlow.value as THREE.Color).setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2]);
    (r.uSkyHorizon.value as THREE.Color).setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2]);
    r.uReedDensity.value = p.reedDensity;
    r.uCattailDensity.value = p.cattailDensity;
    r.uSunX.value = p.sunX;

    (this.moteMat.uniforms.uSunGlow.value as THREE.Color).setRGB(
      p.sunGlow[0],
      p.sunGlow[1],
      p.sunGlow[2],
    );

    this.rebuildLayout(p.landscapeSeed);
  }

  public update(elapsedSec: number, aspect: number, bass: number, energy: number): void {
    const r = this.reedMat.uniforms;
    r.uTime.value = elapsedSec;
    r.uAspect.value = aspect;
    r.uBass.value = bass;
    r.uAudioEnergy.value = energy;

    const m = this.moteMat.uniforms;
    m.uTime.value = elapsedSec;
    m.uAspect.value = aspect;
    m.uAudioEnergy.value = energy;
  }

  public dispose(): void {
    this.reedGeo.dispose();
    this.reedMat.dispose();
    this.moteGeo.dispose();
    this.moteMat.dispose();
  }
}
