import { MAX_WAKES } from './stageConstants.ts';

/**
 * Shared hash & 2D noise helpers used by the Cloud and Water shaders.
 */
const NOISE_COMMON_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float noise1D(float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), u);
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

const mat2 CLOUD_ROT = mat2(0.80, -0.60, 0.60, 0.80);

float fbm2D(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * noise2D(p);
    p = CLOUD_ROT * p * 2.03 + vec2(11.3, 5.7);
    amp *= 0.5;
  }
  return v;
}
`;

/**
 * Fullscreen quad vertex shader shared by the Cloud pass and Sky pass.
 * vUv.x = screen x in [0, 1], vUv.y = sky elevation st in [0, 1] (0 = horizon, 1 = top).
 */
export const SKY_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

/**
 * Quarter-resolution Cloud & Horizon Mist pass (updated at 30 Hz).
 * Packs 4 scalar channels into RGBA8:
 *   R = cDens (main cloud deck density)
 *   G = sunRim (directional sunset under-lighting factor)
 *   B = cirrus (high thin cirrus wisps)
 *   A = mistWave (drifting low-lying horizon mist noise, evaluated only for st < 0.35)
 */
export const CLOUD_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uAspect;
uniform float uSunX;
uniform float uSunElevation;
uniform float uCloudCoverage;
uniform float uMistDensity;
uniform float uLandscapeSeed;

varying vec2 vUv;

${NOISE_COMMON_GLSL}

float evalCloudDensity(vec2 cp, float coverage) {
  vec2 warp = vec2(
    fbm2D(cp * 0.52 + vec2(2.3, 1.7)),
    fbm2D(cp * 0.52 + vec2(7.1, 4.9))
  );
  float base = fbm2D(cp + (warp - 0.5) * 1.25);
  float threshold = mix(0.63, 0.41, clamp(coverage, 0.0, 1.0));
  return smoothstep(threshold, threshold + 0.16, base);
}

void main() {
  float x = vUv.x;
  float st = vUv.y;

  float cDens = 0.0;
  float sunRim = 0.42;
  float cirrus = 0.0;

  if (uCloudCoverage > 0.02 && st > 0.015) {
    float perspZ = 1.0 / (st + 0.12);
    vec2 wind = vec2(uTime * 0.016, uTime * 0.005) + vec2(uLandscapeSeed * 1.9, uLandscapeSeed * 0.7);
    vec2 cp = vec2((x - 0.5) * uAspect * perspZ * 0.38, perspZ * 0.48) + wind;

    cDens = evalCloudDensity(cp, uCloudCoverage);

    vec2 sunDir2D = normalize(vec2(uSunX - x, max(0.06, uSunElevation - st) - 0.18));
    float cTowardSun = evalCloudDensity(cp + sunDir2D * 0.28, uCloudCoverage);
    sunRim = clamp((cDens - cTowardSun) * 2.2 + 0.42, 0.0, 1.0);

    vec2 cirrusP = vec2((x - 0.5) * uAspect * perspZ * 0.24, perspZ * 0.30) + wind * 1.45 + vec2(4.2, 8.8);
    cirrus = smoothstep(0.56, 0.86, fbm2D(cirrusP * vec2(1.4, 2.8))) * smoothstep(0.22, 0.65, st) * 0.28 * uCloudCoverage;
  }

  float mistWave = 0.5;
  if (uMistDensity > 0.001 && st < 0.35) {
    float worldX = (x - 0.5) * uAspect * 4.2 + uLandscapeSeed * 2.1;
    mistWave = fbm2D(vec2(worldX * 0.65 + uTime * 0.022, st * 9.0 + uLandscapeSeed));
  }

  gl_FragColor = vec4(cDens, sunRim, cirrus, mistWave);
}
`;

/**
 * Sky Backdrop pass rendered into the sky-band FBO (covering only [horizon, top]).
 * Samples the quarter-res uCloudMap and pre-baked 1D uLandscapeLut, keeping
 * sun/moon/stars, 60 Hz audio-reactive sunset glow, and crisp silhouette edges
 * at full native resolution. The Water pass samples this FBO directly.
 */
export const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uCloudMap;
uniform sampler2D uLandscapeLut;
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
uniform float uSunX;
uniform float uSunElevation;
uniform float uCloudCoverage;
uniform float uMistDensity;
uniform float uStarVisibility;
uniform float uMoonPresence;
uniform float uLandscapeSeed;

varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float noise1D(float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), u);
}

void main() {
  float x = vUv.x;
  float st = vUv.y;
  float hY = clamp(uHorizonScreenY, 0.05, 0.95);
  float skySpan = max(1.0 - hY, 0.001);
  float audioEnergy = clamp(uAudioEnergy, 0.0, 1.0);
  float bass = clamp(uBass, 0.0, 1.0);

  // 1. Atmospheric multi-stop dusk sky gradient
  vec3 col = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.25, st));
  col = mix(col, uSkyUpper, smoothstep(0.20, 0.60, st));
  col = mix(col, uSkyZenith, smoothstep(0.52, 1.0, st));

  // 2. Solar Mie scattering, warm horizon band, and subtle crepuscular rays
  float sunAbove = smoothstep(-0.045, 0.02, uSunElevation);
  vec2 sunPos = vec2(uSunX, max(uSunElevation, -0.02));
  vec2 dSun = vec2((x - sunPos.x) * uAspect, (st - sunPos.y) * skySpan);
  float sunDist = length(dSun);

  float mieWide = exp(-sunDist * 2.15) * (0.28 + 0.12 * audioEnergy) * mix(0.18, 1.0, sunAbove);
  float mieCore = exp(-sunDist * 9.0) * (0.48 + 0.14 * audioEnergy) * sunAbove;
  float horizonScatter = exp(-st * 9.5) * (0.22 + 0.08 * bass) * exp(-abs(x - uSunX) * 1.1) * mix(0.32, 1.0, sunAbove);
  col += uSunGlow * (mieWide + mieCore + horizonScatter);

  // Crisp soft solar disc only when sun is above the horizon
  if (uSunElevation > -0.005) {
    float disc = smoothstep(0.028, 0.011, sunDist) * smoothstep(-0.005, 0.018, uSunElevation);
    col = mix(col, mix(uSunGlow, vec3(1.0, 0.98, 0.92), 0.7), disc * 0.85);
  }

  // Subtle crepuscular god-rays only when the sun is near/above the horizon
  if (sunAbove > 0.02) {
    float rayAngle = atan(dSun.y, dSun.x);
    float rayNoise = noise1D(rayAngle * 6.0 + uLandscapeSeed) * 0.65 + noise1D(rayAngle * 13.0 - uTime * 0.03) * 0.35;
    float rayFade = exp(-sunDist * 3.0) * smoothstep(0.0, 0.10, st) * (1.0 - smoothstep(0.38, 0.78, st));
    col += uSunGlow * smoothstep(0.42, 0.90, rayNoise) * rayFade * (0.055 + 0.045 * audioEnergy) * sunAbove;
  }

  // 3. Twilight stars & crescent moon
  if (uStarVisibility > 0.02 && st > 0.09) {
    vec2 starGrid = vec2(x * uAspect, st * skySpan) * 125.0;
    vec2 cell = floor(starGrid);
    vec2 f = fract(starGrid) - 0.5;
    float rnd = hash12(cell + uLandscapeSeed * 3.1);
    if (rnd > 0.962) {
      vec2 jitter = (vec2(hash12(cell + 17.3), hash12(cell + 41.9)) - 0.5) * 0.62;
      float d = length(f - jitter);
      float twinkle = 0.66 + 0.34 * sin(uTime * (1.6 + rnd * 3.5) + rnd * 62.8);
      float elevFade = smoothstep(0.09, 0.42, st);
      float starMask = smoothstep(0.11, 0.015, d) * elevFade * uStarVisibility * twinkle;
      float starBright = smoothstep(0.962, 1.0, rnd);
      vec3 starCol = mix(vec3(0.84, 0.90, 1.0), vec3(1.0, 0.95, 0.84), hash12(cell + 9.2));
      col += starCol * starMask * (0.50 + 0.75 * starBright);
    }
  }

  if (uMoonPresence > 0.05) {
    float moonX = uSunX > 0.5 ? 0.24 : 0.76;
    vec2 moonPos = vec2(moonX, 0.48);
    vec2 dm = vec2((x - moonPos.x) * uAspect, (st - moonPos.y) * skySpan);
    float mDist = length(dm);
    float softEdge = 0.0025;
    float outerDisc = smoothstep(0.022 + softEdge * 0.5, 0.022 - softEdge * 0.5, mDist);
    float innerCut = smoothstep(0.0205 + softEdge * 0.5, 0.0205 - softEdge * 0.5, length(dm - vec2(0.0085, 0.0055)));
    float crescent = clamp(outerDisc - innerCut, 0.0, 1.0) * uMoonPresence;
    float moonHalo = exp(-mDist * 18.0) * 0.15 * uMoonPresence;
    col += vec3(0.84, 0.88, 1.0) * moonHalo;
    col = mix(col, vec3(0.96, 0.97, 1.0), crescent * 0.94);
  }

  // 4. Composite quarter-res clouds with full-rate 60 Hz sunset & audio lighting
  vec4 cloudData = texture2D(uCloudMap, vUv);
  if (uCloudCoverage > 0.02 && st > 0.015) {
    float cDens = cloudData.r;
    float sunRim = cloudData.g;
    float cirrus = cloudData.b;
    float forwardScatter = exp(-sunDist * 2.8) * (0.65 + 0.25 * audioEnergy) * mix(0.22, 1.0, sunAbove);

    vec3 cloudShadow = mix(uSkyZenith * 0.58, uSkyUpper * 0.68, smoothstep(0.68, 0.08, st));
    vec3 cloudLit = mix(uSkyMid, uSunGlow, (0.64 + 0.30 * forwardScatter) * mix(0.35, 1.0, sunAbove));
    vec3 cloudRim = mix(uSunGlow, vec3(1.0, 0.96, 0.86), 0.52);

    vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.18, 0.88, sunRim) * (0.48 + 0.52 * exp(-st * 1.25)));
    cloudCol += cloudRim * pow(sunRim, 2.0) * (0.28 + forwardScatter * 0.85) * mix(0.20, 1.0, sunAbove);

    float horizonFade = smoothstep(0.015, 0.14, st) * (1.0 - smoothstep(0.88, 1.0, st) * 0.30);
    col = mix(col, cloudCol, clamp(cDens * horizonFade * 0.92, 0.0, 0.92));
    col = mix(col, mix(uSkyMid, uSunGlow, 0.52), cirrus * horizonFade);
  }

  // 5. Three-layer distant landscape from pre-baked 1D LUT (1 texture fetch)
  if (st < 0.45) {
    vec4 land = texture2D(uLandscapeLut, vec2(x, 0.5));
    float farH = land.r;
    float midTreeH = land.g;
    float spitH = land.b;
    float farSunWrap = exp(-abs(x - uSunX) * 3.4) * 0.32;

    // Layer 1: Far mountain / headland ridge
    float farMask = 1.0 - smoothstep(farH - 0.004, farH + 0.004, st);
    vec3 farCol = mix(uTreelineColor, mix(uSkyHorizon, uSkyMid, 0.35), 0.46 + farSunWrap * 0.35);
    float farRim = smoothstep(farH - 0.010, farH, st) * farMask * exp(-abs(x - uSunX) * 2.4);
    farCol += uSunGlow * farRim * 0.28;
    col = mix(col, farCol, farMask * 0.88);

    // Soft mist ribbon between far mountains and midground treeline
    float midMist = exp(-max(0.0, st - farH * 0.25) * 18.0) * uMistDensity * 0.28;
    col = mix(col, mix(uSkyHorizon, uSunGlow, 0.35), midMist * (1.0 - smoothstep(0.0, 0.18, st)));

    // Layer 2: Midground wooded ridge
    float midTreeMask = 1.0 - smoothstep(midTreeH - 0.0024, midTreeH + 0.0024, st);
    vec3 midTreeCol = mix(uTreelineColor, uSkyHorizon, 0.16 + farSunWrap * 0.22);
    col = mix(col, midTreeCol, midTreeMask * 0.96);

    // Layer 3: Near dark shoreline spits
    float spitMask = 1.0 - smoothstep(spitH - 0.0018, spitH + 0.0018, st);
    col = mix(col, uTreelineColor * 0.78, spitMask);

    // 6. Low-lying drifting horizon mist hugging the water line
    if (uMistDensity > 0.001 && st < 0.35) {
      float lowMist = exp(-st * 16.0) * (0.45 + 0.55 * cloudData.a) * uMistDensity * 0.42;
      vec3 mistCol = mix(uSkyHorizon, uSunGlow, 0.38);
      col = mix(col, mistCol, clamp(lowMist, 0.0, 0.55));
    }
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
uniform sampler2D uSkyMap;
uniform float uTime;
uniform float uAspect;
uniform float uHorizonScreenY;
uniform float uBass;
uniform float uAudioEnergy;
uniform vec3 uSkyHorizon;
uniform vec3 uSunGlow;
uniform vec3 uWaterTint;
uniform vec3 uWaterDeep;
uniform float uSunX;
uniform float uSunElevation;
uniform float uMistDensity;
uniform float uMoonPresence;
uniform float uWaterCalmness;
uniform float uLandscapeSeed;
uniform int uActiveWakeCount;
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

/**
 * Analytic gradient of 2D value noise (1 pass instead of 3 finite-difference evaluations).
 */
vec2 noise2DGrad(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;
  return du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
}

const mat2 CLOUD_ROT = mat2(0.80, -0.60, 0.60, 0.80);

/**
 * Analytic gradient of multi-octave wind-blown water waves.
 */
vec2 evalWaterGrad(vec2 xz, float time) {
  vec2 g = vec2(0.0);
  vec2 rotXz = CLOUD_ROT * xz;

  vec2 s1 = vec2(0.085, 0.21);
  g += noise2DGrad(xz * s1 + vec2(time * 0.24, -time * 0.13)) * s1 * 0.52;

  vec2 s2 = vec2(0.19, 0.36);
  g += (noise2DGrad(rotXz * s2 + vec2(-time * 0.19, time * 0.26)) * s2) * CLOUD_ROT * 0.28;

  vec2 s3 = vec2(0.42, 0.88);
  g += noise2DGrad(xz * s3 + vec2(time * 0.34, time * 0.42)) * s3 * 0.14;

  vec2 s4 = vec2(0.95, 1.65);
  g += (noise2DGrad(rotXz * s4 + vec2(-time * 0.48, -time * 0.32)) * s4) * CLOUD_ROT * 0.06;

  return g;
}

void main() {
  vec2 baseUv = vReflCoord.xy / max(vReflCoord.w, 0.0001);
  vec2 screenUv = (vClipPos.xy / max(vClipPos.w, 0.0001)) * 0.5 + 0.5;
  float hY = clamp(uHorizonScreenY, 0.05, 0.95);

  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 0.0001);

  // Distance attenuation prevents far-horizon shimmering aliasing
  float distFade = clamp(1.0 - (camDist - 52.0) / 195.0, 0.12, 1.0);

  // Organic wind-lane patches: calm glassy streaks alternating with rippled breeze patches
  float windPatch = smoothstep(0.24, 0.78, noise2D(vWorldPos.xz * vec2(0.018, 0.032) + vec2(uTime * 0.025, 0.0) + uLandscapeSeed));
  float calmnessScale = mix(1.25, 0.48, clamp(uWaterCalmness, 0.0, 1.0));
  float bassBoost = 1.0 + 0.45 * clamp(uBass, 0.0, 1.0);
  float waveAmp = calmnessScale * mix(0.42, 1.15, windPatch) * bassBoost * distFade;

  // 1. Analytic gradient of multi-octave wind ripples
  vec2 rippleGrad = evalWaterGrad(vWorldPos.xz, uTime) * 0.048 * waveAmp;

  // 2. Expanding damped concentric wake ripples from low-swooping birds (skipped when idle)
  float wakeGlint = 0.0;
  if (uActiveWakeCount > 0) {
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
          rippleGrad += radialDir * wave * env * 0.032 * distFade;
          wakeGlint += max(0.0, wave) * env * 0.24;
        }
      }
    }
  }

  // Perturbed water surface normal
  vec3 N = normalize(vec3(-rippleGrad.x * 4.4, 1.0, -rippleGrad.y * 6.2));

  // 3. Reflected sky, clouds, mountains & treeline sampled directly from the Sky FBO
  float skySpan = max(1.0 - hY, 0.001);
  float mirrorDist = max(0.0, hY - screenUv.y);
  float reflSkyT = clamp(mirrorDist / skySpan + rippleGrad.y * 1.15, 0.0, 1.0);
  float reflX = clamp(screenUv.x + rippleGrad.x * 0.55, 0.0, 1.0);

  vec3 reflectedScene = texture2D(uSkyMap, vec2(reflX, reflSkyT)).rgb;

  // Subtle reflection darkening & warm water absorption
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = mix(0.32, 0.96, pow(1.0 - ndotv, 2.8));
  vec3 waterBase = mix(uWaterDeep, reflectedScene * mix(vec3(1.0), uWaterTint, 0.55), fresnel);

  // 4. Glittering specular sun-path (when sun is up) or delicate silver moon-path (at night)
  float sunAbove = smoothstep(-0.045, 0.02, uSunElevation);
  if (sunAbove > 0.01) {
    float sunAzimuth = (uSunX - 0.5) * 1.35 * uAspect * 0.56;
    vec3 L = normalize(vec3(sunAzimuth, max(0.05, 0.08 + uSunElevation * 1.1), -1.0));
    vec3 H = normalize(L + V);
    float ndoth = max(dot(N, H), 0.0);
    float glintSharp = pow(ndoth, 210.0) * (1.35 + 0.45 * clamp(uAudioEnergy, 0.0, 1.0));
    float glintBroad = pow(ndoth, 34.0) * 0.24;
    float sunPathMask = exp(-abs(screenUv.x - uSunX) * 4.5);
    waterBase += uSunGlow * (glintSharp * (0.45 + 0.55 * windPatch) + glintBroad) * sunPathMask * distFade * sunAbove;
  }
  if (uMoonPresence > 0.05) {
    float moonX = uSunX > 0.5 ? 0.24 : 0.76;
    float moonAzimuth = (moonX - 0.5) * 1.35 * uAspect * 0.56;
    vec3 Lm = normalize(vec3(moonAzimuth, 0.26, -1.0));
    vec3 Hm = normalize(Lm + V);
    float ndothM = max(dot(N, Hm), 0.0);
    float moonSparkle = pow(ndothM, 210.0) * 0.42 + pow(ndothM, 34.0) * 0.06;
    float moonPathMask = exp(-abs(screenUv.x - moonX) * 6.5);
    waterBase += vec3(0.84, 0.88, 1.0) * moonSparkle * moonPathMask * distFade * uMoonPresence;
  }
  waterBase += uSunGlow * wakeGlint * (0.45 + 0.55 * fresnel);

  // 5. Composite half-res planar bird reflection (premultiplied alpha) over waterBase
  vec2 reflUv = clamp(baseUv + rippleGrad * vec2(1.0, 1.75), vec2(0.002), vec2(0.998));
  vec4 birdRefl = texture2D(uReflectionMap, reflUv);
  float birdReflStrength = mix(0.46, 0.88, fresnel) * 0.88;
  vec3 tintedBirdRgb = birdRefl.rgb * mix(vec3(1.0), uWaterTint, 0.35);
  vec3 color = waterBase * (1.0 - birdRefl.a * birdReflStrength) + tintedBirdRgb * birdReflStrength;

  // Soft atmospheric horizon mist blend right at the far shoreline edge
  float farBlend = smoothstep(0.88, 1.0, vPlaneUv.y);
  color = mix(color, mix(uSkyHorizon, uWaterTint * uSkyHorizon, 0.35), farBlend * (0.38 + 0.25 * uMistDensity));

  // Subtle natural water depth darkening near the very bottom foreground edge
  float nearDepth = smoothstep(0.16, 0.0, screenUv.y);
  color = mix(color, uWaterDeep * 0.65, nearDepth * 0.35);

  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  color = clamp(color + dither, 0.0, 1.0);
  gl_FragColor = vec4(color, 1.0);
}
`;
