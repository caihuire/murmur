// Minimal native WebGL2 math, geometry, shader, and framebuffer helpers.
// Replaces the full Three.js runtime (~570 KB) with a zero-allocation ~10 KB engine.

export type RgbColor = [number, number, number];

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface UniformSlot<T = unknown> {
  value: T;
}

export interface VertexAttr {
  readonly array: Float32Array;
  readonly itemSize: number;
  readonly count: number;
  readonly divisor: number;
  getX(i: number): number;
  getY(i: number): number;
  getZ(i: number): number;
}

export function createVertexAttr(
  data: Float32Array | number[],
  itemSize: number,
  divisor = 0,
): VertexAttr {
  const array = data instanceof Float32Array ? data : new Float32Array(data);
  const count = Math.floor(array.length / itemSize);
  return {
    array,
    itemSize,
    count,
    divisor,
    getX: (i: number) => array[i * itemSize],
    getY: (i: number) => array[i * itemSize + 1],
    getZ: (i: number) => array[i * itemSize + 2],
  };
}

export interface IndexAttr {
  readonly array: Uint16Array;
  readonly count: number;
  getX(i: number): number;
}

export function createIndexAttr(data: Uint16Array | number[]): IndexAttr {
  const array = data instanceof Uint16Array ? data : new Uint16Array(data);
  return {
    array,
    count: array.length,
    getX: (i: number) => array[i],
  };
}

export class MeshGeometry {
  private readonly attrs = new Map<string, VertexAttr>();
  private indexAttr: IndexAttr | null = null;

  public setAttribute(name: string, attr: VertexAttr): void {
    this.attrs.set(name, attr);
  }

  public getAttribute(name: string): VertexAttr {
    return this.attrs.get(name)!;
  }

  public entries(): IterableIterator<[string, VertexAttr]> {
    return this.attrs.entries();
  }

  public setIndex(indices: Uint16Array | number[]): void {
    this.indexAttr = createIndexAttr(indices);
  }

  public getIndex(): IndexAttr | null {
    return this.indexAttr;
  }

  /** Computes area-weighted smooth vertex normals from indexed triangles. */
  public computeVertexNormals(): void {
    const pos = this.attrs.get('position');
    const idx = this.indexAttr;
    if (!pos || !idx) return;

    const normals = new Float32Array(pos.array.length);
    const p = pos.array;
    const ind = idx.array;

    for (let t = 0; t < ind.length; t += 3) {
      const i0 = ind[t] * 3;
      const i1 = ind[t + 1] * 3;
      const i2 = ind[t + 2] * 3;

      const ax = p[i1] - p[i0];
      const ay = p[i1 + 1] - p[i0 + 1];
      const az = p[i1 + 2] - p[i0 + 2];

      const bx = p[i2] - p[i0];
      const by = p[i2 + 1] - p[i0 + 1];
      const bz = p[i2 + 2] - p[i0 + 2];

      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;

      normals[i0] += nx;
      normals[i0 + 1] += ny;
      normals[i0 + 2] += nz;
      normals[i1] += nx;
      normals[i1 + 1] += ny;
      normals[i1 + 2] += nz;
      normals[i2] += nx;
      normals[i2 + 1] += ny;
      normals[i2 + 2] += nz;
    }

    for (let i = 0; i < normals.length; i += 3) {
      const nx = normals[i];
      const ny = normals[i + 1];
      const nz = normals[i + 2];
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-8) {
        const inv = 1 / len;
        normals[i] = nx * inv;
        normals[i + 1] = ny * inv;
        normals[i + 2] = nz * inv;
      } else {
        normals[i] = 0;
        normals[i + 1] = 1;
        normals[i + 2] = 0;
      }
    }

    this.setAttribute('normal', createVertexAttr(normals, 3));
  }

  public dispose(): void {
    this.attrs.clear();
    this.indexAttr = null;
  }
}

export interface ShaderDesc {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, UniformSlot<unknown>>;
  transparent: boolean;
  premultipliedAlpha: boolean;
  depthTest: boolean;
  depthWrite: boolean;
  doubleSided: boolean;
  additive?: boolean;
  dispose(): void;
}

// Column-major 4x4 matrix operations (Float32Array of length 16)
export function mat4Identity(out = new Float32Array(16)): Float32Array {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

const MUL_TMP = new Float32Array(16);

export function mat4Multiply(a: Float32Array, b: Float32Array, out: Float32Array): Float32Array {
  const dst = out === a || out === b ? MUL_TMP : out;
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c];
    const b1 = b[c + 1];
    const b2 = b[c + 2];
    const b3 = b[c + 3];
    dst[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    dst[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    dst[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    dst[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  if (dst !== out) {
    out.set(dst);
  }
  return out;
}

export function mat4Perspective(
  fovDeg: number,
  aspect: number,
  near: number,
  far: number,
  out: Float32Array,
): Float32Array {
  const f = 1.0 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / Math.max(aspect, 1e-4);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1.0;
  out[14] = 2.0 * far * near * nf;
  return out;
}

/** Builds a right-handed view matrix (world -> camera) matching OpenGL lookAt. */
export function mat4LookAt(
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  upX: number,
  upY: number,
  upZ: number,
  out: Float32Array,
): Float32Array {
  let zx = eyeX - targetX;
  let zy = eyeY - targetY;
  let zz = eyeZ - targetZ;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen;
  zy /= zLen;
  zz /= zLen;

  let xx = upY * zz - upZ * zy;
  let xy = upZ * zx - upX * zz;
  let xz = upX * zy - upY * zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen;
  xy /= xLen;
  xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;

  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;

  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;

  out[12] = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  out[13] = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  out[14] = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  out[15] = 1;
  return out;
}

export function projectWorldPoint(
  x: number,
  y: number,
  z: number,
  viewMatrix: Float32Array,
  projMatrix: Float32Array,
  out: Vec3,
): Vec3 {
  const vx = viewMatrix[0] * x + viewMatrix[4] * y + viewMatrix[8] * z + viewMatrix[12];
  const vy = viewMatrix[1] * x + viewMatrix[5] * y + viewMatrix[9] * z + viewMatrix[13];
  const vz = viewMatrix[2] * x + viewMatrix[6] * y + viewMatrix[10] * z + viewMatrix[14];

  const cx = projMatrix[0] * vx + projMatrix[4] * vy + projMatrix[8] * vz + projMatrix[12];
  const cy = projMatrix[1] * vx + projMatrix[5] * vy + projMatrix[9] * vz + projMatrix[13];
  const cz = projMatrix[2] * vx + projMatrix[6] * vy + projMatrix[10] * vz + projMatrix[14];
  const cw = projMatrix[3] * vx + projMatrix[7] * vy + projMatrix[11] * vz + projMatrix[15];

  const invW = Math.abs(cw) > 1e-8 ? 1 / cw : 1;
  out.x = cx * invW;
  out.y = cy * invW;
  out.z = cz * invW;
  return out;
}

export class PerspectiveCam {
  public fov: number;
  public aspect: number;
  public near: number;
  public far: number;
  public readonly position: Vec3 = { x: 0, y: 0, z: 0 };
  public readonly target: Vec3 = { x: 0, y: 0, z: 0 };
  public readonly up: Vec3 = { x: 0, y: 1, z: 0 };
  public readonly projectionMatrix = mat4Identity();
  public readonly viewMatrix = mat4Identity();

  constructor(fov = 45, aspect = 16 / 9, near = 0.5, far = 600) {
    this.fov = fov;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.updateProjection();
  }

  public setPosition(x: number, y: number, z: number): void {
    this.position.x = x;
    this.position.y = y;
    this.position.z = z;
  }

  public lookAt(x: number, y: number, z: number): void {
    this.target.x = x;
    this.target.y = y;
    this.target.z = z;
    this.updateView();
  }

  public updateProjection(): void {
    mat4Perspective(this.fov, this.aspect, this.near, this.far, this.projectionMatrix);
  }

  public updateView(): void {
    mat4LookAt(
      this.position.x,
      this.position.y,
      this.position.z,
      this.target.x,
      this.target.y,
      this.target.z,
      this.up.x,
      this.up.y,
      this.up.z,
      this.viewMatrix,
    );
  }
}

export function compileProgram(
  gl: WebGL2RenderingContext,
  vertSource: string,
  fragSource: string,
  vertPrefix = '',
  fragPrefix = '',
): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) throw new Error('Failed to create WebGL shaders');

  gl.shaderSource(vs, `${vertPrefix}${vertSource}`);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(vs) ?? 'unknown vertex shader error';
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Vertex shader compile error: ${info}`);
  }

  gl.shaderSource(fs, `${fragPrefix}${fragSource}`);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(fs) ?? 'unknown fragment shader error';
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Fragment shader compile error: ${info}`);
  }

  const program = gl.createProgram();
  if (!program) throw new Error('Failed to create WebGL program');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`Program link error: ${info}`);
  }

  return program;
}

export class GlRenderTarget {
  public readonly fbo: WebGLFramebuffer;
  public readonly texture: WebGLTexture;
  public readonly depthRb: WebGLRenderbuffer | null;
  public readonly width: number;
  public readonly height: number;

  constructor(gl: WebGL2RenderingContext, width: number, height: number, withDepth = true) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);

    const fbo = gl.createFramebuffer();
    const tex = gl.createTexture();
    const rb = withDepth ? gl.createRenderbuffer() : null;
    if (!fbo || !tex || (withDepth && !rb)) {
      throw new Error('Failed to create WebGL2 render target');
    }
    this.fbo = fbo;
    this.texture = tex;
    this.depthRb = rb;

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      this.width,
      this.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

    if (rb) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, this.width, this.height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  public dispose(gl: WebGL2RenderingContext): void {
    gl.deleteFramebuffer(this.fbo);
    gl.deleteTexture(this.texture);
    if (this.depthRb) {
      gl.deleteRenderbuffer(this.depthRb);
    }
  }
}

export function getUniformLocations(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  names: readonly string[],
): Record<string, WebGLUniformLocation | null> {
  const map: Record<string, WebGLUniformLocation | null> = {};
  for (const name of names) {
    map[name] = gl.getUniformLocation(program, name);
  }
  return map;
}
