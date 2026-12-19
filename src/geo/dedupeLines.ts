/**
 * Utilidades para combinar vías de dos fuentes (OpenStreetMap y Overture) sin
 * repetir tramos. Sin imports a propósito: este archivo lo usa también el
 * script `scripts/calles.ts`, que corre directo en Node.
 */
type Pos = number[]; // [lon, lat]

const M_PER_DEG = 111_320;

/** Proyección local equirectangular (metros) alrededor de una latitud. */
function projector(lat0: number) {
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  return (p: Pos): [number, number] => [p[0] * kx, p[1] * M_PER_DEG];
}

function distToSeg(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx - p[0];
  const y = a[1] + t * dy - p[1];
  return Math.sqrt(x * x + y * y);
}

/** Puntos cada `step` metros a lo largo de la línea (incluye los extremos). */
function sample(line: [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [line[0]];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

export interface DedupeOptions {
  /** Distancia máxima (m) para considerar que un punto ya está cubierto por una vía de referencia. */
  toleranceMeters?: number;
  /** Fracción de la línea que tiene que estar cubierta para descartarla. */
  coveredFraction?: number;
  /** Cada cuántos metros se muestrea la línea candidata. */
  stepMeters?: number;
}

/**
 * Indica, para cada línea candidata, si está (casi) superpuesta a alguna de
 * las líneas de referencia: al menos `coveredFraction` de sus puntos quedan a
 * menos de `toleranceMeters` de una referencia.
 */
export function overlapsReference(candidates: Pos[][], reference: Pos[][], opts: DedupeOptions = {}): boolean[] {
  const tol = opts.toleranceMeters ?? 8;
  const frac = opts.coveredFraction ?? 0.8;
  const step = opts.stepMeters ?? 5;
  const all = [...candidates, ...reference].flat();
  if (all.length === 0) return candidates.map(() => false);
  const lat0 = all.reduce((s, p) => s + p[1], 0) / all.length;
  const toXY = projector(lat0);

  // Grilla de segmentos de referencia.
  const CELL = 50;
  const grid = new Map<string, [[number, number], [number, number]][]>();
  for (const line of reference) {
    const xy = line.map(toXY);
    for (let i = 0; i + 1 < xy.length; i++) {
      const a = xy[i];
      const b = xy[i + 1];
      const x0 = Math.floor((Math.min(a[0], b[0]) - tol) / CELL);
      const x1 = Math.floor((Math.max(a[0], b[0]) + tol) / CELL);
      const y0 = Math.floor((Math.min(a[1], b[1]) - tol) / CELL);
      const y1 = Math.floor((Math.max(a[1], b[1]) + tol) / CELL);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const k = `${x},${y}`;
          let c = grid.get(k);
          if (!c) grid.set(k, (c = []));
          c.push([a, b]);
        }
    }
  }

  const covered = (p: [number, number]) => {
    const cell = grid.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`);
    return !!cell && cell.some(([a, b]) => distToSeg(p, a, b) <= tol);
  };

  return candidates.map((line) => {
    if (line.length < 2) return true;
    const pts = sample(line.map(toXY), step);
    let n = 0;
    for (const p of pts) if (covered(p)) n++;
    return n / pts.length >= frac;
  });
}

/**
 * Recorta una línea a un recuadro [oeste, sur, este, norte]: se queda con los
 * tramos de vértices adentro (más el vértice siguiente/anterior afuera, para no
 * acortar la calle en el borde). Puede devolver varias partes.
 */
export function clipLineToBBox(line: Pos[], b: [number, number, number, number]): Pos[][] {
  const inside = (p: Pos) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
  const keep = line.map((p, i) => inside(p) || (i > 0 && inside(line[i - 1])) || (i + 1 < line.length && inside(line[i + 1])));
  const out: Pos[][] = [];
  let cur: Pos[] = [];
  for (let i = 0; i < line.length; i++) {
    if (keep[i]) cur.push(line[i]);
    else {
      if (cur.length >= 2) out.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 2) out.push(cur);
  // Segmentos que cruzan el recuadro sin vértices adentro: se conservan enteros.
  if (out.length === 0) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const c = line[i + 1];
      if (
        Math.max(a[0], c[0]) >= b[0] &&
        Math.min(a[0], c[0]) <= b[2] &&
        Math.max(a[1], c[1]) >= b[1] &&
        Math.min(a[1], c[1]) <= b[3]
      )
        out.push([a, c]);
    }
  }
  return out;
}

/** Redondea a 6 decimales (~11 cm) y quita vértices repetidos. */
export function roundLine(line: Pos[]): Pos[] {
  const out: Pos[] = [];
  for (const p of line) {
    const q = [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  return out;
}

/** Largo aproximado de una línea en metros. */
export function lengthMeters(line: Pos[]): number {
  if (line.length < 2) return 0;
  const toXY = projector(line[0][1]);
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = toXY(line[i]);
    const b = toXY(line[i + 1]);
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}

/** Punto a mitad de recorrido de la línea. */
export function midpoint(line: Pos[]): Pos {
  const total = lengthMeters(line);
  if (total === 0) return line[0];
  const toXY = projector(line[0][1]);
  let acc = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = toXY(line[i]);
    const b = toXY(line[i + 1]);
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + d >= total / 2) {
      const t = d === 0 ? 0 : (total / 2 - acc) / d;
      return [line[i][0] + (line[i + 1][0] - line[i][0]) * t, line[i][1] + (line[i + 1][1] - line[i][1]) * t];
    }
    acc += d;
  }
  return line[line.length - 1];
}
