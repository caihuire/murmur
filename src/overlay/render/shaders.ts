import * as THREE from 'three';

export interface MurmurationUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uVisualMode: THREE.IUniform<number>;
  uTint: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  uVisibility: THREE.IUniform<number>;
  uBass: THREE.IUniform<number>;
  uMid: THREE.IUniform<number>;
  uHigh: THREE.IUniform<number>;
  uBeat: THREE.IUniform<number>;
  uArousal: THREE.IUniform<number>;
  uValence: THREE.IUniform<number>;
  uTime: THREE.IUniform<number>;
  uClipWaterY: THREE.IUniform<number>;
  uStageTint: THREE.IUniform<THREE.Color>;
  uStageTintStrength: THREE.IUniform<number>;
}

export const VERTEX_SHADER = /* glsl */ `
attribute float aWingSpan;
attribute float aWingSide;
attribute float aWingChord;

attribute float aFlapPhase;
attribute float aGlideBlend;
attribute float aBirdAlpha;
attribute float aBandIndex;
attribute float aSeed;

uniform float uBeat;
uniform float uTime;

varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying float vWingSpan;
varying float vBandIndex;
varying float vSeed;
varying float vBirdAlpha;
varying float vDepthFade;
varying vec3 vWorldPos;

void main() {
  vec3 pos = position;
  vec3 nLocal = normal;

  float isWing = abs(aWingSide);
  if (isWing > 0.5) {
    float glide = clamp(aGlideBlend, 0.0, 1.0);
    float flapAmp = mix(1.0, 0.09, glide);

    // 2-segment wing flex:
    // inner arm (0 -> 0.5) driven by sin(aFlapPhase),
    // outer primaries (0.5 -> 1.0) lag by 0.85 rad for organic feather whip.
    float innerT = clamp(aWingSpan * 2.0, 0.0, 1.0);
    float outerT = clamp((aWingSpan - 0.5) * 2.0, 0.0, 1.0);

    float innerWave = sin(aFlapPhase);
    float outerWave = sin(aFlapPhase - 0.85);

    float innerDy = innerWave * 0.34 * innerT * flapAmp;
    float outerDy = outerWave * 0.42 * outerT * flapAmp;

    // Gentle arched gull-wing silhouette during soaring glide
    float glideArch = (sin(aWingSpan * 2.65) * 0.14 - outerT * outerT * 0.09) * glide;

    // Subtle aeroelastic chordwise twist on wing strokes
    float chordTwist = cos(aFlapPhase - 0.45 * outerT) * 0.065 * aWingSpan * flapAmp * (0.5 - aWingChord);

    float dy = innerDy + outerDy + glideArch + chordTwist;
    pos.y += dy;

    // Spanwise foreshortening during steep wing strokes + backward sweep tuck on glide
    float bendMag = abs(innerDy + outerDy);
    pos.x -= aWingSide * (bendMag * 0.20 * aWingSpan + glide * 0.13 * aWingSpan);
    pos.z -= glide * (0.22 * aWingSpan + 0.10 * outerT);

    // Subtle wing normal tilt so wingbeats catch directional sky light dynamically
    float spanSlope = (innerWave * 0.34 * flapAmp + outerWave * 0.42 * flapAmp * smoothstep(0.45, 0.60, aWingSpan)) * aWingSide;
    nLocal = normalize(nLocal + vec3(-spanSlope * 0.65, 0.0, 0.0));
  }

  #ifdef USE_INSTANCING
    mat4 instMat = instanceMatrix;
  #else
    mat4 instMat = mat4(1.0);
  #endif

  vec4 worldPos = modelMatrix * instMat * vec4(pos, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * mat3(instMat) * nLocal);
  vec3 toCam = cameraPosition - worldPos.xyz;
  float camDist = length(toCam);
  vViewDir = toCam / max(camDist, 0.0001);
  vDepthFade = clamp((210.0 - camDist) / 135.0, 0.0, 1.0);

  vWingSpan = aWingSpan;
  vBandIndex = aBandIndex;
  vSeed = aSeed;
  vBirdAlpha = clamp(aBirdAlpha, 0.0, 1.0);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const FRAGMENT_SHADER = /* glsl */ `
uniform float uVisualMode;
uniform float uTint;
uniform float uOpacity;
uniform float uVisibility;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uBeat;
uniform float uArousal;
uniform float uValence;
uniform float uTime;

varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying float vWingSpan;
varying float vBandIndex;
varying float vSeed;
varying float vBirdAlpha;
varying float vDepthFade;
varying vec3 vWorldPos;

uniform float uClipWaterY;
uniform vec3 uStageTint;
uniform float uStageTintStrength;

void main() {
  if (vWorldPos.y < uClipWaterY) {
    discard;
  }

  vec3 N = normalize(vWorldNormal);
  if (!gl_FrontFacing) {
    N = -N;
  }
  vec3 V = normalize(vViewDir);

  float alphaBase = clamp(uOpacity * uVisibility * vBirdAlpha, 0.0, 1.0);
  if (alphaBase <= 0.001) {
    discard;
  }

  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(max(1.0 - ndotv, 0.0001), 2.4);

  if (uVisualMode < 0.5) {
    // --- Mode 0: Realistic Starlings ---
    vec3 skyDir = normalize(vec3(0.42, 0.84, 0.34));
    float skyDiff = dot(N, skyDir) * 0.5 + 0.5;
    float hemi = N.y * 0.5 + 0.5;

    // Specular grazing glint when birds bank toward sky light
    vec3 halfVec = normalize(skyDir + V);
    float spec = pow(max(dot(N, halfVec), 0.0001), 14.0) * 0.45;
    float wingEdge = smoothstep(0.35, 1.0, vWingSpan);

    // Dark plumage: glossy obsidian-to-graphite contrast with crisp silver-sky rim sheen,
    // subtle starling teal/amethyst iridescence, backlit wingtips, and smoky depth mist.
    vec3 darkShadow = vec3(0.055, 0.064, 0.088);
    vec3 darkLit = vec3(0.245, 0.285, 0.355);
    vec3 iridTint = mix(vec3(0.46, 0.64, 0.76), vec3(0.58, 0.48, 0.72), vSeed);
    vec3 silverRim = mix(vec3(0.76, 0.82, 0.90), iridTint, 0.42);

    vec3 darkPlumage = mix(darkShadow, darkLit, skyDiff * 0.74 + hemi * 0.26);
    darkPlumage += silverRim * (fresnel * 0.42 + spec * 0.65);
    darkPlumage += vec3(0.16, 0.19, 0.24) * wingEdge * (0.28 + 0.45 * fresnel);
    vec3 darkMist = vec3(0.32, 0.36, 0.44);
    darkPlumage = mix(darkMist, darkPlumage, mix(0.48, 1.0, vDepthFade));

    // Light plumage: soft silver-slate for dark/night wallpapers
    vec3 lightShadow = vec3(0.44, 0.48, 0.56);
    vec3 lightLit = vec3(0.84, 0.88, 0.94);
    vec3 lightPlumage = mix(lightShadow, lightLit, skyDiff * 0.75 + hemi * 0.25);
    lightPlumage += vec3(0.95, 0.97, 1.0) * (fresnel * 0.28 + spec * 0.36);

    vec3 color = mix(darkPlumage, lightPlumage, clamp(uTint, 0.0, 1.0));
    if (uStageTintStrength > 0.001) {
      float stageRim = fresnel * 0.65 + spec * 0.45 + wingEdge * 0.25;
      color = mix(color, color * 0.72 + uStageTint * (0.28 + 0.55 * stageRim), clamp(uStageTintStrength, 0.0, 1.0));
    }
    color = clamp(color, 0.0, 1.0);

    // Subtle atmospheric depth fade so distant layers soften while foreground ridges stay ink-black
    float starlingAlpha = alphaBase * mix(0.60, 1.0, vDepthFade);
    gl_FragColor = vec4(color * starlingAlpha, starlingAlpha);
  } else {
    // --- Mode 1: Luminous Birds ---
    // Palette across frequency bands:
    // Band 0 (Bass) -> Violet / Magenta
    // Band 1 (Mid)  -> Cyan / Teal
    // Band 2 (High) -> Warm Gold
    vec3 cBass = vec3(0.80, 0.20, 0.96);
    vec3 cMid = vec3(0.10, 0.88, 0.90);
    vec3 cHigh = vec3(1.00, 0.76, 0.24);

    float w0 = max(0.0, 1.0 - abs(vBandIndex - 0.0)) * (0.55 + 0.85 * uBass);
    float w1 = max(0.0, 1.0 - abs(vBandIndex - 1.0)) * (0.55 + 0.85 * uMid);
    float w2 = max(0.0, 1.0 - abs(vBandIndex - 2.0)) * (0.55 + 0.85 * uHigh);

    // Subtle live spectrum cross-bleed so whole flock shifts with music balance
    float totalW = w0 + w1 + w2 + 0.001;
    vec3 bandColor = (cBass * w0 + cMid * w1 + cHigh * w2) / totalW;

    vec3 globalShift = (cBass * (0.15 + uBass) + cMid * (0.15 + uMid) + cHigh * (0.15 + uHigh))
      / (0.45 + uBass + uMid + uHigh);
    vec3 baseHue = mix(bandColor, globalShift, 0.28 + 0.12 * sin(uTime * 0.8 + vSeed * 6.2831));

    // Mood-tinted Luminous palette: warm/melancholic -> deeper indigo-violet; bright/uplifting -> radiant cyan-gold
    vec3 moodWarm = vec3(0.42, 0.26, 0.88);
    vec3 moodBright = vec3(0.32, 0.94, 0.86);
    vec3 moodTint = mix(moodWarm, moodBright, clamp(uValence, 0.0, 1.0));
    baseHue = mix(baseHue, moodTint, 0.18);

    // Fresnel rim emissive glow + wingtip shimmer + beat pulse
    float rimGlow = pow(max(1.0 - ndotv, 0.0001), 1.85);
    float tipAccent = smoothstep(0.35, 1.0, vWingSpan) * 0.28;
    float beatBoost = 1.0 + 0.45 * clamp(uBeat, 0.0, 1.0) + 0.15 * clamp(uArousal, 0.0, 1.0);

    vec3 coreColor = baseHue * 0.48;
    vec3 rimColor = mix(baseHue, vec3(1.0), 0.32) * (0.95 + tipAccent) * beatBoost;
    vec3 finalColor = mix(coreColor, rimColor, clamp(rimGlow * 1.15 + tipAccent, 0.0, 1.0));

    float lumAlpha = clamp((0.40 + 0.60 * rimGlow + 0.14 * uBeat) * alphaBase, 0.0, 1.0);
    gl_FragColor = vec4(finalColor * lumAlpha, lumAlpha);
  }
}
`;

export function createMurmurationMaterial(): THREE.ShaderMaterial {
  const uniforms: MurmurationUniforms = {
    uVisualMode: { value: 0.0 },
    uTint: { value: 0.0 },
    uOpacity: { value: 0.92 },
    uVisibility: { value: 1.0 },
    uBass: { value: 0.0 },
    uMid: { value: 0.0 },
    uHigh: { value: 0.0 },
    uBeat: { value: 0.0 },
    uArousal: { value: 0.0 },
    uValence: { value: 0.5 },
    uTime: { value: 0.0 },
    uClipWaterY: { value: -9999.0 },
    uStageTint: { value: new THREE.Color(0.98, 0.72, 0.54) },
    uStageTintStrength: { value: 0.0 },
  };

  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    premultipliedAlpha: true,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: true,
    blending: THREE.NormalBlending,
  });
}
