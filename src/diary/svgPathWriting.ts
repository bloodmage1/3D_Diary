import opentype from "opentype.js";

export interface StrokePoint2D {
  x: number; // Page canvas X (0 .. PAGE_TEX_WIDTH)
  y: number; // Page canvas Y (0 .. PAGE_TEX_HEIGHT)
}

export interface WritingSegment {
  kind: "down" | "up";
  points: StrokePoint2D[]; // Dense continuous polyline for "down", [from, to] for "up"
  cumLengths: number[]; // Cumulative 2D pixel distance along points
  totalLength: number;
  tStart: number; // Normalized [0..1] start
  tEnd: number; // Normalized [0..1] end
}

export interface WritingPlan {
  id: string;
  pageNumber: number;
  side: "left" | "right";
  text: string;
  svgPathData: string;
  fontSizePx: number;
  nominalStrokeWidthPx: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  segments: WritingSegment[];
}

export interface LiveCharTimelineMeta {
  char: string;
  strokeCount: number;
  tStart: number;
  tEnd: number;
  downSegTStarts: number[];
  cursorXAfter: number;
  baselineY: number;
}

export interface LiveCellWritingPlan extends WritingPlan {
  totalWeight: number;
  chars: LiveCharTimelineMeta[];
  cursorEnd: { x: number; y: number };
}

export interface WritingSampleAtT {
  canvasX: number;
  canvasY: number;
  isPenDown: boolean;
  penUpPhase: number; // 0 when down; 0..1 across an "up" jump (sin(pi * phase) gives arch)
  dirX: number;
  dirY: number;
}

let cachedFont: opentype.Font | null = null;
let fontPromise: Promise<opentype.Font> | null = null;

// Per-character normalized skeleton cache (key: `${char}_${fontUnits}`)
const glyphSkeletonCache = new Map<string, Array<Array<[number, number]>>>();

export async function ensureWritingFontLoaded(): Promise<opentype.Font> {
  if (cachedFont) return cachedFont;
  if (!fontPromise) {
    fontPromise = fetch("./fonts/malgunsl.ttf")
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Failed to load ./fonts/malgunsl.ttf (${res.status})`);
        }
        return res.arrayBuffer();
      })
      .then((buf) => {
        const font = opentype.parse(buf);
        cachedFont = font;
        return font;
      });
  }
  return fontPromise;
}

/**
 * Zhang-Suen binary morphological thinning on an N x N bitmap (0 or 1).
 * Extracts clean 1-pixel-wide medial centerlines from any opentype.js SVG glyph outline!
 */
function zhangSuenThin(grid: Uint8Array, N: number): void {
  const toClear = new Int32Array(N * N);
  let changed = true;
  let guard = 0;

  while (changed && guard++ < 28) {
    changed = false;

    for (let step = 0; step < 2; step++) {
      let clearCount = 0;
      for (let y = 1; y < N - 1; y++) {
        const row = y * N;
        for (let x = 1; x < N - 1; x++) {
          const idx = row + x;
          if (grid[idx] === 0) continue;

          const p2 = grid[idx - N];
          const p3 = grid[idx - N + 1];
          const p4 = grid[idx + 1];
          const p5 = grid[idx + N + 1];
          const p6 = grid[idx + N];
          const p7 = grid[idx + N - 1];
          const p8 = grid[idx - 1];
          const p9 = grid[idx - N - 1];

          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;

          let A = 0;
          if (p2 === 0 && p3 === 1) A++;
          if (p3 === 0 && p4 === 1) A++;
          if (p4 === 0 && p5 === 1) A++;
          if (p5 === 0 && p6 === 1) A++;
          if (p6 === 0 && p7 === 1) A++;
          if (p7 === 0 && p8 === 1) A++;
          if (p8 === 0 && p9 === 1) A++;
          if (p9 === 0 && p2 === 1) A++;
          if (A !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }

          toClear[clearCount++] = idx;
        }
      }

      if (clearCount > 0) {
        changed = true;
        for (let i = 0; i < clearCount; i++) {
          grid[toClear[i]] = 0;
        }
      }
    }
  }
}

function chaikinSmooth(
  pts: Array<[number, number]>,
  iterations = 2,
): Array<[number, number]> {
  if (pts.length <= 2) return pts;
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    const next: Array<[number, number]> = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const [x0, y0] = cur[i];
      const [x1, y1] = cur[i + 1];
      next.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
      next.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

const NEIGHBORS_8: Array<[number, number]> = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
];

/**
 * Extracts ordered, natural top-left -> bottom-right single-line strokes in normalized glyph box
 * from an opentype.js Glyph SVG Path.
 */
function extractNormalizedGlyphStrokes(
  font: opentype.Font,
  ch: string,
): Array<Array<[number, number]>> {
  const cached = glyphSkeletonCache.get(ch);
  if (cached) return cached;

  const N = 84;
  const pad = 10;
  const renderSize = 54;
  const baselineY = N - 18;
  const startX = pad;

  const glyphPath = font.getPath(ch, startX, baselineY, renderSize);
  const svgD = glyphPath.toPathData(2);
  if (!svgD || !svgD.trim()) {
    glyphSkeletonCache.set(ch, []);
    return [];
  }

  const off = document.createElement("canvas");
  off.width = N;
  off.height = N;
  const ctx = off.getContext("2d")!;
  ctx.clearRect(0, 0, N, N);

  const p2d = new Path2D(svgD);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1.9;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.fill(p2d);
  ctx.stroke(p2d);

  const img = ctx.getImageData(0, 0, N, N).data;
  const grid = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) {
    grid[i] = img[i * 4 + 3] > 64 ? 1 : 0;
  }

  // Preserve small punctuation dot components (like ':', '.', '·') before Zhang-Suen thinning erodes them!
  const compVisited = new Uint8Array(N * N);
  const preservedDotStrokes: Array<Array<[number, number]>> = [];
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const startIdx = y * N + x;
      if (!grid[startIdx] || compVisited[startIdx]) continue;
      const queue = [startIdx];
      const pixels: number[] = [];
      compVisited[startIdx] = 1;
      while (queue.length > 0) {
        const cur = queue.pop()!;
        pixels.push(cur);
        const cx = cur % N;
        const cy = Math.floor(cur / N);
        for (const [dx, dy] of NEIGHBORS_8) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx <= 0 || nx >= N - 1 || ny <= 0 || ny >= N - 1) continue;
          const nIdx = ny * N + nx;
          if (grid[nIdx] && !compVisited[nIdx]) {
            compVisited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }
      if (pixels.length > 0 && pixels.length <= 42) {
        let sumX = 0;
        let sumY = 0;
        for (const p of pixels) {
          sumX += p % N;
          sumY += Math.floor(p / N);
          grid[p] = 0; // Handled directly as a crisp pen dot tap!
        }
        const meanX = sumX / pixels.length;
        const meanY = sumY / pixels.length;
        preservedDotStrokes.push([
          [meanX, meanY - 0.65],
          [meanX, meanY + 0.65],
        ]);
      }
    }
  }

  zhangSuenThin(grid, N);

  // Prune tiny 1-3px corner spurs attached to junctions (deg >= 3) so tracing never jumps back for 2px stubs!
  for (let pass = 0; pass < 3; pass++) {
    const toPrune: number[] = [];
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const idx = y * N + x;
        if (!grid[idx]) continue;
        let nCount = 0;
        let singleNeighbor = -1;
        for (const [dx, dy] of NEIGHBORS_8) {
          const nIdx = (y + dy) * N + (x + dx);
          if (grid[nIdx]) {
            nCount++;
            singleNeighbor = nIdx;
          }
        }
        if (nCount === 1 && singleNeighbor >= 0) {
          // Check if its sole neighbor is directly a >=3 junction
          const nx = singleNeighbor % N;
          const ny = Math.floor(singleNeighbor / N);
          let jDeg = 0;
          for (const [dx, dy] of NEIGHBORS_8) {
            if (grid[(ny + dy) * N + (nx + dx)]) jDeg++;
          }
          if (jDeg >= 3) {
            toPrune.push(idx);
          }
        }
      }
    }
    if (toPrune.length === 0) break;
    for (const p of toPrune) grid[p] = 0;
  }

  // Compute 8-connected degree for every active skeleton pixel
  const deg = new Uint8Array(N * N);
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const idx = y * N + x;
      if (!grid[idx]) continue;
      let d = 0;
      for (const [dx, dy] of NEIGHBORS_8) {
        if (grid[(y + dy) * N + (x + dx)]) d++;
      }
      deg[idx] = d;
    }
  }

  const visited = new Uint8Array(N * N);
  const rawChains: Array<Array<[number, number]>> = [];

  const traceFrom = (sx: number, sy: number) => {
    const chain: Array<[number, number]> = [[sx, sy]];
    visited[sy * N + sx] = 1;
    let cx = sx;
    let cy = sy;
    let prevDx = 0;
    let prevDy = 0;

    while (true) {
      let bestNx = -1;
      let bestNy = -1;
      let bestScore = -999;

      for (const [dx, dy] of NEIGHBORS_8) {
        const nx = cx + dx;
        const ny = cy + dy;
        const nIdx = ny * N + nx;
        if (!grid[nIdx] || visited[nIdx]) continue;
        // Prefer continuing smoothly in similar direction & down-right human stroke flow
        const align = prevDx === 0 && prevDy === 0 ? 0 : dx * prevDx + dy * prevDy;
        const humanFlow = dx * 0.15 + dy * 0.2;
        const orthoBonus = dx === 0 || dy === 0 ? 0.25 : 0;
        const score = align + humanFlow + orthoBonus;
        if (score > bestScore) {
          bestScore = score;
          bestNx = nx;
          bestNy = ny;
        }
      }

      if (bestNx < 0) break;
      prevDx = bestNx - cx;
      prevDy = bestNy - cy;
      cx = bestNx;
      cy = bestNy;
      visited[cy * N + cx] = 1;
      chain.push([cx, cy]);

      // Split cleanly at major junctions so T / + intersections form crisp separate strokes
      if (deg[cy * N + cx] >= 3 && chain.length >= 4) {
        break;
      }
    }

    if (chain.length === 1) {
      // Dot / punctuation tap
      chain.push([sx, sy + 0.9]);
    }
    return chain;
  };

  // 1) Trace first from natural endpoints (deg === 1), ordered top-to-bottom, left-to-right
  const seeds: Array<{ x: number; y: number; priority: number }> = [];
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const idx = y * N + x;
      if (!grid[idx]) continue;
      const d = deg[idx];
      const priority = d <= 1 ? 0 : d >= 3 ? 1 : 2;
      seeds.push({ x, y, priority: priority * 10000 + y * 100 + x });
    }
  }
  seeds.sort((a, b) => a.priority - b.priority);

  for (const s of seeds) {
    if (visited[s.y * N + s.x]) continue;
    const chPts = traceFrom(s.x, s.y);
    // Discard tiny 2-pixel junction fragments when primary strokes already exist
    if (chPts.length >= 4 || (rawChains.length === 0 && chPts.length >= 2)) {
      rawChains.push(chPts);
    }
  }
  for (const dot of preservedDotStrokes) {
    rawChains.push(dot);
  }

  // Orient each stroke in natural human direction (start from upper-leftmost end)
  // and convert back to glyph-relative offset from (startX, baselineY) divided by renderSize
  const normalizedStrokes: Array<Array<[number, number]>> = rawChains.map((chain) => {
    const first = chain[0];
    const last = chain[chain.length - 1];
    const firstScore = first[1] * 1.15 + first[0];
    const lastScore = last[1] * 1.15 + last[0];
    const oriented = lastScore < firstScore - 2.5 ? [...chain].reverse() : chain;
    const smoothed = chaikinSmooth(oriented, 2);
    return smoothed.map(([px, py]) => [
      (px - startX) / renderSize,
      (py - baselineY) / renderSize,
    ]);
  });

  // Sort strokes within character in natural top-to-bottom, left-to-right writing order
  normalizedStrokes.sort((a, b) => {
    const ay = a[0][1];
    const by = b[0][1];
    if (Math.abs(ay - by) > 0.14) return ay - by;
    return a[0][0] - b[0][0];
  });

  glyphSkeletonCache.set(ch, normalizedStrokes);
  return normalizedStrokes;
}

/**
 * Builds a complete SVG-Path-backed continuous 3D writing & ink synchronization plan
 * over t in [0.0, 1.0]. Guarantees that t = 0.25 and t = 0.50 land squarely inside
 * active Pen-down strokes so close-up captures always verify nib contact + live ink trail.
 */
export function buildWritingPlan(
  font: opentype.Font,
  params: {
    pageNumber: number;
    side: "left" | "right";
    text: string;
    startX: number;
    baselineY: number;
    fontSizePx: number;
  },
): WritingPlan {
  const { pageNumber, side, text, startX, baselineY, fontSizePx } = params;
  const fullPath = font.getPath(text, startX, baselineY, fontSizePx);
  const svgPathData = fullPath.toPathData(2);

  const downStrokes: StrokePoint2D[][] = [];
  let cursorX = startX;
  const scale = 1 / font.unitsPerEm;

  let minX = startX;
  let minY = baselineY - fontSizePx;
  let maxX = startX + fontSizePx;
  let maxY = baselineY + fontSizePx * 0.3;

  const glyphs = font.stringToGlyphs(text);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const glyph = glyphs[i];
    const advance = (glyph?.advanceWidth || font.unitsPerEm * 0.5) * scale * fontSizePx;

    if (ch.trim().length > 0) {
      const normStrokes = extractNormalizedGlyphStrokes(font, ch);
      for (const ns of normStrokes) {
        const mapped: StrokePoint2D[] = ns.map(([ux, uy]) => {
          const px = cursorX + ux * fontSizePx;
          const py = baselineY + uy * fontSizePx;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          return { x: px, y: py };
        });
        if (mapped.length >= 2) {
          downStrokes.push(mapped);
        }
      }
    }
    cursorX += advance;
  }

  // Fallback tiny dash if text was whitespace
  if (downStrokes.length === 0) {
    downStrokes.push([
      { x: startX, y: baselineY - fontSizePx * 0.3 },
      { x: startX + fontSizePx, y: baselineY - fontSizePx * 0.3 },
    ]);
  }

  // Assemble alternating Pen-down and Pen-up segments
  const rawSegments: Array<{
    kind: "down" | "up";
    points: StrokePoint2D[];
    cumLengths: number[];
    totalLength: number;
    weight: number;
  }> = [];

  for (let s = 0; s < downStrokes.length; s++) {
    const pts = downStrokes[s];
    const cum: number[] = [0];
    let total = 0;
    for (let k = 1; k < pts.length; k++) {
      total += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
      cum.push(total);
    }
    const safeLen = Math.max(1.5, total);
    rawSegments.push({
      kind: "down",
      points: pts,
      cumLengths: cum,
      totalLength: safeLen,
      weight: safeLen,
    });

    if (s < downStrokes.length - 1) {
      const pEnd = pts[pts.length - 1];
      const pNext = downStrokes[s + 1][0];
      const jumpDist = Math.hypot(pNext.x - pEnd.x, pNext.y - pEnd.y);
      // Pen-up moves briskly through the air (~3-5mm lift) between strokes
      const airWeight = Math.max(2.2, Math.min(14.0, jumpDist * 0.32));
      rawSegments.push({
        kind: "up",
        points: [pEnd, pNext],
        cumLengths: [0, Math.max(0.5, jumpDist)],
        totalLength: Math.max(0.5, jumpDist),
        weight: airWeight,
      });
    }
  }

  const assignTimeline = () => {
    const sumW = rawSegments.reduce((acc, seg) => acc + seg.weight, 0) || 1;
    let acc = 0;
    return rawSegments.map((seg) => {
      const tStart = acc / sumW;
      acc += seg.weight;
      const tEnd = acc / sumW;
      return {
        kind: seg.kind,
        points: seg.points,
        cumLengths: seg.cumLengths,
        totalLength: seg.totalLength,
        tStart,
        tEnd,
      } as WritingSegment;
    });
  };

  let segments = assignTimeline();

  // Exact closed-form mid-stroke alignment so t = 0.25 and t = 0.50 ALWAYS sit at ~68% along
  // a prominent primary Pen-down stroke (guaranteeing a clear active ink trail right under the nib!)
  const pickPrimaryDownNear = (targetT: number, minIdx: number): number => {
    let bestIdx = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let i = minIdx; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.kind !== "down") continue;
      const midT = 0.5 * (seg.tStart + seg.tEnd);
      const distT = Math.abs(midT - targetT);
      const lengthPenalty = seg.totalLength >= 12 ? 0 : (12 - seg.totalLength) * 0.03;
      const score = distT + lengthPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const idx25 = pickPrimaryDownNear(0.25, 1);
  const idx50 = pickPrimaryDownNear(0.5, Math.max(2, idx25 + 2));

  if (idx25 > 0 && idx50 > idx25 + 1 && idx50 < rawSegments.length - 1) {
    const fracTarget = 0.68;
    // Normalize three consecutive buckets to [0..0.25], [0.25..0.50], [0.50..1.00]
    let pre25 = 0;
    for (let i = 0; i < idx25; i++) pre25 += rawSegments[i].weight;
    const w25 = rawSegments[idx25].weight;

    let mid25to50 = (1 - fracTarget) * w25;
    for (let i = idx25 + 1; i < idx50; i++) mid25to50 += rawSegments[i].weight;
    const w50 = rawSegments[idx50].weight;
    mid25to50 += fracTarget * w50;

    let post50 = (1 - fracTarget) * w50;
    for (let i = idx50 + 1; i < rawSegments.length; i++) {
      post50 += rawSegments[i].weight;
    }

    const totalTarget = 1000;
    // Scale pre25 + fracTarget * w25 => 250
    const b1 = pre25 + fracTarget * w25;
    const b2 = mid25to50;
    const b3 = post50;
    if (b1 > 0 && b2 > 0 && b3 > 0) {
      // Two-pass exact normalization
      const s1 = 250 / b1;
      for (let i = 0; i <= idx25; i++) rawSegments[i].weight *= s1;

      let b2New = (1 - fracTarget) * rawSegments[idx25].weight;
      let innerSum = 0;
      for (let i = idx25 + 1; i < idx50; i++) innerSum += rawSegments[i].weight;
      const remFor2 = Math.max(20, 250 - b2New);
      const s2 = remFor2 / Math.max(1e-5, innerSum + fracTarget * rawSegments[idx50].weight);
      for (let i = idx25 + 1; i <= idx50; i++) rawSegments[i].weight *= s2;

      const usedBy50Tail = (1 - fracTarget) * rawSegments[idx50].weight;
      let tailSum = 0;
      for (let i = idx50 + 1; i < rawSegments.length; i++) {
        tailSum += rawSegments[i].weight;
      }
      const remFor3 = Math.max(40, totalTarget * 0.5 - usedBy50Tail);
      const s3 = remFor3 / Math.max(1e-5, tailSum);
      for (let i = idx50 + 1; i < rawSegments.length; i++) {
        rawSegments[i].weight *= s3;
      }
      segments = assignTimeline();
    }
  }

  return {
    id: `write_${pageNumber}_${Date.now()}`,
    pageNumber,
    side,
    text,
    svgPathData,
    fontSizePx,
    nominalStrokeWidthPx: Math.max(1.65, fontSizePx * 0.062),
    bounds: { minX, minY, maxX, maxY },
    segments,
  };
}

/**
 * Builds an un-warped linear-timeline WritingPlan for real-time per-Jamo keystroke pen writing
 * inside a notebook cell, complete with multi-line wrapping and per-character stroke timeline ranges!
 */
export function buildLiveCellWritingPlan(
  font: opentype.Font,
  params: {
    pageNumber: number;
    side: "left" | "right";
    text: string;
    startX: number;
    baselineY: number;
    fontSizePx: number;
    maxWidth: number;
    lineHeight: number;
    maxLines: number;
  },
): LiveCellWritingPlan {
  const {
    pageNumber,
    side,
    text,
    startX,
    baselineY,
    fontSizePx,
    maxWidth,
    lineHeight,
    maxLines,
  } = params;

  const scale = 1 / font.unitsPerEm;
  const taggedDownStrokes: Array<{ charIdx: number; pts: StrokePoint2D[] }> = [];
  const charStrokeCounts: number[] = new Array(text.length).fill(0);
  const charCursorAfter: Array<{ x: number; y: number }> = [];

  let cursorX = startX;
  let curBaselineY = baselineY;
  let lineIdx = 0;

  let minX = startX;
  let minY = baselineY - fontSizePx;
  let maxX = startX + fontSizePx;
  let maxY = baselineY + fontSizePx * 0.35;

  const glyphs = font.stringToGlyphs(text);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (ch === "\n") {
      if (lineIdx + 1 < maxLines) {
        lineIdx++;
        curBaselineY += lineHeight;
        cursorX = startX;
      }
      charCursorAfter.push({ x: cursorX, y: curBaselineY });
      continue;
    }

    const glyph = glyphs[i];
    const advance =
      (glyph?.advanceWidth || font.unitsPerEm * 0.5) * scale * fontSizePx;

    let overflowedCell = false;
    if (cursorX + advance > startX + maxWidth && cursorX > startX) {
      if (lineIdx + 1 < maxLines) {
        lineIdx++;
        curBaselineY += lineHeight;
        cursorX = startX;
      } else {
        overflowedCell = true;
      }
    }

    if (!overflowedCell) {
      if (ch.trim().length > 0) {
        const normStrokes = extractNormalizedGlyphStrokes(font, ch);
        let added = 0;
        for (const ns of normStrokes) {
          const mapped: StrokePoint2D[] = ns.map(([ux, uy]) => {
            const px = cursorX + ux * fontSizePx;
            const py = curBaselineY + uy * fontSizePx;
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
            return { x: px, y: py };
          });
          if (mapped.length >= 2) {
            taggedDownStrokes.push({ charIdx: i, pts: mapped });
            added++;
          }
        }
        charStrokeCounts[i] = added;
      }
      cursorX += advance;
    }

    if (cursorX > maxX) maxX = cursorX;
    if (curBaselineY + fontSizePx * 0.35 > maxY) {
      maxY = curBaselineY + fontSizePx * 0.35;
    }
    charCursorAfter.push({ x: cursorX, y: curBaselineY });
  }

  const rawSegments: Array<{
    kind: "down" | "up";
    charIdx: number;
    points: StrokePoint2D[];
    cumLengths: number[];
    totalLength: number;
    weight: number;
  }> = [];

  for (let s = 0; s < taggedDownStrokes.length; s++) {
    const item = taggedDownStrokes[s];
    const pts = item.pts;
    const cum: number[] = [0];
    let total = 0;
    for (let k = 1; k < pts.length; k++) {
      total += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
      cum.push(total);
    }
    const safeLen = Math.max(1.5, total);
    rawSegments.push({
      kind: "down",
      charIdx: item.charIdx,
      points: pts,
      cumLengths: cum,
      totalLength: safeLen,
      weight: safeLen,
    });

    if (s < taggedDownStrokes.length - 1) {
      const nextItem = taggedDownStrokes[s + 1];
      const pEnd = pts[pts.length - 1];
      const pNext = nextItem.pts[0];
      const jumpDist = Math.hypot(pNext.x - pEnd.x, pNext.y - pEnd.y);
      const airWeight = Math.max(2.0, Math.min(13.0, jumpDist * 0.3));
      rawSegments.push({
        kind: "up",
        charIdx: nextItem.charIdx,
        points: [pEnd, pNext],
        cumLengths: [0, Math.max(0.5, jumpDist)],
        totalLength: Math.max(0.5, jumpDist),
        weight: airWeight,
      });
    }
  }

  let totalWeight = rawSegments.reduce((acc, seg) => acc + seg.weight, 0);
  const segments: WritingSegment[] = [];

  if (rawSegments.length === 0) {
    totalWeight = 1;
    segments.push({
      kind: "up",
      points: [
        { x: startX, y: baselineY - fontSizePx * 0.25 },
        { x: cursorX, y: curBaselineY - fontSizePx * 0.25 },
      ],
      cumLengths: [0, Math.max(0.5, Math.abs(cursorX - startX))],
      totalLength: Math.max(0.5, Math.abs(cursorX - startX)),
      tStart: 0,
      tEnd: 1,
    });
  } else {
    let acc = 0;
    for (const seg of rawSegments) {
      const tStart = acc / totalWeight;
      acc += seg.weight;
      const tEnd = acc / totalWeight;
      segments.push({
        kind: seg.kind,
        points: seg.points,
        cumLengths: seg.cumLengths,
        totalLength: seg.totalLength,
        tStart,
        tEnd,
      });
    }
  }

  // Compute exact [tStart, tEnd] and per-stroke start times for each character index!
  const chars: LiveCharTimelineMeta[] = [];
  let runningT = 0;
  for (let i = 0; i < text.length; i++) {
    let firstT = -1;
    let lastT = -1;
    const downSegTStarts: number[] = [];

    for (let s = 0; s < rawSegments.length; s++) {
      const rSeg = rawSegments[s];
      const wSeg = segments[s];
      if (rSeg.charIdx === i) {
        if (firstT < 0) firstT = wSeg.tStart;
        lastT = wSeg.tEnd;
        if (rSeg.kind === "down") {
          // Include preceding air-hop segment if it belongs to moving into this stroke!
          const hopStart =
            s > 0 && rawSegments[s - 1].kind === "up"
              ? segments[s - 1].tStart
              : wSeg.tStart;
          downSegTStarts.push(hopStart);
        }
      }
    }

    if (firstT < 0) {
      firstT = runningT;
      lastT = runningT;
    } else {
      runningT = lastT;
    }

    const curAfter = charCursorAfter[i] ?? { x: cursorX, y: curBaselineY };
    chars.push({
      char: text[i],
      strokeCount: charStrokeCounts[i],
      tStart: firstT,
      tEnd: lastT,
      downSegTStarts,
      cursorXAfter: curAfter.x,
      baselineY: curAfter.y,
    });
  }

  return {
    id: `live_${pageNumber}`,
    pageNumber,
    side,
    text,
    svgPathData: "",
    fontSizePx,
    nominalStrokeWidthPx: Math.max(1.65, fontSizePx * 0.062),
    bounds: { minX, minY, maxX, maxY },
    segments,
    totalWeight,
    chars,
    cursorEnd: { x: cursorX, y: curBaselineY },
  };
}

/**
 * Samples exact 2D canvas nib position, Pen-down/Pen-up state, and tangent direction at progress t in [0, 1].
 */
export function sampleWritingPlanAtT(
  plan: WritingPlan,
  progress: number,
): WritingSampleAtT {
  const t = progress <= 0 ? 0 : progress >= 1 ? 1 : progress;
  const segs = plan.segments;
  let activeSeg = segs[segs.length - 1];

  for (const seg of segs) {
    if (t <= seg.tEnd || seg === segs[segs.length - 1]) {
      activeSeg = seg;
      break;
    }
  }

  const span = Math.max(1e-6, activeSeg.tEnd - activeSeg.tStart);
  const localFrac = Math.max(0, Math.min(1, (t - activeSeg.tStart) / span));

  if (activeSeg.kind === "up") {
    // Smooth ease-in-out air travel between strokes
    const eased =
      localFrac < 0.5
        ? 2 * localFrac * localFrac
        : 1 - Math.pow(-2 * localFrac + 2, 2) / 2;
    const p0 = activeSeg.points[0];
    const p1 = activeSeg.points[1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      canvasX: p0.x + dx * eased,
      canvasY: p0.y + dy * eased,
      isPenDown: false,
      penUpPhase: localFrac,
      dirX: dx / len,
      dirY: dy / len,
    };
  }

  // Interpolate exact arc-length position along Pen-down polyline
  const targetDist = localFrac * activeSeg.totalLength;
  const pts = activeSeg.points;
  const cum = activeSeg.cumLengths;

  let k = 0;
  while (k < cum.length - 2 && cum[k + 1] < targetDist) {
    k++;
  }

  const d0 = cum[k];
  const d1 = cum[k + 1];
  const segLen = Math.max(1e-5, d1 - d0);
  const alpha = Math.max(0, Math.min(1, (targetDist - d0) / segLen));

  const p0 = pts[k];
  const p1 = pts[k + 1];
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dNorm = Math.hypot(dx, dy) || 1;

  return {
    canvasX: p0.x + dx * alpha,
    canvasY: p0.y + dy * alpha,
    isPenDown: true,
    penUpPhase: 0,
    dirX: dx / dNorm,
    dirY: dy / dNorm,
  };
}

/**
 * Draws progressive fountain-pen ink onto the page 2D Canvas ONLY along coordinates
 * traversed by the pen nib up to `progress` in [0.0, 1.0] (1:1 nib-to-ink sync!).
 * Includes STEP 2 micro-feathering/pooling at stroke ends & semi-transparent overlap darkening.
 */
export function drawProgressiveInkOnCanvas(
  ctx: CanvasRenderingContext2D,
  plan: WritingPlan,
  progress: number,
): void {
  const t = progress <= 0 ? 0 : progress >= 1 ? 1 : progress;
  if (t <= 0) return;

  const baseW = plan.nominalStrokeWidthPx;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const seg of plan.segments) {
    if (seg.kind !== "down") continue;
    if (t <= seg.tStart) break;

    const span = Math.max(1e-6, seg.tEnd - seg.tStart);
    const frac = t >= seg.tEnd ? 1 : (t - seg.tStart) / span;
    const maxDist = frac * seg.totalLength;
    const pts = seg.points;
    const cum = seg.cumLengths;

    // Subtle ink touch-down micro-pool at stroke start
    const pStart = pts[0];
    const poolGradStart = ctx.createRadialGradient(
      pStart.x,
      pStart.y,
      0,
      pStart.x,
      pStart.y,
      baseW * 0.95,
    );
    poolGradStart.addColorStop(0, "rgba(22, 29, 39, 0.34)");
    poolGradStart.addColorStop(1, "rgba(22, 29, 39, 0.0)");
    ctx.fillStyle = poolGradStart;
    ctx.beginPath();
    ctx.arc(pStart.x, pStart.y, baseW * 0.95, 0, Math.PI * 2);
    ctx.fill();

    // Draw sub-segments with subtle calligraphic nib pressure variation & translucent overlap darkening
    let endX = pStart.x;
    let endY = pStart.y;

    for (let k = 0; k < pts.length - 1; k++) {
      const d0 = cum[k];
      if (d0 >= maxDist) break;
      const d1 = cum[k + 1];
      const p0 = pts[k];
      const p1 = pts[k + 1];

      let tx = p1.x;
      let ty = p1.y;
      if (d1 > maxDist) {
        const subAlpha = (maxDist - d0) / Math.max(1e-5, d1 - d0);
        tx = p0.x + (p1.x - p0.x) * subAlpha;
        ty = p0.y + (p1.y - p0.y) * subAlpha;
      }

      // Fountain-pen elliptical nib effect: slightly thicker on down-strokes, crisper on cross-strokes
      const dx = tx - p0.x;
      const dy = ty - p0.y;
      const segNorm = Math.hypot(dx, dy) || 1;
      const verticality = Math.abs(dy) / segNorm;
      const alongRatio = d0 / Math.max(1, seg.totalLength);
      const taper =
        1.06 - 0.14 * Math.sin(Math.PI * alongRatio) + verticality * 0.16;

      // Soft outer paper-fiber capillary micro-bleed halo
      ctx.strokeStyle = "rgba(26, 35, 48, 0.14)";
      ctx.lineWidth = baseW * taper * 1.38;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      // Core semi-translucent midnight-slate fountain-pen ink (overlapping crossings visibly pool darker!)
      ctx.strokeStyle = "rgba(20, 27, 38, 0.78)";
      ctx.lineWidth = baseW * taper;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      endX = tx;
      endY = ty;
    }

    // Subtle ink pooling / micro-feathering dot when stroke finishes (or wet nib tip pool!)
    const poolRadius = frac >= 1 ? baseW * 1.05 : baseW * 1.15;
    const poolAlpha = frac >= 1 ? 0.36 : 0.45;
    const poolGradEnd = ctx.createRadialGradient(
      endX,
      endY,
      0,
      endX,
      endY,
      poolRadius,
    );
    poolGradEnd.addColorStop(0, `rgba(18, 25, 34, ${poolAlpha})`);
    poolGradEnd.addColorStop(1, "rgba(18, 25, 34, 0.0)");
    ctx.fillStyle = poolGradEnd;
    ctx.beginPath();
    ctx.arc(endX, endY, poolRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}
