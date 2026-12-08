import { MAX_WAKES } from './stageConstants.ts';

/**
 * Shared atmospheric sky, perspective clouds, celestial bodies, and 3-layer
 * distant landscape evaluator used by both the Sky pass and the Water pass so
 * that mountains, trees, clouds, sun, and moon reflect seamlessly in the water.
 */
const STAGE_COMMON_GLSL = /* glsl */ `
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

float ridged1D(float x) {
  // Slight domain warp breaks symmetry so peaks look like real craggy ranges
  x += (noise1D(x * 0.65 + 4.2) - 0.5) * 0.85;
  float v = 0.0;
  float amp = 0.50;
  float weight = 1.0;
  for (int i = 0; i < 6; i++) {
    float n = 1.0 - abs(noise1D(x) * 2.0 - 1.0);
    n = n * n * weight;
    weight = clamp(n * 1.5, 0.18, 1.0);
    v += n * amp;
    x = x * 2.17 + 7.4;
    amp *= 0.50;
  }
  return v;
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

/**
 * Evaluates cloud density on a perspective-projected ceiling plane.
 */
float evalCloudDensity(vec2 cp, float coverage) {
  vec2 warp = vec2(
    fbm2D(cp * 0.52 + vec2(2.3, 1.7)),
    fbm2D(cp * 0.52 + vec2(7.1, 4.9))
  );
  float base = fbm2D(cp + (warp - 0.5) * 1.25);
  // Stretch FBM contrast around 0.5 so clouds form sculpted banks with clear sky gaps
  float threshold = mix(0.63, 0.41, clamp(coverage, 0.0, 1.0));
  return smoothstep(threshold, threshold + 0.16, base);
}

/**
 * Fine-grained organic deciduous woods: broad irregular groves & copses with
 * delicate multi-scale leafy crown texture (never giant repeating domes).
 */
float evalDeciduousCanopy(float tx, float seed) {
  // Broad irregular wooded hill/grove envelope with natural open marsh clearings
  float warp = (fbm1D(tx * 0.55 + seed * 1.7) - 0.5) * 1.4;
  float xw = tx + warp;
  float groveEnv = smoothstep(0.20, 0.72, fbm1D(xw * 0.48 + seed * 2.9));
  float massif = (0.28 + 0.72 * groveEnv) * (0.45 + 0.55 * fbm1D(xw * 1.35 + seed * 5.1));

  // Fine overlapping crown clusters at incommensurate scales (reads as real distant foliage)
  float c1 = noise1D(xw * 7.8 + seed * 3.7) * 0.34;
  float c2 = noise1D(xw * 16.3 + seed * 8.1) * 0.22;
  float c3 = noise1D(xw * 34.7 + seed * 13.3) * 0.11;
  // Occasional emergent willow/oak cluster
  float emergent = pow(max(0.0, noise1D(xw * 3.9 + seed * 6.4)), 3.2) * 0.42;

  return massif * (0.42 + c1 + c2 + c3 + emergent);
}

/**
 * Fine-grained distant alpine conifer forest: dense undulating wooded slopes
 * topped with hundreds of delicate, irregularly spaced spruce/pine tips
 * (reads like a real distant forest across a lake, never cartoon triangles).
 */
float evalConiferCanopy(float tx, float seed) {
  // Irregular forest stand height envelope (wooded headlands & quiet shoreline bays)
  float warp = (fbm1D(tx * 0.45 + seed * 2.1) - 0.5) * 1.6;
  float xw = tx + warp;
  float standEnv = smoothstep(0.14, 0.76, fbm1D(xw * 0.42 + seed * 3.3));
  float slopeMass = (0.30 + 0.70 * standEnv) * (0.50 + 0.50 * fbm1D(xw * 1.6 + seed * 7.1));

  // Multi-scale fine irregular spruce tips (jittered 3-neighbor check at high frequency)
  float tips = 0.0;
  float s1 = tx * 19.5;
  float b1 = floor(s1);
  for (int i = -1; i <= 1; i++) {
    float c = b1 + float(i);
    float r1 = hash11(c * 19.7 + seed * 4.1);
    float r2 = hash11(c * 37.3 + seed * 6.3);
    float r3 = hash11(c * 61.9 + seed * 2.7);
    float center = c + 0.5 + (r2 - 0.5) * 0.90;
    float halfW = 0.36 + r3 * 0.48;
    float d = abs(s1 - center) / halfW;
    if (d < 1.0) {
      tips = max(tips, pow(1.0 - d, 1.35) * (0.28 + 0.72 * r1));
    }
  }

  // Second finer layer at irrational ratio for dense natural forest fuzz
  float s2 = tx * 33.7 + 11.4;
  float b2 = floor(s2);
  for (int i = -1; i <= 1; i++) {
    float c = b2 + float(i);
    float r1 = hash11(c * 29.3 + seed * 8.9);
    float r2 = hash11(c * 47.1 + seed * 3.3);
    float center = c + 0.5 + (r2 - 0.5) * 0.92;
    float d = abs(s2 - center) / (0.42 + hash11(c * 13.7) * 0.38);
    if (d < 1.0) {
      tips = max(tips, pow(1.0 - d, 1.25) * (0.20 + 0.52 * r1));
    }
  }

  // High-frequency silhouette micro-roughness so treetops blend organically into the forest mass
  float fuzz = noise1D(xw * 58.0 + seed * 11.0) * 0.14;
  return slopeMass * (0.58 + 0.42 * tips + fuzz);
}

/**
 * Evaluates the complete sky, sun/moon/stars, perspective clouds, 3-layer
 * distant landscape, and low-lying horizon mist for normalized screen-x in [0,1]
 * and sky elevation skyT in [0,1] (0 = horizon, 1 = top of sky).
 * isReflection simplifies ultra-fine stars for cleaner water reflections.
 */
vec3 evalStageBackdrop(
  float x,
  float skyT,
  float skySpan,
  float time,
  float aspect,
  float audioEnergy,
  float bass,
  vec3 skyZenith,
  vec3 skyUpper,
  vec3 skyMid,
  vec3 skyHorizon,
  vec3 sunGlow,
  vec3 treelineColor,
  float treelineHeight,
  float treelineDensity,
  float sunX,
  float sunElevation,
  float cloudCoverage,
  float mistDensity,
  float mountainHeight,
  float treeStyle,
  float starVisibility,
  float moonPresence,
  float landscapeSeed,
  bool isReflection
) {
  float st = clamp(skyT, 0.0, 1.0);

  // 1. Atmospheric multi-stop dusk sky gradient
  vec3 col = mix(skyHorizon, skyMid, smoothstep(0.0, 0.25, st));
  col = mix(col, skyUpper, smoothstep(0.20, 0.60, st));
  col = mix(col, skyZenith, smoothstep(0.52, 1.0, st));

  // 2. Solar Mie scattering, warm horizon band, and subtle crepuscular rays
  // Fade out direct sun glare & rays smoothly once the sun drops below the horizon (night/twilight)
  float sunAbove = smoothstep(-0.045, 0.02, sunElevation);
  vec2 sunPos = vec2(sunX, max(sunElevation, -0.02));
  // Multiply vertical delta by skySpan so sun & moon discs are true 1:1 circles at every aspect/horizon
  vec2 dSun = vec2((x - sunPos.x) * aspect, (st - sunPos.y) * skySpan);
  float sunDist = length(dSun);

  float mieWide = exp(-sunDist * 2.15) * (0.28 + 0.12 * audioEnergy) * mix(0.18, 1.0, sunAbove);
  float mieCore = exp(-sunDist * 9.0) * (0.48 + 0.14 * audioEnergy) * sunAbove;
  float horizonScatter = exp(-st * 9.5) * (0.22 + 0.08 * bass) * exp(-abs(x - sunX) * 1.1) * mix(0.32, 1.0, sunAbove);
  col += sunGlow * (mieWide + mieCore + horizonScatter);

  // Crisp soft solar disc only when sun is above the horizon
  if (sunElevation > -0.005) {
    float disc = smoothstep(0.028, 0.011, sunDist) * smoothstep(-0.005, 0.018, sunElevation);
    col = mix(col, mix(sunGlow, vec3(1.0, 0.98, 0.92), 0.7), disc * 0.85);
  }

  // Subtle crepuscular god-rays only when the sun is near/above the horizon
  if (sunAbove > 0.02) {
    float rayAngle = atan(dSun.y, dSun.x);
    float rayNoise = noise1D(rayAngle * 6.0 + landscapeSeed) * 0.65 + noise1D(rayAngle * 13.0 - time * 0.03) * 0.35;
    float rayFade = exp(-sunDist * 3.0) * smoothstep(0.0, 0.10, st) * (1.0 - smoothstep(0.38, 0.78, st));
    col += sunGlow * smoothstep(0.42, 0.90, rayNoise) * rayFade * (0.055 + 0.045 * audioEnergy) * sunAbove;
  }

  // 3. Twilight stars & crescent moon (rendered in both sky and calm lake reflection!)
  if (starVisibility > 0.02 && st > 0.09) {
    vec2 starGrid = vec2(x * aspect, st * skySpan) * 125.0;
    vec2 cell = floor(starGrid);
    vec2 f = fract(starGrid) - 0.5;
    float rnd = hash12(cell + landscapeSeed * 3.1);
    if (rnd > 0.962) {
      vec2 jitter = (vec2(hash12(cell + 17.3), hash12(cell + 41.9)) - 0.5) * 0.62;
      vec2 delta = f - jitter;
      // Softly elongate reflected star glints vertically along water ripples
      if (isReflection) {
        delta.y *= 0.52;
      }
      float d = length(delta);
      float twinkle = 0.66 + 0.34 * sin(time * (1.6 + rnd * 3.5) + rnd * 62.8);
      float elevFade = smoothstep(0.09, 0.42, st);
      float radius = isReflection ? 0.14 : 0.11;
      float starMask = smoothstep(radius, 0.015, d) * elevFade * starVisibility * twinkle;
      float starBright = smoothstep(0.962, 1.0, rnd);
      vec3 starCol = mix(vec3(0.84, 0.90, 1.0), vec3(1.0, 0.95, 0.84), hash12(cell + 9.2));
      float reflGain = isReflection ? 0.92 : 1.0;
      col += starCol * starMask * (0.50 + 0.75 * starBright) * reflGain;
    }
  }

  // True circular crescent moon opposite the sun in twilight skies
  // Positioned at skyT = 0.48 so both the sky moon AND its rippled lake reflection sit cleanly in frame
  if (moonPresence > 0.05) {
    float moonX = sunX > 0.5 ? 0.24 : 0.76;
    vec2 moonPos = vec2(moonX, 0.48);
    vec2 dm = vec2((x - moonPos.x) * aspect, (st - moonPos.y) * skySpan);
    float mDist = length(dm);
    float softEdge = isReflection ? 0.0045 : 0.0025;
    float outerDisc = smoothstep(0.022 + softEdge * 0.5, 0.022 - softEdge * 0.5, mDist);
    float innerCut = smoothstep(0.0205 + softEdge * 0.5, 0.0205 - softEdge * 0.5, length(dm - vec2(0.0085, 0.0055)));
    float crescent = clamp(outerDisc - innerCut, 0.0, 1.0) * moonPresence;
    float moonHalo = exp(-mDist * 18.0) * 0.15 * moonPresence;
    col += vec3(0.84, 0.88, 1.0) * moonHalo;
    col = mix(col, vec3(0.96, 0.97, 1.0), crescent * (isReflection ? 0.86 : 0.94));
  }

  // 4. Perspective-projected volumetric-style dusk clouds
  if (cloudCoverage > 0.02 && st > 0.015) {
    float perspZ = 1.0 / (st + 0.12);
    vec2 wind = vec2(time * 0.016, time * 0.005) + vec2(landscapeSeed * 1.9, landscapeSeed * 0.7);
    vec2 cp = vec2((x - 0.5) * aspect * perspZ * 0.38, perspZ * 0.48) + wind;

    float cDens = evalCloudDensity(cp, cloudCoverage);

    // Directional sunset under-lighting: sample density toward the sun
    vec2 sunDir2D = normalize(vec2(sunX - x, max(0.06, sunElevation - st) - 0.18));
    float cTowardSun = evalCloudDensity(cp + sunDir2D * 0.28, cloudCoverage);
    float sunRim = clamp((cDens - cTowardSun) * 2.2 + 0.42, 0.0, 1.0);
    float forwardScatter = exp(-sunDist * 2.8) * (0.65 + 0.25 * audioEnergy) * mix(0.22, 1.0, sunAbove);

    // High thin cirrus wisps above main deck
    vec2 cirrusP = vec2((x - 0.5) * aspect * perspZ * 0.24, perspZ * 0.30) + wind * 1.45 + vec2(4.2, 8.8);
    float cirrus = smoothstep(0.56, 0.86, fbm2D(cirrusP * vec2(1.4, 2.8))) * smoothstep(0.22, 0.65, st) * 0.28 * cloudCoverage;

    vec3 cloudShadow = mix(skyZenith * 0.58, skyUpper * 0.68, smoothstep(0.68, 0.08, st));
    vec3 cloudLit = mix(skyMid, sunGlow, (0.64 + 0.30 * forwardScatter) * mix(0.35, 1.0, sunAbove));
    vec3 cloudRim = mix(sunGlow, vec3(1.0, 0.96, 0.86), 0.52);

    vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.18, 0.88, sunRim) * (0.48 + 0.52 * exp(-st * 1.25)));
    cloudCol += cloudRim * pow(sunRim, 2.0) * (0.28 + forwardScatter * 0.85) * mix(0.20, 1.0, sunAbove);

    // Fade clouds smoothly near the distant horizon so aerial haze blends them naturally
    float horizonFade = smoothstep(0.015, 0.14, st) * (1.0 - smoothstep(0.88, 1.0, st) * 0.30);
    col = mix(col, cloudCol, clamp(cDens * horizonFade * 0.92, 0.0, 0.92));
    col = mix(col, mix(skyMid, sunGlow, 0.52), cirrus * horizonFade);
  }

  // 5. Three-layer distant landscape with aerial perspective
  // Aspect-normalized horizontal coordinate so silhouettes never stretch on ultrawide monitors
  float worldX = (x - 0.5) * aspect * 4.2 + landscapeSeed * 2.1;
  // Open sightline dip near sun center so the sunset & flock reflection breathe
  float valleyDip = mix(0.46, 1.18, smoothstep(0.06, 0.52, abs(x - sunX)));

  // Layer 1: Far mountain / headland ridge (softly veiled in atmospheric scatter)
  float farProfile = mix(
    fbm1D(worldX * 0.38 + 3.1) * 0.65,
    ridged1D(worldX * 0.48 + 5.7) * 1.15,
    clamp(mountainHeight, 0.0, 1.0)
  );
  float farH = farProfile * (0.045 + 0.165 * mountainHeight) * mix(0.62, 1.15, smoothstep(0.04, 0.44, abs(x - sunX)));
  float farMask = 1.0 - smoothstep(farH - 0.004, farH + 0.004, st);
  float farSunWrap = exp(-abs(x - sunX) * 3.4) * 0.32;
  vec3 farCol = mix(treelineColor, mix(skyHorizon, skyMid, 0.35), 0.46 + farSunWrap * 0.35);
  // Subtle sunlit ridge crest rim
  float farRim = smoothstep(farH - 0.010, farH, st) * farMask * exp(-abs(x - sunX) * 2.4);
  farCol += sunGlow * farRim * 0.28;
  col = mix(col, farCol, farMask * 0.88);

  // Soft mist ribbon between far mountains and midground treeline
  float midMist = exp(-max(0.0, st - farH * 0.25) * 18.0) * mistDensity * 0.28;
  col = mix(col, mix(skyHorizon, sunGlow, 0.35), midMist * (1.0 - smoothstep(0.0, 0.18, st)));

  // Layer 2: Midground wooded ridge (organic jittered deciduous groves vs conifer stands)
  float tx = worldX * treelineDensity;
  float rollingBase = fbm1D(tx * 0.42 + 11.4 + landscapeSeed) * treelineHeight * 0.58;

  float deciduousH = evalDeciduousCanopy(tx, landscapeSeed) * treelineHeight * 0.76;
  float coniferH = evalConiferCanopy(tx, landscapeSeed) * treelineHeight * 0.82;

  float canopyH = mix(deciduousH, coniferH, clamp(treeStyle, 0.0, 1.0));
  float midTreeH = (rollingBase + canopyH) * valleyDip;
  float midTreeMask = 1.0 - smoothstep(midTreeH - 0.0024, midTreeH + 0.0024, st);
  vec3 midTreeCol = mix(treelineColor, skyHorizon, 0.16 + farSunWrap * 0.22);
  col = mix(col, midTreeCol, midTreeMask * 0.96);

  // Layer 3: Near dark shoreline spits extending subtly from left & right margins
  float edgeShore = smoothstep(0.16, 0.72, abs(x - 0.5) * 2.0);
  float spitH = (fbm1D(tx * 1.9 + 29.1) * 0.022 + noise1D(tx * 12.0) * 0.007) * (0.28 + 0.95 * edgeShore);
  float spitMask = 1.0 - smoothstep(spitH - 0.0018, spitH + 0.0018, st);
  col = mix(col, treelineColor * 0.78, spitMask);

  // 6. Low-lying drifting horizon mist hugging the water line
  float mistWave = fbm2D(vec2(worldX * 0.65 + time * 0.022, st * 9.0 + landscapeSeed));
  float lowMist = exp(-st * 16.0) * (0.45 + 0.55 * mistWave) * mistDensity * 0.42;
  vec3 mistCol = mix(skyHorizon, sunGlow, 0.38);
  col = mix(col, mistCol, clamp(lowMist, 0.0, 0.55));

  return col;
}
`;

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
uniform float uSunElevation;
uniform float uCloudCoverage;
uniform float uMistDensity;
uniform float uMountainHeight;
uniform float uTreeStyle;
uniform float uStarVisibility;
uniform float uMoonPresence;
uniform float uLandscapeSeed;

varying vec2 vUv;

${STAGE_COMMON_GLSL}

void main() {
  float hY = clamp(uHorizonScreenY, 0.05, 0.95);
  float skySpan = max(1.0 - hY, 0.001);
  float skyT = clamp((vUv.y - hY) / skySpan, 0.0, 1.0);

  vec3 col = evalStageBackdrop(
    vUv.x,
    skyT,
    skySpan,
    uTime,
    uAspect,
    clamp(uAudioEnergy, 0.0, 1.0),
    clamp(uBass, 0.0, 1.0),
    uSkyZenith,
    uSkyUpper,
    uSkyMid,
    uSkyHorizon,
    uSunGlow,
    uTreelineColor,
    uTreelineHeight,
    uTreelineDensity,
    uSunX,
    uSunElevation,
    uCloudCoverage,
    uMistDensity,
    uMountainHeight,
    uTreeStyle,
    uStarVisibility,
    uMoonPresence,
    uLandscapeSeed,
    false
  );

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
uniform vec3 uTreelineColor;
uniform float uTreelineHeight;
uniform float uTreelineDensity;
uniform float uSunX;
uniform float uSunElevation;
uniform float uCloudCoverage;
uniform float uMistDensity;
uniform float uMountainHeight;
uniform float uTreeStyle;
uniform float uStarVisibility;
uniform float uMoonPresence;
uniform float uWaterCalmness;
uniform float uLandscapeSeed;
uniform vec4 uWakes[${MAX_WAKES}];

varying vec4 vReflCoord;
varying vec4 vClipPos;
varying vec3 vWorldPos;
varying vec2 vPlaneUv;

${STAGE_COMMON_GLSL}

/**
 * Natural multi-octave wind-blown water wave height using rotated domains so
 * ripples look organic and never grid-aligned.
 */
float evalWaterHeight(vec2 xz, float time) {
  float h = 0.0;
  vec2 p1 = xz * vec2(0.085, 0.21) + vec2(time * 0.24, -time * 0.13);
  h += (noise2D(p1) - 0.5) * 0.52;

  vec2 p2 = (CLOUD_ROT * xz) * vec2(0.19, 0.36) + vec2(-time * 0.19, time * 0.26);
  h += (noise2D(p2) - 0.5) * 0.28;

  vec2 p3 = xz * vec2(0.42, 0.88) + vec2(time * 0.34, time * 0.42);
  h += (noise2D(p3) - 0.5) * 0.14;

  vec2 p4 = (CLOUD_ROT * xz) * vec2(0.95, 1.65) + vec2(-time * 0.48, -time * 0.32);
  h += (noise2D(p4) - 0.5) * 0.06;

  return h;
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

  // 1. Finite-difference gradient of multi-octave wind ripples
  float eps = 0.42;
  float hC = evalWaterHeight(vWorldPos.xz, uTime);
  float hX = evalWaterHeight(vWorldPos.xz + vec2(eps, 0.0), uTime);
  float hZ = evalWaterHeight(vWorldPos.xz + vec2(0.0, eps), uTime);
  vec2 rippleGrad = vec2((hX - hC) / eps, (hZ - hC) / eps) * 0.048 * waveAmp;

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
        rippleGrad += radialDir * wave * env * 0.032 * distFade;
        wakeGlint += max(0.0, wave) * env * 0.24;
      }
    }
  }

  // Perturbed water surface normal
  vec3 N = normalize(vec3(-rippleGrad.x * 4.4, 1.0, -rippleGrad.y * 6.2));

  // 3. Full reflected sky, clouds, mountains & treeline (aligned seamlessly at hY)
  float skySpan = max(1.0 - hY, 0.001);
  float mirrorDist = max(0.0, hY - screenUv.y);
  float reflSkyT = clamp(mirrorDist / skySpan + rippleGrad.y * 1.15, 0.0, 1.0);
  float reflX = clamp(screenUv.x + rippleGrad.x * 0.55, 0.0, 1.0);

  vec3 reflectedScene = evalStageBackdrop(
    reflX,
    reflSkyT,
    skySpan,
    uTime,
    uAspect,
    clamp(uAudioEnergy, 0.0, 1.0),
    clamp(uBass, 0.0, 1.0),
    uSkyZenith,
    uSkyUpper,
    uSkyMid,
    uSkyHorizon,
    uSunGlow,
    uTreelineColor,
    uTreelineHeight,
    uTreelineDensity,
    uSunX,
    uSunElevation,
    uCloudCoverage,
    uMistDensity,
    uMountainHeight,
    uTreeStyle,
    uStarVisibility,
    uMoonPresence,
    uLandscapeSeed,
    true
  );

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
