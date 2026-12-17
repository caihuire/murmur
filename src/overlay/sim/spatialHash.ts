// Zero-allocation 3D spatial hash with bounded approximate nearest-neighbor query.
// Pure TypeScript math — zero Three.js or DOM dependencies.

// 27 adjacent cell offsets ordered by squared distance from origin (center cell first).
const CELL_OFFSETS = new Int8Array([
  0, 0, 0,
  1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1,
  1, 1, 0, 1, -1, 0, -1, 1, 0, -1, -1, 0,
  1, 0, 1, 1, 0, -1, -1, 0, 1, -1, 0, -1,
  0, 1, 1, 0, 1, -1, 0, -1, 1, 0, -1, -1,
  1, 1, 1, 1, 1, -1, 1, -1, 1, 1, -1, -1,
  -1, 1, 1, -1, 1, -1, -1, -1, 1, -1, -1, -1,
]);

const MAX_SCRATCH_K = 64;

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export class SpatialHash3D {
  public readonly maxEntities: number;
  public readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly tableMask: number;

  private readonly cellHead: Int32Array;
  private readonly cellCount: Uint16Array;
  private readonly dirtyCells: Int32Array;
  private dirtyCount = 0;
  private dirtyOverflow = false;
  private readonly next: Int32Array;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly cellX: Int16Array;
  private readonly cellY: Int16Array;
  private readonly cellZ: Int16Array;
  private readonly candDistSq: Float32Array;

  public lastCandidatesInspected = 0;

  constructor(maxEntities = 3500, cellSize = 6.5, minTableSize = 16384) {
    this.maxEntities = maxEntities;
    this.cellSize = cellSize;
    this.invCellSize = 1.0 / cellSize;

    const tableSize = nextPowerOfTwo(Math.max(64, minTableSize));
    this.tableMask = tableSize - 1;

    this.cellHead = new Int32Array(tableSize);
    this.cellHead.fill(-1);
    this.cellCount = new Uint16Array(tableSize);
    this.dirtyCells = new Int32Array(Math.min(tableSize, Math.max(64, maxEntities)));
    this.next = new Int32Array(maxEntities);
    this.next.fill(-1);

    this.px = new Float32Array(maxEntities);
    this.py = new Float32Array(maxEntities);
    this.pz = new Float32Array(maxEntities);
    this.cellX = new Int16Array(maxEntities);
    this.cellY = new Int16Array(maxEntities);
    this.cellZ = new Int16Array(maxEntities);
    this.candDistSq = new Float32Array(MAX_SCRATCH_K);
  }

  public clear(): void {
    const head = this.cellHead;
    const count = this.cellCount;
    if (this.dirtyOverflow) {
      head.fill(-1);
      count.fill(0);
      this.dirtyOverflow = false;
    } else {
      const dirty = this.dirtyCells;
      const n = this.dirtyCount;
      for (let i = 0; i < n; i++) {
        const h = dirty[i];
        head[h] = -1;
        count[h] = 0;
      }
    }
    this.dirtyCount = 0;
    this.lastCandidatesInspected = 0;
  }

  public insert(id: number, x: number, y: number, z: number): void {
    if (
      id < 0 ||
      id >= this.maxEntities ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      return;
    }

    const cx = Math.floor(x * this.invCellSize) | 0;
    const cy = Math.floor(y * this.invCellSize) | 0;
    const cz = Math.floor(z * this.invCellSize) | 0;

    this.px[id] = x;
    this.py[id] = y;
    this.pz[id] = z;
    this.cellX[id] = cx;
    this.cellY[id] = cy;
    this.cellZ[id] = cz;

    const hash =
      (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) &
      this.tableMask;

    const prevHead = this.cellHead[hash];
    if (prevHead === -1) {
      if (this.dirtyCount < this.dirtyCells.length) {
        this.dirtyCells[this.dirtyCount++] = hash;
      } else {
        this.dirtyOverflow = true;
      }
    }
    this.next[id] = prevHead;
    this.cellHead[hash] = id;
    if (this.cellCount[hash] < 65535) {
      this.cellCount[hash] += 1;
    }
  }

  public queryApproximateNearest(
    x: number,
    y: number,
    z: number,
    selfId: number,
    maxCandidates: number,
    k: number,
    outIds: Int32Array,
  ): number {
    const targetK = Math.min(k, outIds.length, MAX_SCRATCH_K);
    if (
      targetK <= 0 ||
      maxCandidates <= 0 ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      this.lastCandidatesInspected = 0;
      return 0;
    }

    const fx = x * this.invCellSize;
    const fy = y * this.invCellSize;
    const fz = z * this.invCellSize;
    const baseCx = Math.floor(fx) | 0;
    const baseCy = Math.floor(fy) | 0;
    const baseCz = Math.floor(fz) | 0;

    // Nearest-octant direction (+1 or -1) along each axis so the first 8 cells always
    // span across the X, Y, and Z cell walls closest to (x, y, z).
    const ox = fx - baseCx < 0.5 ? -1 : 1;
    const oy = fy - baseCy < 0.5 ? -1 : 1;
    const oz = fz - baseCz < 0.5 ? -1 : 1;

    const cellHead = this.cellHead;
    const cellCount = this.cellCount;
    const next = this.next;
    const px = this.px;
    const py = this.py;
    const pz = this.pz;
    const cellX = this.cellX;
    const cellY = this.cellY;
    const cellZ = this.cellZ;
    const candDistSq = this.candDistSq;
    const mask = this.tableMask;

    let found = 0;
    let inspected = 0;

    // Cap candidates per cell during the octant pass so one dense cell can NEVER
    // starve adjacent cells across a cell boundary (which otherwise creates grid stripes).
    const octantCellCap = Math.max(2, Math.ceil(maxCandidates / 4));

    // Inline Pass 1: Nearest 8 octant cells (zero closure allocations, bounded walk length)
    for (let p = 0; p < 8; p++) {
      const ncx = (baseCx + ((p & 1) !== 0 ? ox : 0)) | 0;
      const ncy = (baseCy + ((p & 2) !== 0 ? oy : 0)) | 0;
      const ncz = (baseCz + ((p & 4) !== 0 ? oz : 0)) | 0;

      const hash =
        (Math.imul(ncx, 73856093) ^ Math.imul(ncy, 19349663) ^ Math.imul(ncz, 83492791)) & mask;

      let id = cellHead[hash];
      if (id === -1) continue;

      const remaining = maxCandidates - inspected;
      const limit = octantCellCap < remaining ? octantCellCap : remaining;
      if (limit <= 0) break;

      // In dense cells, skip a small per-bird deterministic offset (bounded to <= 8 hops)
      // so birds sample different neighbors without walking 100-node lists.
      const bucketCount = cellCount[hash];
      if (bucketCount > limit) {
        const maxSkip = bucketCount - limit < 8 ? bucketCount - limit : 8;
        let skip = (((selfId * 2654435761) >>> 0) + p) % (maxSkip + 1);
        while (skip > 0 && id !== -1) {
          id = next[id];
          skip--;
        }
      }

      let cellInspected = 0;
      let hops = 0;
      const maxHops = limit * 2 + 4;
      while (id !== -1 && hops < maxHops) {
        hops++;
        if (
          id !== selfId &&
          cellX[id] === ncx &&
          cellY[id] === ncy &&
          cellZ[id] === ncz
        ) {
          inspected++;
          cellInspected++;

          const dx = px[id] - x;
          const dy = py[id] - y;
          const dz = pz[id] - z;
          const d2 = dx * dx + dy * dy + dz * dz;

          if (found < targetK) {
            let pos = found;
            while (pos > 0 && candDistSq[pos - 1] > d2) {
              candDistSq[pos] = candDistSq[pos - 1];
              outIds[pos] = outIds[pos - 1];
              pos--;
            }
            candDistSq[pos] = d2;
            outIds[pos] = id;
            found++;
          } else if (d2 < candDistSq[targetK - 1]) {
            let pos = targetK - 1;
            while (pos > 0 && candDistSq[pos - 1] > d2) {
              candDistSq[pos] = candDistSq[pos - 1];
              outIds[pos] = outIds[pos - 1];
              pos--;
            }
            candDistSq[pos] = d2;
            outIds[pos] = id;
          }

          if (inspected >= maxCandidates) {
            this.lastCandidatesInspected = inspected;
            return found;
          }
          if (cellInspected >= limit) {
            break;
          }
        }
        id = next[id];
      }
    }

    // Pass 2: If flock is sparse (didn't hit targetK in the 8 octant cells), check remaining 19 cells
    if (found < targetK && inspected < maxCandidates) {
      for (let o = 3; o < 81; o += 3) {
        const dxO = CELL_OFFSETS[o];
        const dyO = CELL_OFFSETS[o + 1];
        const dzO = CELL_OFFSETS[o + 2];
        if (
          (dxO === 0 || dxO === ox) &&
          (dyO === 0 || dyO === oy) &&
          (dzO === 0 || dzO === oz)
        ) {
          continue;
        }
        const ncx = (baseCx + dxO) | 0;
        const ncy = (baseCy + dyO) | 0;
        const ncz = (baseCz + dzO) | 0;
        const hash =
          (Math.imul(ncx, 73856093) ^ Math.imul(ncy, 19349663) ^ Math.imul(ncz, 83492791)) & mask;

        let id = cellHead[hash];
        while (id !== -1) {
          if (
            id !== selfId &&
            cellX[id] === ncx &&
            cellY[id] === ncy &&
            cellZ[id] === ncz
          ) {
            inspected++;
            const dx = px[id] - x;
            const dy = py[id] - y;
            const dz = pz[id] - z;
            const d2 = dx * dx + dy * dy + dz * dz;

            if (found < targetK) {
              let pos = found;
              while (pos > 0 && candDistSq[pos - 1] > d2) {
                candDistSq[pos] = candDistSq[pos - 1];
                outIds[pos] = outIds[pos - 1];
                pos--;
              }
              candDistSq[pos] = d2;
              outIds[pos] = id;
              found++;
            } else if (d2 < candDistSq[targetK - 1]) {
              let pos = targetK - 1;
              while (pos > 0 && candDistSq[pos - 1] > d2) {
                candDistSq[pos] = candDistSq[pos - 1];
                outIds[pos] = outIds[pos - 1];
                pos--;
              }
              candDistSq[pos] = d2;
              outIds[pos] = id;
            }

            if (inspected >= maxCandidates) {
              this.lastCandidatesInspected = inspected;
              return found;
            }
          }
          id = next[id];
        }
      }
    }

    // Pass 3: If all birds sit in a single dense cell (e.g. unit test / extreme clump)
    // and we still haven't reached targetK, allow one uncapped pass on the center cell.
    if (found < targetK && inspected < maxCandidates) {
      const hash =
        (Math.imul(baseCx, 73856093) ^ Math.imul(baseCy, 19349663) ^ Math.imul(baseCz, 83492791)) &
        mask;
      let id = cellHead[hash];
      while (id !== -1 && inspected < maxCandidates) {
        if (
          id !== selfId &&
          cellX[id] === baseCx &&
          cellY[id] === baseCy &&
          cellZ[id] === baseCz
        ) {
          let dup = false;
          for (let f = 0; f < found; f++) {
            if (outIds[f] === id) {
              dup = true;
              break;
            }
          }
          if (!dup) {
            inspected++;
            const dx = px[id] - x;
            const dy = py[id] - y;
            const dz = pz[id] - z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (found < targetK) {
              let pos = found;
              while (pos > 0 && candDistSq[pos - 1] > d2) {
                candDistSq[pos] = candDistSq[pos - 1];
                outIds[pos] = outIds[pos - 1];
                pos--;
              }
              candDistSq[pos] = d2;
              outIds[pos] = id;
              found++;
            } else if (d2 < candDistSq[targetK - 1]) {
              let pos = targetK - 1;
              while (pos > 0 && candDistSq[pos - 1] > d2) {
                candDistSq[pos] = candDistSq[pos - 1];
                outIds[pos] = outIds[pos - 1];
                pos--;
              }
              candDistSq[pos] = d2;
              outIds[pos] = id;
            }
          }
        }
        id = next[id];
      }
    }

    this.lastCandidatesInspected = inspected;
    return found;
  }
}
