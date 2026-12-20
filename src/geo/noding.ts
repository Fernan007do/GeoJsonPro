import type { XY } from './localProjection';

export type Edge = [XY, XY];

/** Clave de nodo: coordenadas redondeadas al milímetro. */
export function nodeKey(p: XY): string {
  return `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
}

interface Seg {
  a: XY;
  b: XY;
  splits: { t: number; p: XY }[];
}

const PARAM_EPS = 1e-9;
const DIST_EPS = 1e-6;

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/**
 * Nodifica un conjunto de polilíneas: corta cada segmento en todos los puntos
 * donde toca a otro, y devuelve aristas sin duplicados. Es lo que necesita
 * polygonize para encontrar caras cerradas.
 *
 * `keepSegment` permite descartar segmentos (por ejemplo, fuera del área de interés).
 */
export function nodeLines(lines: XY[][], keepSegment?: (a: XY, b: XY) => boolean): Edge[] {
  const segs: Seg[] = [];
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      if (Math.abs(a[0] - b[0]) < DIST_EPS && Math.abs(a[1] - b[1]) < DIST_EPS) continue;
      if (keepSegment && !keepSegment(a, b)) continue;
      segs.push({ a, b, splits: [] });
    }
  }

  // Grilla espacial para no comparar todos contra todos.
  const CELL = 40;
  const grid = new Map<string, number[]>();
  segs.forEach((s, idx) => {
    const x0 = Math.floor(Math.min(s.a[0], s.b[0]) / CELL);
    const x1 = Math.floor(Math.max(s.a[0], s.b[0]) / CELL);
    const y0 = Math.floor(Math.min(s.a[1], s.b[1]) / CELL);
    const y1 = Math.floor(Math.max(s.a[1], s.b[1]) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        let cell = grid.get(k);
        if (!cell) grid.set(k, (cell = []));
        cell.push(idx);
      }
    }
  });

  const tested = new Set<number>();
  const n = segs.length;
  for (const cell of grid.values()) {
    for (let ii = 0; ii < cell.length; ii++) {
      for (let jj = ii + 1; jj < cell.length; jj++) {
        const i = Math.min(cell[ii], cell[jj]);
        const j = Math.max(cell[ii], cell[jj]);
        const pairKey = i * n + j;
        if (tested.has(pairKey)) continue;
        tested.add(pairKey);
        intersect(segs[i], segs[j]);
      }
    }
  }

  const edges: Edge[] = [];
  const seen = new Set<string>();
  for (const s of segs) {
    const pts: { t: number; p: XY }[] = [{ t: 0, p: s.a }, ...s.splits, { t: 1, p: s.b }];
    pts.sort((u, v) => u.t - v.t);
    let prev = pts[0];
    for (let k = 1; k < pts.length; k++) {
      const cur = pts[k];
      const ka = nodeKey(prev.p);
      const kb = nodeKey(cur.p);
      if (ka === kb) continue;
      const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (!seen.has(ek)) {
        seen.add(ek);
        edges.push([prev.p, cur.p]);
      }
      prev = cur;
    }
  }
  return edges;
}

function intersect(s1: Seg, s2: Seg): void {
  const [px, py] = s1.a;
  const rx = s1.b[0] - px;
  const ry = s1.b[1] - py;
  const [qx, qy] = s2.a;
  const sx = s2.b[0] - qx;
  const sy = s2.b[1] - qy;

  // Descarte rápido por bbox.
  if (
    Math.max(s1.a[0], s1.b[0]) < Math.min(s2.a[0], s2.b[0]) - DIST_EPS ||
    Math.max(s2.a[0], s2.b[0]) < Math.min(s1.a[0], s1.b[0]) - DIST_EPS ||
    Math.max(s1.a[1], s1.b[1]) < Math.min(s2.a[1], s2.b[1]) - DIST_EPS ||
    Math.max(s2.a[1], s2.b[1]) < Math.min(s1.a[1], s1.b[1]) - DIST_EPS
  ) {
    return;
  }

  const denom = cross(rx, ry, sx, sy);
  const qpx = qx - px;
  const qpy = qy - py;
  const len1 = Math.hypot(rx, ry);
  const len2 = Math.hypot(sx, sy);

  if (Math.abs(denom) > 1e-12 * len1 * len2) {
    const t = cross(qpx, qpy, sx, sy) / denom;
    const u = cross(qpx, qpy, rx, ry) / denom;
    if (t < -PARAM_EPS || t > 1 + PARAM_EPS || u < -PARAM_EPS || u > 1 + PARAM_EPS) return;
    const tc = Math.min(1, Math.max(0, t));
    const uc = Math.min(1, Math.max(0, u));
    // Si toca un extremo, usar exactamente ese extremo para que los nodos coincidan.
    let p: XY;
    if (tc === 0) p = s1.a;
    else if (tc === 1) p = s1.b;
    else if (uc === 0) p = s2.a;
    else if (uc === 1) p = s2.b;
    else p = [px + tc * rx, py + tc * ry];
    if (tc > 0 && tc < 1) s1.splits.push({ t: tc, p });
    if (uc > 0 && uc < 1) s2.splits.push({ t: uc, p });
    return;
  }

  // Paralelos: ¿colineales?
  const distToLine = Math.abs(cross(qpx, qpy, rx, ry)) / len1;
  if (distToLine > DIST_EPS) return;
  const rr = rx * rx + ry * ry;
  const ss = sx * sx + sy * sy;
  for (const p of [s2.a, s2.b]) {
    const t = ((p[0] - px) * rx + (p[1] - py) * ry) / rr;
    if (t > PARAM_EPS && t < 1 - PARAM_EPS) s1.splits.push({ t, p });
  }
  for (const p of [s1.a, s1.b]) {
    const u = ((p[0] - qx) * sx + (p[1] - qy) * sy) / ss;
    if (u > PARAM_EPS && u < 1 - PARAM_EPS) s2.splits.push({ t: u, p });
  }
}

/** Punto más cercano a p sobre el segmento ab. */
export function closestOnSegment(p: XY, a: XY, b: XY): { point: XY; dist: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  const point: XY = [a[0] + t * dx, a[1] + t * dy];
  return { point, dist: Math.hypot(p[0] - point[0], p[1] - point[1]) };
}

/**
 * Punto más cercano a `p` sobre cualquiera de las líneas. `skip(li, si)` permite
 * ignorar segmentos (por ejemplo, el propio segmento extremo de la línea).
 */
export function nearestOnLines(
  p: XY,
  lines: XY[][],
  skip?: (lineIndex: number, segIndex: number) => boolean,
): { point: XY; dist: number } | null {
  let best: { point: XY; dist: number } | null = null;
  lines.forEach((l, li) => {
    for (let i = 0; i + 1 < l.length; i++) {
      if (skip?.(li, i)) continue;
      const c = closestOnSegment(p, l[i], l[i + 1]);
      if (!best || c.dist < best.dist) best = c;
    }
  });
  return best;
}

/** Tolerancia de enganche de los proyectos que no la configuraron (la de siempre). */
export const LEGACY_SNAP_METERS = 12;

/**
 * Las líneas de corte dibujadas a mano suelen quedar cortas o pasarse apenas.
 * Si un extremo queda a menos de `tolerance` metros de otra línea, se lo
 * prolonga hasta cruzarla (con un pequeño sobrepaso que luego se poda).
 */
export function extendDangles(targets: XY[][], others: XY[][], tolerance: number): XY[][] {
  const all = [...others, ...targets];
  return targets.map((line, li) => {
    if (line.length < 2) return line;
    const out = line.slice();
    const selfIndex = others.length + li;
    for (const end of ['start', 'end'] as const) {
      const p = end === 'start' ? out[0] : out[out.length - 1];
      // No engancharse con el propio segmento extremo.
      const endSeg = end === 'start' ? 0 : line.length - 2;
      const b = nearestOnLines(p, all, (li, si) => li === selfIndex && si === endSeg);
      if (!b || b.dist > tolerance || b.dist < 1e-6) continue;
      const dx = b.point[0] - p[0];
      const dy = b.point[1] - p[1];
      const k = (b.dist + 0.5) / b.dist; // sobrepaso de 0,5 m
      const ext: XY = [p[0] + dx * k, p[1] + dy * k];
      if (end === 'start') out.unshift(ext);
      else out.push(ext);
    }
    return out;
  });
}
