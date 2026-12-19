// Height field: a regular grid of heights with a bilinear height query and grid normals.

export interface HeightFieldOptions {
  /** Distance between neighbouring vertices along x and z, metres. */
  stepM: number;
  /** Vertices along x (columns) and along z (rows), each at least 2. */
  cols: number;
  rows: number;
  /** Heights in metres, `cols` × `rows`, row by row from the lowest z, each row from the lowest x. */
  heights: Float32Array;
  /** World x and z of vertex (0, 0), metres. Default 0. */
  originX?: number;
  originZ?: number;
}

export interface HeightFieldSampleOptions extends Omit<HeightFieldOptions, 'heights'> {
  /** Height at the world point (x, z), metres: called once per vertex, row by row from the lowest z. */
  heightAt(x: number, z: number): number;
}

export interface HeightFieldDecimateOptions extends Omit<HeightFieldOptions, 'heights'> {
  /** Heights of the dense grid, `cols` × `rows` (any array of numbers). */
  heights: ArrayLike<number>;
  /** Keep every n-th vertex (1: all). */
  every: number;
  /** Every kept height becomes height × scale + offset. Default 1 and 0. */
  scale?: number;
  offset?: number;
}

export class HeightField {
  /** Distance between neighbouring vertices, metres. */
  readonly stepM: number;
  readonly cols: number;
  readonly rows: number;
  /** Heights in metres, row by row from the lowest z. */
  readonly heights: Float32Array;
  /** World x and z of vertex (0, 0), metres. */
  readonly originX: number;
  readonly originZ: number;
  readonly minY: number;
  readonly maxY: number;

  constructor(o: HeightFieldOptions) {
    const { stepM, cols, rows, heights } = o;
    if (!(stepM > 0)) throw new Error('HeightField: stepM must be positive');
    if (!(cols >= 2 && rows >= 2) || cols % 1 !== 0 || rows % 1 !== 0) throw new Error('HeightField: cols and rows must be whole numbers of at least 2');
    if (heights.length !== cols * rows) throw new Error(`HeightField: ${heights.length} heights for ${cols} × ${rows} vertices`);
    this.stepM = stepM;
    this.cols = cols;
    this.rows = rows;
    this.heights = heights;
    this.originX = o.originX ?? 0;
    this.originZ = o.originZ ?? 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const h of heights) {
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    this.minY = lo;
    this.maxY = hi;
  }

  /**
   * A field filled from a function: the height of vertex (i, j) is `heightAt(originX + i · stepM, originZ + j ·
   * stepM)`, stored as a 32-bit float.
   */
  static sample(o: HeightFieldSampleOptions): HeightField {
    const { stepM, cols, rows } = o;
    const ox = o.originX ?? 0;
    const oz = o.originZ ?? 0;
    const heights = new Float32Array(Math.max(0, cols * rows));
    for (let j = 0; j < rows; j++) {
      const z = oz + j * stepM;
      for (let i = 0; i < cols; i++) heights[j * cols + i] = o.heightAt(ox + i * stepM, z);
    }
    return new HeightField({ stepM, cols, rows, heights, originX: ox, originZ: oz });
  }

  /** Extent along x and z, metres. */
  get sizeX(): number {
    return (this.cols - 1) * this.stepM;
  }

  get sizeZ(): number {
    return (this.rows - 1) * this.stepM;
  }

  /** Whether the world point (x, z) lies on the grid (its edges included). */
  contains(x: number, z: number): boolean {
    const u = x - this.originX;
    const v = z - this.originZ;
    return u >= 0 && v >= 0 && u <= this.sizeX && v <= this.sizeZ;
  }

  /**
   * Thins a denser grid to every n-th vertex (`every`). The height of a new vertex is a weighted average of its 3 × 3
   * neighbourhood, so the thinning does not pick random spikes. The new field has the same origin and a step of
   * `stepM` × `every`.
   */
  static decimate(o: HeightFieldDecimateOptions): HeightField {
    const { stepM: step, cols, rows, heights: src, every: n } = o;
    const scale = o.scale ?? 1;
    const offset = o.offset ?? 0;
    const c2 = Math.floor((cols - 1) / n) + 1;
    const r2 = Math.floor((rows - 1) / n) + 1;
    const out = new Float32Array(c2 * r2);
    for (let j = 0; j < r2; j++) {
      for (let i = 0; i < c2; i++) {
        let sum = 0;
        let wsum = 0;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = j * n + dj;
          if (jj < 0 || jj >= rows) continue;
          for (let di = -1; di <= 1; di++) {
            const ii = i * n + di;
            if (ii < 0 || ii >= cols) continue;
            const w = (di === 0 ? 2 : 1) * (dj === 0 ? 2 : 1);
            sum += src[jj * cols + ii]! * w;
            wsum += w;
          }
        }
        out[j * c2 + i] = n === 1 ? src[j * cols + i]! * scale + offset : (sum / wsum) * scale + offset;
      }
    }
    return new HeightField({ stepM: step * n, cols: c2, rows: r2, heights: out, originX: o.originX, originZ: o.originZ });
  }

  /**
   * The surface that a grid thinned to every n-th vertex would draw, evaluated at every vertex of the full grid: at a
   * kept vertex the value itself, between kept vertices the value of the coarse triangle there (a coarse quad is split
   * by the same diagonal as in `heightAt`). This is the shape of a level of detail n times coarser, sampled where the
   * finer level has its vertices; a blend between two levels needs it. `cols − 1` and `rows − 1` must be multiples of
   * n. Works for any per-vertex value (a height, one component of a normal, one colour channel).
   *
   * On a line of the coarse grid the value depends only on the two kept vertices of that line, in one fixed formula,
   * so two grids that share such a line (neighbouring cells) get identical numbers along it.
   */
  static coarseSurface(cols: number, rows: number, src: ArrayLike<number>, n: number): Float64Array {
    if (n < 1 || (cols - 1) % n !== 0 || (rows - 1) % n !== 0) throw new Error(`coarseSurface: a ${cols} × ${rows} grid cannot be thinned by ${n}`);
    const out = new Float64Array(cols * rows);
    const lastI = Math.max(0, cols - 1 - n);
    const lastJ = Math.max(0, rows - 1 - n);
    for (let j = 0; j < rows; j++) {
      const j0 = Math.min(j - (j % n), lastJ);
      const fv = (j - j0) / n;
      const onJ = j % n === 0;
      for (let i = 0; i < cols; i++) {
        const i0 = Math.min(i - (i % n), lastI);
        const fu = (i - i0) / n;
        const onI = i % n === 0;
        let v: number;
        if (onI && onJ) v = src[j * cols + i]!;
        else if (onI) {
          const p = src[j0 * cols + i]!;
          v = p + (src[(j0 + n) * cols + i]! - p) * fv;
        } else if (onJ) {
          const p = src[j * cols + i0]!;
          v = p + (src[j * cols + i0 + n]! - p) * fu;
        } else {
          const a = src[j0 * cols + i0]!;
          const b = src[j0 * cols + i0 + n]!;
          const c = src[(j0 + n) * cols + i0]!;
          const d = src[(j0 + n) * cols + i0 + n]!;
          v = fu + fv <= 1 ? a + (b - a) * fu + (c - a) * fv : d + (c - d) * (1 - fu) + (b - d) * (1 - fv);
        }
        out[j * cols + i] = v;
      }
    }
    return out;
  }

  /**
   * Height at the world point (x, z). Computed per triangle exactly as the mesh draws them, so objects sit precisely
   * on the surface. Off the grid it is clamped: the height at the nearest point of the grid's edge (`contains` tells);
   * the far edges are read 1/10,000 of a step inside.
   */
  heightAt(x: number, z: number): number {
    const gx = Math.min(Math.max((x - this.originX) / this.stepM, 0), this.cols - 1.0001);
    const gz = Math.min(Math.max((z - this.originZ) / this.stepM, 0), this.rows - 1.0001);
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const k = j * this.cols + i;
    const a = this.heights[k]!;
    const b = this.heights[k + 1]!;
    const c = this.heights[k + this.cols]!;
    const d = this.heights[k + this.cols + 1]!;
    // The cell is split by the b–c diagonal.
    if (fx + fz <= 1) return a + (b - a) * fx + (c - a) * fz;
    return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  }

  /** Normal of grid vertex (i, j), same as in `heightFieldMesh`: from the difference of neighbouring heights. */
  vertexNormal(i: number, j: number): [number, number, number] {
    const { cols, rows, stepM: step, heights } = this;
    const h = (ii: number, jj: number): number => heights[Math.min(rows - 1, Math.max(0, jj)) * cols + Math.min(cols - 1, Math.max(0, ii))]!;
    const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * step);
    const dz = (h(i, j + 1) - h(i, j - 1)) / (2 * step);
    const l = Math.hypot(dx, 1, dz);
    return [-dx / l, 1 / l, -dz / l];
  }
}
