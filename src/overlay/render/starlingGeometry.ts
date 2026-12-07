import * as THREE from 'three';

export interface StarlingGeometryStats {
  vertexCount: number;
  triangleCount: number;
}

/**
 * Builds a procedural sculpted 3D starling BufferGeometry (~90 triangles).
 *
 * Local coordinate convention:
 * - +Z: forward (beak tip at +Z, tail at -Z)
 * - +Y: dorsal (up)
 * - +X / -X: right / left wings
 *
 * Custom vertex attributes:
 * - aWingSpan: 0.0 (body / shoulder) -> 0.5 (wrist) -> 1.0 (primary tip)
 * - aWingSide: -1.0 (left wing), 0.0 (body/tail), +1.0 (right wing)
 * - aWingChord: 0.0 (trailing edge) -> 1.0 (leading edge), 0.5 for body/tail
 */
export function createStarlingGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const wingSpan: number[] = [];
  const wingSide: number[] = [];
  const wingChord: number[] = [];
  const indices: number[] = [];

  const pushVertex = (
    x: number,
    y: number,
    z: number,
    span: number,
    side: number,
    chord: number,
  ): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    wingSpan.push(span);
    wingSide.push(side);
    wingChord.push(chord);
    return idx;
  };

  // --- 1. Body: Pointed Beak -> Rounded Head -> Plump Torso -> Tapered Rump (52 tris) ---
  // Beak tip (+Z)
  const beakTip = pushVertex(0.0, 0.028, 0.78, 0.0, 0.0, 0.5);

  // Beak base (4 vertices, diamond cross-section, CCW looking from +Z toward -Z)
  const beakBaseStart = positions.length / 3;
  pushVertex(0.0, 0.068, 0.55, 0.0, 0.0, 0.5);   // top
  pushVertex(-0.036, 0.036, 0.55, 0.0, 0.0, 0.5); // left
  pushVertex(0.0, 0.002, 0.55, 0.0, 0.0, 0.5);   // bottom
  pushVertex(0.036, 0.036, 0.55, 0.0, 0.0, 0.5);  // right

  for (let k = 0; k < 4; k++) {
    const next = (k + 1) % 4;
    indices.push(beakTip, beakBaseStart + k, beakBaseStart + next);
  }

  // Lofted 6-vertex rings from head to rump
  interface BodyRing {
    z: number;
    cy: number;
    rx: number;
    ryTop: number;
    ryBot: number;
  }

  const rings: BodyRing[] = [
    { z: 0.41, cy: 0.052, rx: 0.095, ryTop: 0.088, ryBot: 0.072 }, // Head
    { z: 0.19, cy: 0.015, rx: 0.132, ryTop: 0.110, ryBot: 0.105 }, // Chest / Shoulder
    { z: -0.05, cy: -0.004, rx: 0.145, ryTop: 0.118, ryBot: 0.122 }, // Mid-torso / Belly
    { z: -0.34, cy: 0.004, rx: 0.078, ryTop: 0.055, ryBot: 0.052 }, // Rump
  ];

  // Angles chosen so ring starts at top and winds CCW when viewed from +Z:
  // (top, upper-left, lower-left, bottom, lower-right, upper-right)
  const ringStarts: number[] = [];
  for (const r of rings) {
    ringStarts.push(positions.length / 3);
    for (let k = 0; k < 6; k++) {
      const theta = (k / 6) * Math.PI * 2;
      const sx = -Math.sin(theta);
      const sy = Math.cos(theta);
      const ry = sy >= 0 ? r.ryTop : r.ryBot;
      pushVertex(sx * r.rx, r.cy + sy * ry, r.z, 0.0, 0.0, 0.5);
    }
  }

  // Transition Beak base (4 verts) -> Head ring (6 verts): 10 triangles
  const h0 = ringStarts[0];
  const b0 = beakBaseStart;
  // Top-left quadrant
  indices.push(b0 + 0, h0 + 0, h0 + 1);
  indices.push(b0 + 0, h0 + 1, b0 + 1);
  indices.push(b0 + 1, h0 + 1, h0 + 2);
  // Bottom-left quadrant
  indices.push(b0 + 1, h0 + 2, h0 + 3);
  indices.push(b0 + 1, h0 + 3, b0 + 2);
  // Bottom-right quadrant
  indices.push(b0 + 2, h0 + 3, h0 + 4);
  indices.push(b0 + 2, h0 + 4, b0 + 3);
  // Top-right quadrant
  indices.push(b0 + 3, h0 + 4, h0 + 5);
  indices.push(b0 + 3, h0 + 5, b0 + 0);
  indices.push(b0 + 0, h0 + 5, h0 + 0);

  // Lofted 6-vertex body rings (3 segments * 12 = 36 tris)
  for (let r = 0; r < ringStarts.length - 1; r++) {
    const a = ringStarts[r];
    const b = ringStarts[r + 1];
    for (let k = 0; k < 6; k++) {
      const kNext = (k + 1) % 6;
      indices.push(a + k, b + k, b + kNext);
      indices.push(a + k, b + kNext, a + kNext);
    }
  }

  // Close rump ring (6 verts -> 4 triangles fan facing -Z)
  const rump = ringStarts[ringStarts.length - 1];
  for (let k = 1; k < 5; k++) {
    indices.push(rump + 0, rump + k + 1, rump + k);
  }

  // --- 2. Fanned & Notched Tail (10 tris, outward normal +Y) ---
  // Root row (3 verts) embedded at rump
  const tailRoot = positions.length / 3;
  pushVertex(-0.048, 0.006, -0.32, 0.0, 0.0, 0.5);
  pushVertex(0.0, 0.012, -0.32, 0.0, 0.0, 0.5);
  pushVertex(0.048, 0.006, -0.32, 0.0, 0.0, 0.5);

  // Mid row (3 verts)
  const tailMid = positions.length / 3;
  pushVertex(-0.115, 0.010, -0.54, 0.0, 0.0, 0.5);
  pushVertex(0.0, 0.020, -0.54, 0.0, 0.0, 0.5);
  pushVertex(0.115, 0.010, -0.54, 0.0, 0.0, 0.5);

  // Tip row (5 verts with characteristic starling center notch)
  const tailTip = positions.length / 3;
  pushVertex(-0.185, 0.002, -0.76, 0.0, 0.0, 0.5);
  pushVertex(-0.088, 0.010, -0.74, 0.0, 0.0, 0.5);
  pushVertex(0.0, 0.016, -0.68, 0.0, 0.0, 0.5);
  pushVertex(0.088, 0.010, -0.74, 0.0, 0.0, 0.5);
  pushVertex(0.185, 0.002, -0.76, 0.0, 0.0, 0.5);

  // Winding for +Y normal: (+X) cross (-Z) = +Y
  indices.push(tailRoot + 0, tailRoot + 1, tailMid + 1);
  indices.push(tailRoot + 0, tailMid + 1, tailMid + 0);
  indices.push(tailRoot + 1, tailRoot + 2, tailMid + 2);
  indices.push(tailRoot + 1, tailMid + 2, tailMid + 1);

  // Mid -> Tip (6 tris, +Y normal)
  indices.push(tailMid + 0, tailTip + 1, tailTip + 0);
  indices.push(tailMid + 0, tailMid + 1, tailTip + 1);
  indices.push(tailMid + 1, tailTip + 2, tailTip + 1);
  indices.push(tailMid + 1, tailTip + 3, tailTip + 2);
  indices.push(tailMid + 1, tailMid + 2, tailTip + 3);
  indices.push(tailMid + 2, tailTip + 4, tailTip + 3);

  // --- 3. Cambered 2-Segment Left & Right Wings (15 tris per wing = 30 tris) ---
  interface WingStation {
    span: number;
    absX: number;
    zLead: number;
    zTrail: number;
    yLead: number;
    yMid: number;
    yTrail: number;
    twoVerts?: boolean;
  }

  const wingStations: WingStation[] = [
    // Shoulder (inner arm root)
    { span: 0.0, absX: 0.095, zLead: 0.21, zTrail: -0.22, yLead: 0.038, yMid: 0.068, yTrail: 0.022 },
    // Inner mid-arm
    { span: 0.25, absX: 0.34, zLead: 0.24, zTrail: -0.20, yLead: 0.052, yMid: 0.084, yTrail: 0.032 },
    // Wrist (outer elbow joint at aWingSpan = 0.50)
    { span: 0.50, absX: 0.60, zLead: 0.26, zTrail: -0.15, yLead: 0.048, yMid: 0.076, yTrail: 0.030 },
    // Outer primary mid (swept back)
    { span: 0.76, absX: 0.90, zLead: 0.09, zTrail: -0.23, yLead: 0.026, yMid: 0.044, yTrail: 0.016 },
    // Tapered primary tip (aWingSpan = 1.0)
    { span: 1.0, absX: 1.18, zLead: -0.16, zTrail: -0.31, yLead: 0.008, yMid: 0.008, yTrail: 0.004, twoVerts: true },
  ];

  const buildWing = (side: -1 | 1): void => {
    const stationStarts: number[] = [];

    for (const st of wingStations) {
      stationStarts.push(positions.length / 3);
      const x = side * st.absX;
      if (st.twoVerts) {
        // Trailing tip, Leading tip
        pushVertex(x, st.yTrail, st.zTrail, st.span, side, 0.0);
        pushVertex(x, st.yLead, st.zLead, st.span, side, 1.0);
      } else {
        // Trailing edge (chord 0.0), Mid camber (chord 0.5), Leading edge (chord 1.0)
        const zMid = st.zTrail + (st.zLead - st.zTrail) * 0.55;
        pushVertex(x, st.yTrail, st.zTrail, st.span, side, 0.0);
        pushVertex(x, st.yMid, zMid, st.span, side, 0.5);
        pushVertex(x, st.yLead, st.zLead, st.span, side, 1.0);
      }
    }

    // Connect stations 0->1, 1->2, 2->3 (3 verts each -> 2 quads = 4 tris per span)
    for (let s = 0; s < 3; s++) {
      const a = stationStarts[s];
      const b = stationStarts[s + 1];
      for (let c = 0; c < 2; c++) {
        if (side === 1) {
          // Right wing (+X): outward normal +Y requires CCW from above:
          // (inner_trail, outer_trail, outer_lead) -> (a+c, b+c, b+c+1) has +X x +Z = -Y!
          // Wait: (+X) cross (+Z) = (1,0,0) x (0,0,1) = (0,-1,0) = -Y!
          // So for +Y normal on right wing: (a+c, b+c+1, b+c) and (a+c, a+c+1, b+c+1)
          indices.push(a + c, b + c + 1, b + c);
          indices.push(a + c, a + c + 1, b + c + 1);
        } else {
          // Left wing (-X): (-X) cross (+Z) = (0,+1,0) = +Y!
          indices.push(a + c, b + c, b + c + 1);
          indices.push(a + c, b + c + 1, a + c + 1);
        }
      }
    }

    // Connect station 3 (3 verts: trail, mid, lead) -> station 4 (2 verts: trail, lead): 3 tris
    const s3 = stationStarts[3];
    const s4 = stationStarts[4];
    if (side === 1) {
      indices.push(s3 + 0, s3 + 1, s4 + 0);
      indices.push(s3 + 1, s4 + 1, s4 + 0);
      indices.push(s3 + 1, s3 + 2, s4 + 1);
    } else {
      indices.push(s3 + 0, s4 + 0, s3 + 1);
      indices.push(s3 + 1, s4 + 0, s4 + 1);
      indices.push(s3 + 1, s4 + 1, s3 + 2);
    }
  };

  buildWing(-1);
  buildWing(1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aWingSpan', new THREE.Float32BufferAttribute(wingSpan, 1));
  geometry.setAttribute('aWingSide', new THREE.Float32BufferAttribute(wingSide, 1));
  geometry.setAttribute('aWingChord', new THREE.Float32BufferAttribute(wingChord, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  return geometry;
}

/**
 * Builds a lightweight 14-triangle flapping starling silhouette mesh for high-density
 * murmurations (up to 12,000 birds at 60 FPS on integrated GPUs).
 * Uses the exact same vertex attributes (aWingSpan, aWingSide, aWingChord) so the
 * 2-segment wing-flex vertex shader drives it seamlessly.
 */
export function createCompactStarlingGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const wingSpan: number[] = [];
  const wingSide: number[] = [];
  const wingChord: number[] = [];
  const indices: number[] = [];

  const pushVertex = (
    x: number,
    y: number,
    z: number,
    span: number,
    side: number,
    chord: number,
  ): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    wingSpan.push(span);
    wingSide.push(side);
    wingChord.push(chord);
    return idx;
  };

  // Sleek diamond body + forked tail (6 tris)
  const beak = pushVertex(0.0, 0.025, 0.78, 0.0, 0.0, 0.5);
  const dorsal = pushVertex(0.0, 0.11, 0.08, 0.0, 0.0, 0.5);
  const belly = pushVertex(0.0, -0.09, 0.05, 0.0, 0.0, 0.5);
  const leftBody = pushVertex(-0.13, 0.01, 0.08, 0.0, 0.0, 0.5);
  const rightBody = pushVertex(0.13, 0.01, 0.08, 0.0, 0.0, 0.5);
  const rump = pushVertex(0.0, 0.008, -0.36, 0.0, 0.0, 0.5);
  const tailL = pushVertex(-0.18, 0.004, -0.76, 0.0, 0.0, 0.5);
  const tailMid = pushVertex(0.0, 0.014, -0.66, 0.0, 0.0, 0.5);
  const tailR = pushVertex(0.18, 0.004, -0.76, 0.0, 0.0, 0.5);

  indices.push(
    beak, leftBody, dorsal,
    beak, dorsal, rightBody,
    beak, belly, leftBody,
    beak, rightBody, belly,
    dorsal, leftBody, rump,
    dorsal, rump, rightBody,
    rump, tailL, tailMid,
    rump, tailMid, tailR,
  );

  // 2-segment wings (3 tris per wing = 6 tris; total 14 tris)
  const buildWing = (side: -1 | 1): void => {
    const rootLead = pushVertex(side * 0.10, 0.04, 0.22, 0.0, side, 1.0);
    const rootTrail = pushVertex(side * 0.10, 0.02, -0.22, 0.0, side, 0.0);
    const wristLead = pushVertex(side * 0.62, 0.05, 0.25, 0.5, side, 1.0);
    const wristTrail = pushVertex(side * 0.62, 0.03, -0.15, 0.5, side, 0.0);
    const tip = pushVertex(side * 1.20, 0.008, -0.22, 1.0, side, 0.5);

    if (side === 1) {
      indices.push(
        rootTrail, wristLead, wristTrail,
        rootTrail, rootLead, wristLead,
        wristTrail, wristLead, tip,
      );
    } else {
      indices.push(
        rootTrail, wristTrail, wristLead,
        rootTrail, wristLead, rootLead,
        wristTrail, tip, wristLead,
      );
    }
  };

  buildWing(-1);
  buildWing(1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aWingSpan', new THREE.Float32BufferAttribute(wingSpan, 1));
  geometry.setAttribute('aWingSide', new THREE.Float32BufferAttribute(wingSide, 1));
  geometry.setAttribute('aWingChord', new THREE.Float32BufferAttribute(wingChord, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  return geometry;
}
