import { MAX_WAKES } from './stageConstants.ts';

export const SKY_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

export const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uAspect;
uniform float uHorizonScreenY;
uniform float uAudioEnergy;
uniform float uBass;
uniform vec3 uSkyZenith;
uniform vec3 uSkyUpper;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizon;
uniform vec3 uSunGlow;
uniform vec3 uTreelineColor;
uniform float uTreelineHeight;
uniform float uTreelineDensity;
uniform float uSunX;

varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise1D(float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(i * 127.1) * 43758.5453);
  float b = fract(sin((i + 1.0) * 127.1) * 43758.5453);
  return mix(a, b, u);
}

float fbm1D(float x) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * noise1D(x);
    x = x * 2.07 + 13.7;
    amp *= 0.5;
  }
  return v;
}

void main() {
  float hY = clamp(uHorizonScreenY, 0.05, 0.95);
  float skyT = clamp((vUv.y - hY) / max(1.0 - hY, 0.001), 0.0, 1.0);

  // Multi-stop vertical dusk gradient anchored directly at uHorizonScreenY
  vec3 col = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.28, skyT));
  col = mix(col, uSkyUpper, smoothstep(0.24, 0.64, skyT));
  col = mix(col, uSkyZenith, smoothstep(0.58, 1.0, skyT));

  // Radial sunset glow above the horizon, gently warmed by audio energy
  vec2 sunPos = vec2(uSunX, hY + 0.035);
  vec2 dSun = vec2((vUv.x - sunPos.x) * uAspect, (vUv.y - sunPos.y) * 1.35);
  float sunDist = length(dSun);
  float warmGlow = exp(-sunDist * 2.6) * (0.42 + 0.16 * clamp(uAudioEnergy, 0.0, 1.0));
  float horizonBand = exp(-abs(vUv.y - hY) * 14.0) * (0.28 + 0.10 * clamp(uBass, 0.0, 1.0));
  col += uSunGlow * (warmGlow + horizonBand);

  // Subtle horizontal cloud wisps in mid-sky
  float cloudMask = smoothstep(0.08, 0.35, skyT) * (1.0 - smoothstep(0.55, 0.92, skyT));
  float wisp = fbm1D(vUv.x * 5.2 + uTime * 0.012 + floor(skyT * 6.0) * 1.7);
  col = mix(col, mix(uSkyMid, uSunGlow, 0.35), cloudMask * smoothstep(0.52, 0.84, wisp) * 0.14);

  // Procedural layered distant treeline silhouette anchored at uHorizonScreenY
  float xScaled = vUv.x * 8.0 * uTreelineDensity;
  float farRidge = fbm1D(xScaled * 0.55 + 3.1) * uTreelineHeight * 0.95;
  float canopy = fbm1D(xScaled * 2.4 + 11.4) * uTreelineHeight * 0.55;
  float fineTops = noise1D(xScaled * 9.5 + 2.3) * uTreelineHeight * 0.18;
  // Dip slightly near sun center for open marsh sightline
  float valleyDip = mix(0.62, 1.15, smoothstep(0.05, 0.48, abs(vUv.x - uSunX)));
  float treeY = hY + (farRidge + canopy + fineTops) * valleyDip;

  // Far misty ridge layer
  float farTreeMask = 1.0 - smoothstep(treeY - 0.004, treeY + 0.004, vUv.y);
  vec3 farTreeCol = mix(uTreelineColor, uSkyHorizon, 0.24);
  col = mix(col, farTreeCol, farTreeMask * 0.65);

  // Near darker treeline layer
  float nearTreeY = hY + (canopy * 0.85 + fineTops * 0.9) * valleyDip;
  float nearTreeMask = 1.0 - smoothstep(nearTreeY - 0.0025, nearTreeY + 0.0025, vUv.y);
  col = mix(col, uTreelineColor, nearTreeMask);

  // Below horizon fallback (covered by water plane, matched seamlessly at boundary)
  if (vUv.y < hY) {
    col = mix(uSkyHorizon, uTreelineColor, smoothstep(hY, hY - 0.04, vUv.y) * 0.35);
  }

  // Subtle 8-bit hash dithering to prevent gradient banding
  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  col = clamp(col + dither, 0.0, 1.0);

  gl_FragColor = vec4(col, 1.0);
}
`;

export const WATER_VERTEX_SHADER = /* glsl */ `
uniform mat4 uTextureMatrix;

varying vec4 vReflCoord;
varying vec4 vClipPos;
varying vec3 vWorldPos;
varying vec2 vPlaneUv;

void main() {
  vPlaneUv = uv;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  vReflCoord = uTextureMatrix * worldPosition;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
  vClipPos = gl_Position;
}
`;

export const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uReflectionMap;
uniform float uTime;
uniform float uAspect;
uniform float uHorizonScreenY;
uniform float uBass;
uniform float uAudioEnergy;
uniform vec3 uSkyZenith;
uniform vec3 uSkyUpper;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizon;
uniform vec3 uSunGlow;
uniform vec3 uWaterTint;
uniform vec3 uWaterDeep;
uniform vec3 uReedColor;
uniform float uReedDensity;
uniform float uSunX;
uniform vec4 uWakes[${MAX_WAKES}];

varying vec4 vReflCoord;
varying vec4 vClipPos;
varying vec3 vWorldPos;
varying vec2 vPlaneUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

vec3 sampleAnalyticalReflectedSky(vec3 reflDir) {
  float elev = clamp(reflDir.y, 0.0, 1.0);
  vec3 sky = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.24, elev));
  sky = mix(sky, uSkyUpper, smoothstep(0.22, 0.58, elev));
  sky = mix(sky, uSkyZenith, smoothstep(0.55, 1.0, elev));

  float sunAzimuth = (uSunX - 0.5) * 1.45;
  vec3 sunDir = normalize(vec3(sunAzimuth, 0.12, -1.0));
  float sunAlign = max(dot(normalize(reflDir), sunDir), 0.0);
  float sunTrack = pow(sunAlign, 18.0) * (0.48 + 0.16 * clamp(uAudioEnergy, 0.0, 1.0));
  float broadGlow = pow(sunAlign, 4.0) * 0.22;
  sky += uSunGlow * (sunTrack + broadGlow);
  return sky;
}

void main() {
  // Projective UV for half-res planar bird reflection
  vec2 baseUv = vReflCoord.xy / max(vReflCoord.w, 0.0001);

  // Screen-space UV for aspect-consistent marsh banks & foreground reeds across 16:9 / 21:9 / 32:9
  vec2 screenUv = (vClipPos.xy / max(vClipPos.w, 0.0001)) * 0.5 + 0.5;
  float waterYFrac = clamp(screenUv.y / max(uHorizonScreenY, 0.05), 0.0, 1.0);
  float edgeDist = abs(screenUv.x - 0.5) * 2.0; // 0 at screen center, 1 at left/right edges

  // Distance attenuation so far horizon ripples stay subtle and crisp
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 0.0001);
  float distFade = clamp(1.0 - (camDist - 55.0) / 210.0, 0.18, 1.0);

  // 1. Calm 2-layer wind ripples + subtle bass shimmer
  float bassBoost = 1.0 + 0.55 * clamp(uBass, 0.0, 1.0);
  vec2 p1 = vWorldPos.xz * vec2(0.11, 0.24) + vec2(uTime * 0.22, -uTime * 0.14);
  vec2 p2 = vWorldPos.xz * vec2(0.27, 0.52) + vec2(-uTime * 0.16, uTime * 0.28);
  float w1 = sin(p1.x * 2.1 + noise2D(p1) * 2.8) * 0.5;
  float w2 = cos(p2.y * 2.6 + noise2D(p2) * 2.4) * 0.5;
  vec2 rippleGrad = vec2(w1 * 0.65 + w2 * 0.35, w2 * 0.85 - w1 * 0.35) * 0.011 * bassBoost * distFade;

  // 2. Expanding damped concentric wake ripples from low-swooping birds
  float wakeGlint = 0.0;
  for (int i = 0; i < ${MAX_WAKES}; i++) {
    vec4 wake = uWakes[i];
    if (wake.w > 0.001 && wake.z < 2.6) {
      vec2 d = vWorldPos.xz - wake.xy;
      float r = length(d);
      float ringRadius = 1.2 + wake.z * 9.5;
      float ringDist = r - ringRadius;
      float env = exp(-ringDist * ringDist * 0.18) * (1.0 - wake.z / 2.6) * wake.w;
      if (env > 0.002) {
        float wave = sin(ringDist * 2.4 - wake.z * 5.0);
        vec2 radialDir = d / max(r, 0.001);
        rippleGrad += radialDir * wave * env * 0.028 * distFade;
        wakeGlint += max(0.0, wave) * env * 0.18;
      }
    }
  }

  // Perturbed water surface normal
  vec3 N = normalize(vec3(-rippleGrad.x * 3.8, 1.0, -rippleGrad.y * 5.2));
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);

  // 3. Analytical reflected sky + Fresnel water depth blend
  vec3 reflectedSky = sampleAnalyticalReflectedSky(R);
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = mix(0.28, 0.94, pow(1.0 - ndotv, 2.6));
  vec3 waterBase = mix(uWaterDeep, reflectedSky * uWaterTint, fresnel);
  waterBase += uSunGlow * wakeGlint * (0.4 + 0.6 * fresnel);

  // 4. Composite half-res planar bird reflection (premultiplied alpha) over waterBase
  vec2 reflUv = clamp(baseUv + rippleGrad * vec2(1.0, 1.65), vec2(0.002), vec2(0.998));
  vec4 birdRefl = texture2D(uReflectionMap, reflUv);
  float birdReflStrength = mix(0.45, 0.86, fresnel) * 0.88;
  vec3 tintedBirdRgb = birdRefl.rgb * mix(vec3(1.0), uWaterTint, 0.35);
  vec3 color = waterBase * (1.0 - birdRefl.a * birdReflStrength) + tintedBirdRgb * birdReflStrength;

  // Soft horizon atmospheric mist blend at far edge of water plane
  float farBlend = smoothstep(0.86, 1.0, vPlaneUv.y);
  color = mix(color, mix(uSkyHorizon, uWaterTint * uSkyHorizon, 0.4), farBlend * 0.55);

  // 5. Organic marsh shoreline banks (left/right/bottom viewport margins) & swaying foreground reeds
  float bankNoise = noise2D(vec2(waterYFrac * 8.0, screenUv.x * 5.0 * uAspect)) * 0.12;
  float sideBank = smoothstep(0.76 - bankNoise - (1.0 - waterYFrac) * 0.16, 0.94 - bankNoise, edgeDist);
  float bottomBank = smoothstep(0.14 + bankNoise * 0.5, 0.02, waterYFrac);
  float bankMask = clamp(max(sideBank, bottomBank) * (0.55 + 0.45 * uReedDensity), 0.0, 1.0);
  color = mix(color, uReedColor, bankMask * 0.92);

  // Swaying foreground reed blades along bottom edge that occlude water reflection behind them
  if (waterYFrac < 0.34 && uReedDensity > 0.05) {
    float bladeCount = 56.0 * uAspect * uReedDensity;
    float sway = sin(uTime * 1.35 + screenUv.x * 18.0) * (0.008 + 0.005 * clamp(uBass, 0.0, 1.0)) * waterYFrac * 4.0;
    float bx = (screenUv.x + sway) * bladeCount;
    float cell = floor(bx);
    float fracX = fract(bx) - 0.5;
    float rnd = hash12(vec2(cell, 7.13));
    float edgeWeight = mix(0.32, 1.0, smoothstep(0.18, 0.78, edgeDist));
    float bladeH = (0.06 + rnd * 0.24) * edgeWeight * uReedDensity;
    if (waterYFrac < bladeH) {
      float taper = 1.0 - waterYFrac / max(bladeH, 0.001);
      float halfWidth = 0.08 + 0.22 * taper;
      float bladeMask = 1.0 - smoothstep(halfWidth * 0.6, halfWidth, abs(fracX));
      color = mix(color, uReedColor * 0.85, bladeMask * 0.96);
    }
  }

  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  color = clamp(color + dither, 0.0, 1.0);
  gl_FragColor = vec4(color, 1.0);
}
`;
