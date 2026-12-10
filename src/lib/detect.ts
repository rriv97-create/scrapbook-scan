// Find each item (photo, ticket, card, clipping) stuck on a scrapbook page.
// Pure functions, no app imports, so they run in the tests on a computer.
//
// How it works, on a small copy of the page photo (about 400 px wide):
// 1. Find the page colour: the most common colour, counting the outer edge of the photo extra.
// 2. Mark pixels that differ from the page colour, or sit on a strong edge (a white photo
//    border on white paper still has an edge).
// 3. Close small gaps so each item becomes one solid patch, then drop specks and pen lines.
// 4. Each patch gets the smallest rectangle around it, turned to match the item, so photos stuck
//    on at an angle come out straight.
// 5. Ask when unsure: anything irregular, touching the edge, or a page with nothing clear is
//    marked "check" so the person looks before it's saved. A wrong crop is worse than a tap.

export type RotRect = {
  /** Centre, in pixels of the image the rectangle belongs to. */
  cx: number; cy: number;
  /** Size along the item's own sides. */
  w: number; h: number;
  /** Degrees the item is turned clockwise on the page, from -45 to 45. */
  angle: number;
};
export type Found = RotRect & {
  /** How much of its rectangle the item fills (1 = a clean rectangle like a photo). */
  fill: number;
  /** Clear enough to save without a look. */
  sure: boolean;
  /** Cut off by the edge of the photo (a neighbouring photo, the table), or a small piece split off
   *  the main photo. Shown but skipped by default. */
  partial: boolean;
};
export type Detection = {
  items: Found[];
  /** Page colour that was found, RGB. */
  page: [number, number, number];
  status: 'ready' | 'check';
  /** Plain-words reason when status is 'check'. */
  why: string;
};

// ---------- tuning (fractions of the small image unless noted) ----------
export const SETTINGS = {
  /** Smallest item kept, as a share of the page. Smaller things are embellishments. */
  MIN_AREA: 0.012,
  /** An item bigger than this is the page itself (or the table around it). */
  MAX_AREA: 0.85,
  /** Shortest side kept, as a share of the page's short side (drops pen lines, ribbon, slivers). */
  MIN_SIDE: 0.08,
  /** Within this share of the frame's short side from its edge counts as cut off by the frame. */
  EDGE_NEAR: 0.02,
  /** Items filling their rectangle at least this well, away from the edge, are saved without a look. */
  SURE_FILL: 0.82,
  /** Below this the shape is too irregular to trust at all. */
  MIN_FILL: 0.4,
  /** Radius for mending breaks in outlines. Small, so photos in neighbouring sleeves stay apart. */
  CLOSE_R: 0.004,
  /** Speck- and pen-stroke-removing radius (colour mask only). */
  OPEN_R: 0.005,
  /** Busy surface (table, carpet): window radius, share of edge pixels above, share of colour pixels below. */
  SURFACE_R: 0.008,
  SURFACE_EDGES: 0.25,
  SURFACE_COLOUR: 0.15,
  /** A straight line at least this long (share of the page's short side) is the side of a photo. */
  LINE_MIN: 0.25,
  /** Brightness spread (0–255) inside a rectangle that means a picture rather than blank paper. */
  PICTURE_SPREAD: 16,
  /** A shape longer than this for its width is more than one print (single prints are 1:1 to 1:1.6). */
  PRINT_LONGEST: 1.75,
  /** Radius for cutting thin bridges between filled-in shapes. */
  CUT_R: 0.009,
  /** A shape filling its rectangle less than this is several things touching: split it. */
  SPLIT_BELOW: 0.88,
  /** A rectangle split out of touching things is saved without a look if it's at least this share of the page. */
  PEEL_SURE: 0.12,
  /** Other pieces split off are kept only if at least this share of the biggest piece. */
  PEEL_KEEP: 0.5,
  /** Brightness step (0–255) at an edge that counts as an item border. Paper grain stays well below it. */
  EDGE: 16,
  /** Colour distance from the page always counted as "item", whatever the paper's texture. */
  MIN_DIST: 24,
  MAX_DIST: 70,
  /** A side row or column less full than this is trimmed off. */
  TRIM_BELOW: 0.5,
  /** Trimming more than this share means something odd was attached: ask. */
  TRIM_SURE: 0.08,
  /** Turned less than this (degrees) is treated as straight. */
  SNAP_DEG: 1.5,
};

type Img = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };

/** Colour as brightness plus two colour axes. Brightness counts less, so uneven light matters less. */
function lab(r: number, g: number, b: number): [number, number, number] {
  const L = 0.299 * r + 0.587 * g + 0.114 * b;
  return [L * 0.45, r - g, 0.5 * (r + g) - b];
}

export function findPageColour(img: Img): { rgb: [number, number, number]; spread: number } {
  const { width: w, height: h, data } = img;
  const bins = new Float64Array(512);
  // The outer edge is left out: the table or a lap often shows there, and paper fills the middle.
  const ring = Math.max(1, Math.round(Math.min(w, h) * 0.06));
  const inner = (x: number, y: number) => x >= ring && y >= ring && x < w - ring && y < h - ring;
  const binOf = (j: number) => ((data[j] >> 5) << 6) | ((data[j + 1] >> 5) << 3) | (data[j + 2] >> 5);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inner(x, y)) bins[binOf((y * w + x) * 4)]++;
  let best = 0;
  for (let i = 1; i < 512; i++) if (bins[i] > bins[best]) best = i;
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let j = 0; j < data.length; j += 4) {
    if (binOf(j) === best) { sr += data[j]; sg += data[j + 1]; sb += data[j + 2]; n++; }
  }
  const rgb: [number, number, number] = n ? [sr / n, sg / n, sb / n] : [255, 255, 255];
  // How much the paper itself varies (texture, uneven light): typical distance of paper-like pixels.
  const P = lab(...rgb);
  const ds: number[] = [];
  for (let j = 0; j < data.length; j += 12) {
    const q = lab(data[j], data[j + 1], data[j + 2]);
    const d = Math.hypot(q[0] - P[0], q[1] - P[1], q[2] - P[2]);
    if (d < 40) ds.push(d);
  }
  ds.sort((a, b) => a - b);
  const spread = ds.length ? ds[Math.floor(ds.length * 0.5)] : 0;
  return { rgb, spread };
}

/** Pixels that belong to an item: far from the page colour, or on a strong edge. */
export function itemMask(img: Img, page: [number, number, number], spread: number): Uint8Array {
  const { colour, edges } = itemMasks(img, page, spread);
  for (let i = 0; i < colour.length; i++) colour[i] |= edges[i];
  return colour;
}

/** Colour mask (far from the page colour) and edge mask (strong brightness steps), kept apart. */
export function itemMasks(img: Img, page: [number, number, number], spread: number): { colour: Uint8Array; edges: Uint8Array } {
  const { width: w, height: h, data } = img;
  const S = SETTINGS;
  const P = lab(...page);
  const limit = Math.min(S.MAX_DIST, Math.max(S.MIN_DIST, spread * 3 + 14));
  const luma = new Float32Array(w * h);
  const mask = new Uint8Array(w * h);
  const edges = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const q = lab(r, g, b);
    if (Math.hypot(q[0] - P[0], q[1] - P[1], q[2] - P[2]) > limit) mask[i] = 1;
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = luma[i - w + 1] + 2 * luma[i + 1] + luma[i + w + 1] - luma[i - w - 1] - 2 * luma[i - 1] - luma[i + w - 1];
      const gy = luma[i + w - 1] + 2 * luma[i + w] + luma[i + w + 1] - luma[i - w - 1] - 2 * luma[i - w] - luma[i - w + 1];
      if (Math.abs(gx) + Math.abs(gy) > S.EDGE * 4) edges[i] = 1;
    }
  }
  return { colour: mask, edges };
}

/** Count of set pixels in every (2r+1)² window, via a summed-area table. */
function windowSums(m: Uint8Array, w: number, h: number, r: number): { sum: Int32Array; size: Int32Array } {
  const W = w + 1;
  const S = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += m[y * w + x];
      S[(y + 1) * W + x + 1] = S[y * W + x + 1] + row;
    }
  }
  const sum = new Int32Array(w * h);
  const size = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      sum[y * w + x] = S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0];
      size[y * w + x] = (y1 - y0) * (x1 - x0);
    }
  }
  return { sum, size };
}
export function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r < 1) return m;
  const { sum } = windowSums(m, w, h, r);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = sum[i] > 0 ? 1 : 0;
  return out;
}
export function erode(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r < 1) return m;
  const { sum, size } = windowSums(m, w, h, r);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = sum[i] === size[i] ? 1 : 0;
  return out;
}

type Pt = [number, number];
const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Convex hull (Andrew's monotone chain). */
export function hull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lo: Pt[] = [], up: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

/** Smallest rectangle around a convex hull (one side always lies along a hull edge). */
export function minAreaRect(h: Pt[]): RotRect {
  let best: { area: number; rect: RotRect } | null = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const t = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const c = Math.cos(t), s = Math.sin(t);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of h) {
      const u = q[0] * c + q[1] * s, v = -q[0] * s + q[1] * c;
      if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
    }
    const area = (x1 - x0) * (y1 - y0);
    if (!best || area < best.area - 1e-9) {
      const mu = (x0 + x1) / 2, mv = (y0 + y1) / 2;
      best = { area, rect: { cx: mu * c - mv * s, cy: mu * s + mv * c, w: x1 - x0, h: y1 - y0, angle: (t * 180) / Math.PI } };
    }
  }
  if (!best) return { cx: 0, cy: 0, w: 0, h: 0, angle: 0 };
  return normalize(best.rect);
}

/** Same rectangle, described with its angle between -45 and 45 degrees. */
export function normalize(r: RotRect): RotRect {
  let { w, h, angle } = r;
  angle = ((angle % 180) + 180) % 180; // 0..180
  if (angle > 135) angle -= 180;
  else if (angle > 45) { angle -= 90; [w, h] = [h, w]; }
  return { ...r, w, h, angle: angle === -45 ? 45 : angle };
}

/** The four corners of a turned rectangle (top-left, top-right, bottom-right, bottom-left of the item). */
export function corners(r: RotRect): Pt[] {
  const t = (r.angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as Pt[]).map(([u, v]) => {
    const x = (u * r.w) / 2, y = (v * r.h) / 2;
    return [r.cx + x * c - y * s, r.cy + x * s + y * c] as Pt;
  });
}

function bboxOf(r: RotRect) {
  const p = corners(r);
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
/** Share of A's box that lies inside B's box. */
function insideShare(a: RotRect, b: RotRect): number {
  const A = bboxOf(a), B = bboxOf(b);
  const ix = Math.max(0, Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0));
  const iy = Math.max(0, Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0));
  const area = (A.x1 - A.x0) * (A.y1 - A.y0);
  return area > 0 ? (ix * iy) / area : 0;
}

/**
 * Shrink a rectangle from each side while that side's outermost line of pixels is mostly empty.
 * The item's own edge is a full line, so trimming stops there; things poking out are thin.
 */
export function trimSides(r: RotRect, pix: Int32Array, count: number, w: number): RotRect {
  const t = (r.angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const U = Math.max(1, Math.ceil(r.w)), V = Math.max(1, Math.ceil(r.h));
  const byU = new Float64Array(U), byV = new Float64Array(V);
  for (let k = 0; k < count; k++) {
    const i = pix[k];
    const x = (i % w) + 0.5 - r.cx, y = Math.floor(i / w) + 0.5 - r.cy;
    const u = Math.floor(x * c + y * s + r.w / 2), v = Math.floor(-x * s + y * c + r.h / 2);
    if (u >= 0 && u < U) byU[u]++;
    if (v >= 0 && v < V) byV[v]++;
  }
  const cut = (line: Float64Array, across: number) => {
    const need = across * SETTINGS.TRIM_BELOW;
    let a = 0, b = line.length - 1;
    while (a < b && line[a] < need) a++;
    while (b > a && line[b] < need) b--;
    return [a, b + 1];
  };
  const [u0, u1] = cut(byU, r.h);
  const [v0, v1] = cut(byV, r.w);
  // Nothing full enough at all: leave it as it was.
  if (u1 - u0 < 2 || v1 - v0 < 2) return r;
  const mu = (u0 + u1) / 2 - r.w / 2, mv = (v0 + v1) / 2 - r.h / 2;
  return { cx: r.cx + mu * c - mv * s, cy: r.cy + mu * s + mv * c, w: u1 - u0, h: v1 - v0, angle: r.angle };
}

/** Largest rectangle of 1s in a W×H grid (row by row, with a stack of column heights). */
export function maxRect(grid: Uint8Array, W: number, H: number): { x0: number; y0: number; x1: number; y1: number; area: number } {
  const hgt = new Int32Array(W);
  const st = new Int32Array(W + 1);
  let best = { x0: 0, y0: 0, x1: 0, y1: 0, area: 0 };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) hgt[x] = grid[y * W + x] ? hgt[x] + 1 : 0;
    let top = 0;
    for (let x = 0; x <= W; x++) {
      const hx = x < W ? hgt[x] : 0;
      while (top && hgt[st[top - 1]] >= hx) {
        const hh = hgt[st[--top]];
        const left = top ? st[top - 1] + 1 : 0;
        const area = hh * (x - left);
        if (area > best.area) best = { x0: left, y0: y - hh + 1, x1: x, y1: y + 1, area };
      }
      st[top++] = x;
    }
  }
  return best;
}

type Patch = { pix: Int32Array; count: number; xMin: number; yMin: number; xMax: number; yMax: number };

/** Connected patches of a mask (4-neighbour), each with its pixels and box. */
function patchesOf(m: Uint8Array, w: number, h: number, minCount: number): Patch[] {
  const N = w * h;
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const out: Patch[] = [];
  for (let start = 0; start < N; start++) {
    if (!m[start] || seen[start]) continue;
    let buf = new Int32Array(1024), count = 0, top = 0, yMin = h, yMax = -1, xMin = w, xMax = -1;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const i = stack[--top];
      const x = i % w, y = (i - x) / w;
      if (count === buf.length) { const bigger = new Int32Array(Math.min(N, buf.length * 2)); bigger.set(buf); buf = bigger; }
      buf[count++] = i;
      if (y < yMin) yMin = y; if (y > yMax) yMax = y;
      if (x < xMin) xMin = x; if (x > xMax) xMax = x;
      if (x > 0 && m[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[top++] = i - 1; }
      if (x < w - 1 && m[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[top++] = i + 1; }
      if (y > 0 && m[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[top++] = i - w; }
      if (y < h - 1 && m[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[top++] = i + w; }
    }
    if (count >= minCount) out.push({ pix: buf, count, xMin, yMin, xMax, yMax });
  }
  return out;
}

/** A patch with its holes filled (a photo with a pale sky is still solid), as a grid over its box. */
function solidGrid(p: Patch, w: number): { g: Uint8Array; bw: number; bh: number; solid: number } {
  const bw = p.xMax - p.xMin + 3, bh = p.yMax - p.yMin + 3; // one empty cell of margin all round
  const g = new Uint8Array(bw * bh);
  for (let k = 0; k < p.count; k++) {
    const i = p.pix[k], x = i % w, y = (i - x) / w;
    g[(y - p.yMin + 1) * bw + (x - p.xMin + 1)] = 1;
  }
  // Flood the outside from the margin; any empty cell the flood can't reach is a hole.
  const out = new Uint8Array(bw * bh);
  const stack = new Int32Array(bw * bh);
  let top = 0;
  stack[top++] = 0; out[0] = 1;
  while (top) {
    const i = stack[--top], x = i % bw, y = (i - x) / bw;
    if (x > 0 && !g[i - 1] && !out[i - 1]) { out[i - 1] = 1; stack[top++] = i - 1; }
    if (x < bw - 1 && !g[i + 1] && !out[i + 1]) { out[i + 1] = 1; stack[top++] = i + 1; }
    if (y > 0 && !g[i - bw] && !out[i - bw]) { out[i - bw] = 1; stack[top++] = i - bw; }
    if (y < bh - 1 && !g[i + bw] && !out[i + bw]) { out[i + bw] = 1; stack[top++] = i + bw; }
  }
  let solid = 0;
  for (let i = 0; i < g.length; i++) if (!out[i]) { g[i] = 1; solid++; }
  return { g, bw, bh, solid };
}

/**
 * Split a shape made of several things that touch (photos in neighbouring sleeves, a photo
 * against the table) into rectangles, biggest first, by repeatedly taking the largest solid
 * rectangle that fits inside it. Tried straight and at the shape's own angle.
 */
function peel(p: Patch, w: number, angles: number[], minArea: number, minSide: number): RotRect[] {
  const { g, bw, bh } = solidGrid(p, w);
  const ox = p.xMin - 1, oy = p.yMin - 1; // grid cell (gx, gy) is image pixel (ox + gx, oy + gy)
  const cx = bw / 2, cy = bh / 2;
  let best: RotRect[] = [];
  let bestTotal = 0;
  for (const angle of angles) {
    const t = (angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    // Turned grid over the shape's box: cell (u, v) sits at centre + du·(c, s) + dv·(−s, c).
    const half = Math.ceil(Math.hypot(bw, bh) / 2);
    const U = 2 * half;
    const r = new Uint8Array(U * U);
    for (let v = 0; v < U; v++) {
      for (let u = 0; u < U; u++) {
        const du = u + 0.5 - half, dv = v + 0.5 - half;
        const gx = Math.floor(cx + du * c - dv * s), gy = Math.floor(cy + du * s + dv * c);
        if (gx >= 0 && gy >= 0 && gx < bw && gy < bh && g[gy * bw + gx]) r[v * U + u] = 1;
      }
    }
    const rects: RotRect[] = [];
    let total = 0;
    for (let n = 0; n < 8; n++) {
      const m = maxRect(r, U, U);
      const rw = m.x1 - m.x0, rh = m.y1 - m.y0;
      if (m.area < minArea || Math.min(rw, rh) < minSide) break;
      const mu = (m.x0 + m.x1) / 2 - half, mv = (m.y0 + m.y1) / 2 - half;
      rects.push({ cx: ox + cx + mu * c - mv * s, cy: oy + cy + mu * s + mv * c, w: rw, h: rh, angle });
      total += m.area;
      // Take it out (with a one-cell edge) and look for the next one.
      for (let v = Math.max(0, m.y0 - 1); v < Math.min(U, m.y1 + 1); v++) {
        for (let u = Math.max(0, m.x0 - 1); u < Math.min(U, m.x1 + 1); u++) r[v * U + u] = 0;
      }
    }
    // Prefer the angle whose biggest rectangle is biggest, then the one that covers most.
    const first = rects.length ? rects[0].w * rects[0].h : 0;
    const firstBest = best.length ? best[0].w * best[0].h : 0;
    if (first > firstBest * 1.02 || (first >= firstBest * 0.98 && total > bestTotal)) { best = rects; bestTotal = total; }
  }
  return best;
}

/** Colours the page might be: the commonest smooth colours (paper is smooth; photos and stone aren't). */
export function pageCandidates(img: Img, max = 4): { rgb: [number, number, number]; spread: number }[] {
  const { width: w, height: h, data } = img;
  const ring = Math.max(1, Math.round(Math.min(w, h) * 0.06));
  const bins = new Float64Array(512);
  const sums = new Float64Array(512 * 3);
  const L = (i: number) => 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  let n = 0;
  for (let y = ring; y < h - ring; y++) {
    for (let x = ring; x < w - ring; x++) {
      const i = y * w + x;
      if (Math.abs(L(i + 1) - L(i - 1)) + Math.abs(L(i + w) - L(i - w)) > 14) continue;
      const j = i * 4;
      const bin = ((data[j] >> 5) << 6) | ((data[j + 1] >> 5) << 3) | (data[j + 2] >> 5);
      bins[bin]++; sums[bin * 3] += data[j]; sums[bin * 3 + 1] += data[j + 1]; sums[bin * 3 + 2] += data[j + 2];
      n++;
    }
  }
  const order = [...bins.keys()].sort((a, b) => bins[b] - bins[a]);
  const out: { rgb: [number, number, number]; spread: number }[] = [];
  for (const b of order) {
    if (out.length >= max || bins[b] < n * 0.03) break;
    const rgb: [number, number, number] = [sums[b * 3] / bins[b], sums[b * 3 + 1] / bins[b], sums[b * 3 + 2] / bins[b]];
    const P = lab(...rgb);
    const ds: number[] = [];
    for (let j = 0; j < data.length; j += 12) {
      const q = lab(data[j], data[j + 1], data[j + 2]);
      const d = Math.hypot(q[0] - P[0], q[1] - P[1], q[2] - P[2]);
      if (d < 40) ds.push(d);
    }
    ds.sort((a, b) => a - b);
    out.push({ rgb, spread: ds.length ? ds[Math.floor(ds.length / 2)] : 0 });
  }
  if (!out.length) out.push(findPageColour(img));
  return out;
}

/** Find the items on a page, trying the likeliest page colours and keeping the clearest result. */
export function detectItems(img: Img): Detection {
  let best: { d: Detection; score: number } | null = null;
  for (const c of pageCandidates(img)) {
    const d = detectWith(img, c.rgb, c.spread);
    // Several separate photo-sized boxes beat one giant box round everything (the square root
    // makes five 100×100 photos count for more than one 250×200 blob).
    const score = d.items.reduce((s, f) => s + Math.sqrt(f.w * f.h) * (f.partial ? 0.1 : f.sure ? 1 : 0.6), 0);
    if (!best || score > best.score) best = { d, score };
  }
  return best!.d;
}

/**
 * Pixels on long, straight, level or upright lines in an edge mask (allowing small breaks and a
 * slight slope), widened by a pixel each side. These are the sides of photos and cards.
 */
export function straightLines(edges: Uint8Array, w: number, h: number, minLen: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const GAP = 2, OFF = 4;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? edges[y * w + x] : 0);
  // A real side has calm on at least one side of it; texture (stone, carpet) is busy on both.
  // Beyond the frame counts as busy: nothing is known there.
  const seen = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? edges[y * w + x] : 1);
  const calmBeside = (a: number, b: number, fixed: number, level: boolean) => {
    let n1 = 0, n2 = 0;
    for (let k = a; k <= b; k++) {
      n1 += level ? seen(k, fixed - OFF) : seen(fixed - OFF, k);
      n2 += level ? seen(k, fixed + OFF) : seen(fixed + OFF, k);
    }
    return Math.min(n1, n2) < (b - a + 1) * 0.35;
  };
  // Level lines: walk each row, looking at it and the rows either side.
  for (let y = 0; y < h; y++) {
    let start = -1, last = -1;
    for (let x = 0; x <= w; x++) {
      const on = x < w && (at(x, y) || at(x, y - 1) || at(x, y + 1));
      if (on) { if (start < 0) start = x; last = x; }
      if (start >= 0 && (x === w || (!on && x - last > GAP))) {
        if (last - start + 1 >= minLen && calmBeside(start, last, y, true)) for (let k = start; k <= last; k++) for (let d = -1; d <= 1; d++) if (y + d >= 0 && y + d < h) out[(y + d) * w + k] = 1;
        start = -1;
      }
    }
  }
  // Upright lines: the same down each column.
  for (let x = 0; x < w; x++) {
    let start = -1, last = -1;
    for (let y = 0; y <= h; y++) {
      const on = y < h && (at(x, y) || at(x - 1, y) || at(x + 1, y));
      if (on) { if (start < 0) start = y; last = y; }
      if (start >= 0 && (y === h || (!on && y - last > GAP))) {
        if (last - start + 1 >= minLen && calmBeside(start, last, x, false)) for (let k = start; k <= last; k++) for (let d = -1; d <= 1; d++) if (x + d >= 0 && x + d < w) out[k * w + x + d] = 1;
        start = -1;
      }
    }
  }
  return out;
}

/**
 * Wipe out busy surfaces running off the edge of the frame: a stone or wood table, carpet, a
 * patterned tablecloth. They're all texture and no colour of their own, which photos rarely are,
 * and a photo pressed right up against one would otherwise merge into it.
 */
export function ignoreSurface(colour: Uint8Array, edges: Uint8Array, w: number, h: number): void {
  const S = SETTINGS;
  const r = Math.max(2, Math.round(Math.min(w, h) * S.SURFACE_R));
  const e = windowSums(edges, w, h, r), c = windowSums(colour, w, h, r);
  const busy = new Uint8Array(w * h);
  for (let i = 0; i < busy.length; i++) {
    busy[i] = e.sum[i] > e.size[i] * S.SURFACE_EDGES && c.sum[i] < c.size[i] * S.SURFACE_COLOUR ? 1 : 0;
  }
  // A photo's edge is a long straight line; the wiping stops there, so it can't spread into a
  // photo's own trees or sky.
  const lines = straightLines(edges, w, h, Math.round(Math.min(w, h) * S.LINE_MIN));
  for (let i = 0; i < busy.length; i++) if (lines[i]) busy[i] = 0;
  const m = 6; // "runs off the edge": within a few pixels of it
  for (const p of patchesOf(busy, w, h, w * h * 0.02)) {
    if (!(p.xMin <= m || p.yMin <= m || p.xMax >= w - 1 - m || p.yMax >= h - 1 - m)) continue;
    for (let k = 0; k < p.count; k++) { colour[p.pix[k]] = 0; edges[p.pix[k]] = 0; }
  }
}

/**
 * Is there a picture inside this rectangle, or just blank paper? Measured as the spread of
 * brightness and colour over a grid of points, away from its edges.
 */
export function hasPicture(img: Img, r: RotRect): boolean {
  const { width: w, height: h, data } = img;
  const t = (r.angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const n = 16;
  let sL = 0, qL = 0, sA = 0, qA = 0, sB = 0, qB = 0, k = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const u = ((i + 0.5) / n - 0.5) * r.w * 0.8, v = ((j + 0.5) / n - 0.5) * r.h * 0.8;
    const x = Math.round(r.cx + u * c - v * s), y = Math.round(r.cy + u * s + v * c);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const q = (y * w + x) * 4;
    const L = 0.299 * data[q] + 0.587 * data[q + 1] + 0.114 * data[q + 2];
    const A = data[q] - data[q + 1], B = 0.5 * (data[q] + data[q + 1]) - data[q + 2];
    sL += L; qL += L * L; sA += A; qA += A * A; sB += B; qB += B * B; k++;
  }
  if (k < 8) return false;
  const sd = (s1: number, s2: number) => Math.sqrt(Math.max(0, s2 / k - (s1 / k) ** 2));
  return sd(sL, qL) >= SETTINGS.PICTURE_SPREAD || Math.hypot(sd(sA, qA), sd(sB, qB)) >= SETTINGS.PICTURE_SPREAD * 0.7;
}

/** Solid shapes for the things on the page: mask, outlines filled in, thin bridges cut. */
export function itemShapes(img: Img, page: [number, number, number], spread: number): { m: Uint8Array; edges: Uint8Array } {
  const { width: w, height: h } = img;
  const S = SETTINGS;
  const N = w * h;
  const short = Math.min(w, h);
  const rc = Math.max(1, Math.round(short * S.CLOSE_R));
  const ro = Math.max(1, Math.round(short * S.OPEN_R));
  const rcut = Math.max(1, Math.round(short * S.CUT_R));
  // 1. Specks and pen strokes go from the colour mask; edges stay even when thin, because a
  //    photo's outline is often all that separates a pale sky from pale paper.
  const { colour, edges } = itemMasks(img, page, spread);
  ignoreSurface(colour, edges, w, h);
  let m = dilate(erode(colour, w, h, ro), w, h, ro);
  for (let i = 0; i < N; i++) m[i] |= edges[i];
  m = erode(dilate(m, w, h, rc), w, h, rc); // mend small breaks in outlines

  // 2. Fill each outline in, so a photo becomes one solid shape. (Not a frame running round the
  //    whole page, like the table showing at the edges: filling that would swallow everything.)
  const filled = new Uint8Array(N);
  for (const p of patchesOf(m, w, h, 1)) {
    const sg = solidGrid(p, w);
    if (sg.solid > N * S.MAX_AREA) { for (let k = 0; k < p.count; k++) filled[p.pix[k]] = 1; continue; }
    for (let gy = 1; gy < sg.bh - 1; gy++) {
      for (let gx = 1; gx < sg.bw - 1; gx++) if (sg.g[gy * sg.bw + gx]) filled[(p.yMin - 1 + gy) * w + (p.xMin - 1 + gx)] = 1;
    }
  }
  // 3. Cut thin bridges (stray lines, a strip of page mended shut) so separate things come apart.
  m = dilate(erode(filled, w, h, rcut), w, h, rcut);
  return { m, edges };
}

/** Find the items on a page whose paper is `page`. `img` is a small RGBA copy of the page photo. */
export function detectWith(img: Img, page: [number, number, number], spread: number): Detection {
  const { width: w, height: h } = img;
  const S = SETTINGS;
  const N = w * h;
  const short = Math.min(w, h);
  const minArea = N * S.MIN_AREA, minSide = short * S.MIN_SIDE;
  const { m, edges } = itemShapes(img, page, spread);
  let lines: Uint8Array | null = null; // straight sides, found only if needed

  const found: Found[] = [];
  const near = Math.max(1.5, short * S.EDGE_NEAR); // this close to the frame counts as cut off
  const offEdge = (r: RotRect) => corners(r).some(([x, y]) => x < near || y < near || x > w - near || y > h - near);
  const touchesFrame = (p: Patch) => p.xMin === 0 || p.yMin === 0 || p.xMax === w - 1 || p.yMax === h - 1;
  let doubtful = false; // set while looking at pieces cut out of stacked photos
  const take = (patch: Patch): void => {
    const { pix, count, xMin, yMin, xMax, yMax } = patch;
    const { solid } = solidGrid(patch, w);
    if (solid < minArea) return;
    const rowMin = new Int32Array(h).fill(w), rowMax = new Int32Array(h).fill(-1);
    for (let k = 0; k < count; k++) {
      const i = pix[k], x = i % w, y = (i - x) / w;
      if (x < rowMin[y]) rowMin[y] = x;
      if (x > rowMax[y]) rowMax[y] = x;
    }
    const pts: Pt[] = [];
    for (let y = yMin; y <= yMax; y++) {
      if (rowMax[y] < 0) return;
      pts.push([rowMin[y], y], [rowMax[y] + 1, y], [rowMin[y], y + 1], [rowMax[y] + 1, y + 1]);
    }
    let r = minAreaRect(hull(pts));
    const before = r.w * r.h;
    const fill = Math.min(1, solid / Math.max(1, before));

    if (fill >= S.SPLIT_BELOW && before <= N * S.MAX_AREA) {
      // One clean item. Trim thin things stuck to its sides (a pen line, a ribbon end, tape).
      r = trimSides(r, pix, count, w);
      const trimmed = 1 - (r.w * r.h) / Math.max(1, before);
      if (Math.min(r.w, r.h) < minSide) return;
      if (Math.abs(r.angle) < S.SNAP_DEG) {
        const b = bboxOf(r);
        r = { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, w: b.x1 - b.x0, h: b.y1 - b.y0, angle: 0 };
      }
      const partial = offEdge(r) || (xMin === 0 && yMin === 0 && xMax === w - 1 && yMax === h - 1);
      found.push({ ...r, fill, partial, sure: !doubtful && !partial && fill >= S.SURE_FILL && trimmed < S.TRIM_SURE });
      return;
    }

    // Several things touching: take them apart, biggest rectangle first. The biggest piece is the
    // photo being scanned; much smaller pieces stuck to it are bits of neighbouring photos or the
    // table, so they're skipped unless they're about as big.
    const parts = peel(patch, w, Math.abs(r.angle) < S.SNAP_DEG ? [0] : [0, r.angle], minArea, minSide);
    const mainArea = parts.length ? parts[0].w * parts[0].h : 0;
    for (const q0 of parts) {
      const q = Math.abs(q0.angle) < S.SNAP_DEG ? { ...q0, angle: 0 } : q0;
      if (q.w * q.h > N * S.MAX_AREA) return;
      const partial = offEdge(q) || q.w * q.h < mainArea * S.PEEL_KEEP;
      found.push({ ...q, fill: 1, partial, sure: !doubtful && !partial && q.w * q.h >= N * S.PEEL_SURE });
    }
  };
  for (const patch of patchesOf(m, w, h, minArea * 0.5)) {
    const bw = patch.xMax - patch.xMin + 1, bh = patch.yMax - patch.yMin + 1;
    const tooLong = Math.max(bw, bh) / Math.min(bw, bh) > S.PRINT_LONGEST;
    if (!touchesFrame(patch) && !tooLong) { take(patch); continue; }
    // Runs off the frame (the photo being scanned joined to its neighbours in the next sleeves),
    // or too long to be one print (photos stacked with no gap): cut it along the photos' straight
    // sides and look at the pieces one by one.
    lines ??= straightLines(edges, w, h, Math.round(short * S.LINE_MIN));
    const piece = new Uint8Array(N);
    for (let k = 0; k < patch.count; k++) if (!lines[patch.pix[k]]) piece[patch.pix[k]] = 1;
    const pieces = patchesOf(dilate(erode(piece, w, h, 1), w, h, 1), w, h, minArea * 0.5);
    if (pieces.length <= 1) { take(patch); continue; }
    // Pieces of photos stacked with no gap can be cut in the wrong place: always worth a look.
    doubtful = tooLong && !touchesFrame(patch);
    const before = found.length;
    for (const q of pieces) take(q);
    doubtful = false;
    // One whole photo cut free of its surroundings is fine; several cut from one shape may have
    // been cut in the wrong place, so they all get a look.
    const cut = found.slice(before).filter((f) => !f.partial);
    if (cut.length > 1) for (const f of cut) f.sure = false;
  }

  // Something lying on top of a photo (a sticker) belongs to the photo: keep only the bigger one.
  // Blank paper (an empty sleeve, the page itself picked up as a shape) isn't an item at all.
  found.sort((a, b) => b.w * b.h - a.w * a.h);
  const items: Found[] = [];
  for (const f of found) if (hasPicture(img, f) && !items.some((k) => insideShare(f, k) > 0.8)) items.push(f);
  // Reading order: top to bottom, then left to right within a row.
  items.sort((a, b) => (Math.abs(a.cy - b.cy) < Math.min(a.h, b.h) / 2 ? a.cx - b.cx : a.cy - b.cy));

  const whole = items.filter((f) => !f.partial);
  let status: Detection['status'] = 'ready';
  let why = '';
  if (!whole.length) {
    status = 'check';
    why = items.length
      ? 'Only photos cut off at the edge were found. Keep one, mark the photo, or keep the whole page.'
      : 'No separate items found. Mark them, or keep the whole page.';
  } else if (whole.some((f) => !f.sure)) {
    status = 'check';
    why = 'Some items are an odd shape or touch each other. Check the boxes.';
  }
  return { items, page: [Math.round(page[0]), Math.round(page[1]), Math.round(page[2])], status, why };
}

/** Move a rectangle found on the small copy into full-size photo pixels. */
export function scaleRect<T extends RotRect>(r: T, sx: number, sy = sx): T {
  return { ...r, cx: r.cx * sx, cy: r.cy * sy, w: r.w * sx, h: r.h * sy };
}
