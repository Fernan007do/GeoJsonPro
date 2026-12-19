/**
 * Manzanas precalculadas de una zona: todas las caras cerradas que forman sus
 * calles (polygonize), con un índice espacial para encontrar al instante la
 * que contiene un clic. Las líneas de corte se aplican encima, recalculando
 * solo las caras que tocan. Funciones puras: sin red ni IndexedDB.
 */
import Flatbush from 'flatbush';
import type { Position } from 'geojson';
import { finishBlock, type BBox, type BlockResult, type FinishOptions } from '../geo/blockFromLines';
import { makeLocalProjection, METERS_PER_DEG_LAT, type XY } from '../geo/localProjection';
import { extendDangles, nodeLines } from '../geo/noding';
import { pointInRing, polygonize, signedArea } from '../geo/polygonize';

/** Anillo cerrado en [lon, lat]. */
export type Ring = Position[];

export interface ComputedFaces {
  /** Caras enteras dentro del bbox de la zona. */
  faces: Ring[];
  /** Caras que se salen del bbox: puede faltar alguna calle afuera. */
  partial: Ring[];
}

function ringBBox(r: Position[]): BBox {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of r) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

const boxesTouch = (a: BBox, b: BBox) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

/** Recuadro agrandado `m` metros. */
function grow(b: BBox, m: number): BBox {
  const dLat = m / METERS_PER_DEG_LAT;
  const dLon = dLat / Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180);
  return [b[0] - dLon, b[1] - dLat, b[2] + dLon, b[3] + dLat];
}

/** Caras cerradas que forman las líneas dentro de `bbox` (lo pesado: va en un Worker). */
export function computeFaces(lines: Position[][], bbox: BBox): ComputedFaces {
  const proj = makeLocalProjection((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2);
  const sw = proj.toXY(bbox[0], bbox[1]);
  const ne = proj.toXY(bbox[2], bbox[3]);
  const touches = (a: XY, b: XY) =>
    !(Math.max(a[0], b[0]) < sw[0] || Math.min(a[0], b[0]) > ne[0] || Math.max(a[1], b[1]) < sw[1] || Math.min(a[1], b[1]) > ne[1]);
  const inside = (p: XY) => p[0] >= sw[0] && p[0] <= ne[0] && p[1] >= sw[1] && p[1] <= ne[1];

  const xy = lines.map((l) => l.map((p) => proj.toXY(p[0], p[1])));
  const rings = polygonize(nodeLines(xy, touches));
  const out: ComputedFaces = { faces: [], partial: [] };
  for (const r of rings) {
    const ll = r.map(([x, y]) => proj.toLonLat(x, y) as Position);
    (r.every(inside) ? out.faces : out.partial).push(ll);
  }
  return out;
}

// ---------------------------------------------------------------- índice

export interface FaceSet {
  faces: Ring[];
  boxes: BBox[];
  index: Flatbush | null;
}

export function buildFaceSet(faces: Ring[]): FaceSet {
  const boxes = faces.map(ringBBox);
  if (faces.length === 0) return { faces, boxes, index: null };
  const index = new Flatbush(faces.length);
  for (const b of boxes) index.add(b[0], b[1], b[2], b[3]);
  index.finish();
  return { faces, boxes, index };
}

function search(set: FaceSet, b: BBox): number[] {
  return set.index ? set.index.search(b[0], b[1], b[2], b[3]) : [];
}

/** Área aproximada (m²) de un anillo en [lon, lat]. */
export function ringAreaM2(r: Ring): number {
  const proj = makeLocalProjection(r[0][0], r[0][1]);
  return signedArea(r.map((p) => proj.toXY(p[0], p[1])));
}

/** La cara más chica que contiene el punto (las islas quedan dentro de la cara que las rodea). */
export function findFace(set: FaceSet, p: Position): number | null {
  let best: number | null = null;
  let bestArea = Infinity;
  for (const i of search(set, [p[0], p[1], p[0], p[1]])) {
    if (!pointInRing(p as XY, set.faces[i] as XY[])) continue;
    const a = ringAreaM2(set.faces[i]);
    if (a < bestArea) {
      bestArea = a;
      best = i;
    }
  }
  return best;
}

// ---------------------------------------------------------------- líneas de corte

export interface LineSet {
  lines: Position[][];
  boxes: BBox[];
  index: Flatbush | null;
}

export function buildLineSet(lines: Position[][]): LineSet {
  const boxes = lines.map(ringBBox);
  if (lines.length === 0) return { lines, boxes, index: null };
  const index = new Flatbush(lines.length);
  for (const b of boxes) index.add(b[0], b[1], b[2], b[3]);
  index.finish();
  return { lines, boxes, index };
}

/** Clave de un anillo que no depende del vértice de inicio. */
function ringKey(r: Ring): string {
  return r
    .slice(0, -1)
    .map((p) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`)
    .sort()
    .join(';');
}

/** Un punto apenas adentro de una cara (antihoraria: el interior queda a la izquierda). */
function interiorPoint(ring: XY[]): XY {
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 0.05) continue;
    const p: XY = [(a[0] + b[0]) / 2 - (dy / len) * 0.01, (a[1] + b[1]) / 2 + (dx / len) * 0.01];
    if (pointInRing(p, ring)) return p;
  }
  return ring[0];
}

export interface FacesWithCuts {
  set: FaceSet;
  /** Líneas de corte ya prolongadas hasta la calle (como se usaron para partir las caras). */
  cuts: Position[][];
}

/**
 * Aplica las líneas de corte a las caras de la zona. Solo se recalculan las
 * caras que toca alguna línea (agrupadas cuando comparten caras), usando las
 * calles reales de ese sector: así una línea que sale del final de una calle
 * sin salida se engancha igual que antes.
 */
export function applyCuts(base: FaceSet, streets: LineSet, cuts: Position[][], snapMeters = 12): FacesWithCuts {
  if (cuts.length === 0 || base.faces.length === 0) return { set: base, cuts };

  // Caras que toca cada línea (por recuadro, con el margen de enganche).
  const touched = cuts.map((c) => search(base, grow(ringBBox(c), snapMeters)));

  // Agrupar líneas que comparten caras (unión-búsqueda).
  const parent = cuts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map<number, number>();
  touched.forEach((faces, ci) => {
    for (const f of faces) {
      const o = owner.get(f);
      if (o === undefined) owner.set(f, ci);
      else parent[find(ci)] = find(o);
    }
  });
  const groups = new Map<number, number[]>();
  cuts.forEach((_, ci) => {
    if (touched[ci].length === 0) return;
    const g = find(ci);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(ci);
  });

  const removed = new Set<number>();
  const added: Ring[] = [];
  const extended: Position[][] = cuts.map((c, ci) => (touched[ci].length ? [] : c));

  for (const members of groups.values()) {
    const faceIds = [...new Set(members.flatMap((ci) => touched[ci]))];
    let region = base.boxes[faceIds[0]];
    for (const f of faceIds) {
      const b = base.boxes[f];
      region = [Math.min(region[0], b[0]), Math.min(region[1], b[1]), Math.max(region[2], b[2]), Math.max(region[3], b[3])];
    }
    region = grow(region, 1);
    const proj = makeLocalProjection((region[0] + region[2]) / 2, (region[1] + region[3]) / 2);
    const toXY = (p: Position): XY => proj.toXY(p[0], p[1]);
    const sw = toXY([region[0], region[1]]);
    const ne = toXY([region[2], region[3]]);
    const touches = (a: XY, b: XY) =>
      !(Math.max(a[0], b[0]) < sw[0] || Math.min(a[0], b[0]) > ne[0] || Math.max(a[1], b[1]) < sw[1] || Math.min(a[1], b[1]) > ne[1]);

    const near = streets.index ? streets.index.search(region[0], region[1], region[2], region[3]) : [];
    const streetsXY = near.map((i) => streets.lines[i].map(toXY));
    const cutsXY = extendDangles(members.map((ci) => cuts[ci].map(toXY)), streetsXY, snapMeters);
    members.forEach((ci, k) => (extended[ci] = cutsXY[k].map(([x, y]) => proj.toLonLat(x, y) as Position)));

    const rings = polygonize(nodeLines([...streetsXY, ...cutsXY], touches));
    const old = faceIds.map((f) => base.faces[f].map(toXY));
    for (const r of rings) {
      const p = interiorPoint(r);
      if (old.some((o) => pointInRing(p, o))) added.push(r.map(([x, y]) => proj.toLonLat(x, y) as Position));
    }
    for (const f of faceIds) removed.add(f);
  }

  // Las caras de islas que no tocó ninguna línea aparecen de nuevo: no repetirlas.
  const kept = base.faces.filter((_, i) => !removed.has(i));
  const keys = new Set(kept.map(ringKey));
  const fresh = added.filter((r) => {
    const k = ringKey(r);
    if (keys.has(k)) return false;
    keys.add(k);
    return true;
  });
  return { set: buildFaceSet([...kept, ...fresh]), cuts: extended };
}

// ---------------------------------------------------------------- clic

/** Manzana que contiene el clic, a partir de las caras precalculadas. */
export function blockFromFaces(
  data: FacesWithCuts,
  partial: FaceSet,
  opts: FinishOptions,
): BlockResult & { faceIndex?: number } {
  const i = findFace(data.set, opts.click);
  if (i === null) {
    // Si el clic cae en una cara cortada por el borde de la zona, faltan datos.
    return findFace(partial, opts.click) === null ? { ok: false, reason: 'no-face' } : { ok: false, reason: 'incomplete' };
  }
  const ring = data.set.faces[i];
  const proj = makeLocalProjection(opts.click[0], opts.click[1]);
  const toXY = (p: Position): XY => proj.toXY(p[0], p[1]);
  const ringXY = ring.map(toXY);
  const box = grow(data.set.boxes[i], 2);
  const cutsXY = data.cuts.filter((c) => boxesTouch(ringBBox(c), box)).map((c) => c.map(toXY));
  return { ...finishBlock(ringXY, signedArea(ringXY), cutsXY, proj, opts), faceIndex: i };
}
