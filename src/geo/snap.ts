/**
 * Enganche de las puntas de las líneas de corte a la calle u otra línea de
 * corte más cercana. Funciones puras, en [lon, lat].
 */
import type { Position } from 'geojson';
import { makeLocalProjection, type XY } from './localProjection';
import { closestOnSegment, nearestOnLines } from './noding';

export type EndStatus = 'pegada' | 'suelta';

/** Por debajo de esta distancia (m) se considera que la punta ya toca la línea. */
const TOUCH_M = 0.05;

/**
 * Punto más cercano a `p` sobre las líneas, si está a `tol` metros o menos.
 * Devuelve la distancia en metros.
 */
export function snapPoint(p: Position, lines: Position[][], tol: number): { point: Position; dist: number } | null {
  const proj = makeLocalProjection(p[0], p[1]);
  const xy = lines.map((l) => l.map((q) => proj.toXY(q[0], q[1])));
  const b = nearestOnLines([0, 0], xy);
  if (!b || b.dist > tol) return null;
  return { point: proj.toLonLat(b.point[0], b.point[1]), dist: b.dist };
}

/**
 * Pega cada punta de la línea a la calle u otra línea más cercana si está a
 * `tol` metros o menos. Devuelve la línea (con las puntas movidas) y el estado
 * de cada punta.
 */
export function snapCutEnds(
  line: Position[],
  others: Position[][],
  tol: number,
): { line: Position[]; ends: [EndStatus, EndStatus] } {
  if (line.length < 2) return { line, ends: ['suelta', 'suelta'] };
  const out = line.slice();
  const ends: EndStatus[] = [];
  for (const i of [0, out.length - 1]) {
    const s = snapPoint(out[i], others, tol);
    if (s) {
      if (s.dist >= TOUCH_M) out[i] = s.point;
      ends.push('pegada');
    } else ends.push('suelta');
  }
  return { line: out, ends: ends as [EndStatus, EndStatus] };
}

export interface CutDiagnostics {
  /** Puntas pegadas (o a menos de la tolerancia, que se prolongan al calcular). */
  pegadas: Position[];
  /** Puntas que no llegan a ninguna línea: no cierran ninguna manzana. */
  sueltas: Position[];
  /** Cruces de cada línea de corte con calles y otras líneas de corte. */
  nodos: Position[];
}

/**
 * Para el modo diagnóstico: estado de las puntas de cada línea de corte y sus
 * cruces con las calles y con las demás líneas de corte.
 */
export function cutDiagnostics(cuts: Position[][], streets: Position[][], tol: number): CutDiagnostics {
  const out: CutDiagnostics = { pegadas: [], sueltas: [], nodos: [] };
  cuts.forEach((cut, ci) => {
    if (cut.length < 2) return;
    const proj = makeLocalProjection(cut[0][0], cut[0][1]);
    const toXY = (p: Position): XY => proj.toXY(p[0], p[1]);
    const c = cut.map(toXY);
    // Solo las líneas cercanas (recuadro de la línea + tolerancia).
    const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs) - tol, Math.max(...xs) + tol, Math.min(...ys) - tol, Math.max(...ys) + tol];
    const others = [...streets, ...cuts.filter((_, k) => k !== ci)]
      .map((l) => l.map(toXY))
      .filter((l) => l.some((p, i) => {
        const q = l[i + 1] ?? p;
        return !(Math.max(p[0], q[0]) < x0 || Math.min(p[0], q[0]) > x1 || Math.max(p[1], q[1]) < y0 || Math.min(p[1], q[1]) > y1);
      }));

    for (const [p, endSeg] of [
      [c[0], 0],
      [c[c.length - 1], c.length - 2],
    ] as const) {
      // También cuenta llegar a otro tramo de la misma línea (una línea que se cierra sobre sí misma).
      const self = c.length > 2 ? [c] : [];
      const b = nearestOnLines(p, [...others, ...self], (li, si) => li === others.length && si === endSeg);
      (b && b.dist <= tol ? out.pegadas : out.sueltas).push(proj.toLonLat(p[0], p[1]));
    }

    for (let i = 0; i + 1 < c.length; i++)
      for (const o of others)
        for (let j = 0; j + 1 < o.length; j++) {
          const x = segmentCross(c[i], c[i + 1], o[j], o[j + 1]);
          if (x) out.nodos.push(proj.toLonLat(x[0], x[1]));
        }
  });
  return out;
}

function segmentCross(a: XY, b: XY, c: XY, d: XY): XY | null {
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) {
    // Paralelos: si se tocan en una punta, esa punta es el nodo.
    for (const p of [c, d]) if (closestOnSegment(p, a, b).dist < 1e-6) return p;
    return null;
  }
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return [a[0] + t * rx, a[1] + t * ry];
}
