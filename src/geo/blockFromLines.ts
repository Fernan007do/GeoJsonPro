import { area, booleanPointInPolygon, buffer, difference, featureCollection, simplify } from '@turf/turf';
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';
import { makeLocalProjection, METERS_PER_DEG_LAT, type XY } from './localProjection';
import { closestOnSegment, extendDangles, nodeLines } from './noding';
import { pointInRing, polygonize, signedArea } from './polygonize';
import { roundGeometry } from './round';

export type BBox = [number, number, number, number]; // [oeste, sur, este, norte]

export interface BlockInput {
  click: [number, number]; // [lon, lat]
  /** Vías de OSM (calles, vías férreas, ríos), cada una como lista de [lon, lat]. */
  lines: Position[][];
  /** Líneas de corte del usuario. */
  cutLines: Position[][];
  /** Recuadro cubierto por los datos descargados. */
  dataBBox: BBox;
  shrinkMeters: number;
  /** Cuánto encoger del lado de las líneas de corte (por defecto, igual que shrinkMeters). */
  cutShrinkMeters?: number;
  simplifyMeters: number;
  /** Tolerancia para enganchar extremos de líneas de corte (m). */
  cutLineSnapMeters?: number;
}

export type BlockResult =
  | { ok: true; polygon: Feature<Polygon | MultiPolygon>; faceAreaM2: number; areaM2: number }
  | { ok: false; reason: 'no-face' | 'incomplete' | 'too-small' };

/**
 * Calcula la manzana que contiene el clic a partir de las vías que la rodean:
 * nodificar → poligonizar → cara más chica que contiene el clic → encoger → simplificar.
 * Función pura: no hace pedidos de red.
 */
export function blockFromLines(input: BlockInput): BlockResult {
  const [lon0, lat0] = input.click;
  const proj = makeLocalProjection(lon0, lat0);
  const toXY = (p: Position): XY => proj.toXY(p[0], p[1]);

  const [w, s, e, n] = input.dataBBox;
  const sw = proj.toXY(w, s);
  const ne = proj.toXY(e, n);
  const inData = (p: XY) => p[0] >= sw[0] && p[0] <= ne[0] && p[1] >= sw[1] && p[1] <= ne[1];
  const segTouchesData = (a: XY, b: XY) =>
    !(
      Math.max(a[0], b[0]) < sw[0] ||
      Math.min(a[0], b[0]) > ne[0] ||
      Math.max(a[1], b[1]) < sw[1] ||
      Math.min(a[1], b[1]) > ne[1]
    );

  const osm = input.lines.map((l) => l.map(toXY));
  const cuts = extendDangles(
    input.cutLines.map((l) => l.map(toXY)),
    osm,
    input.cutLineSnapMeters ?? 12,
  );

  const edges = nodeLines([...osm, ...cuts], segTouchesData);
  const faces = polygonize(edges);

  const click: XY = [0, 0];
  let best: XY[] | null = null;
  let bestArea = Infinity;
  for (const ring of faces) {
    if (!pointInRing(click, ring)) continue;
    const a = signedArea(ring);
    if (a < bestArea) {
      bestArea = a;
      best = ring;
    }
  }
  if (!best) return { ok: false, reason: 'no-face' };
  // Si la cara se sale del área descargada, puede haber calles que no vimos.
  if (!best.every(inData)) return { ok: false, reason: 'incomplete' };

  return finishBlock(best, bestArea, cuts, proj, input);
}

export interface FinishOptions {
  click: [number, number];
  shrinkMeters: number;
  cutShrinkMeters?: number;
  simplifyMeters: number;
}

/**
 * De la cara (ya elegida) a la manzana: encoger (distinto desde calles y desde
 * líneas de corte), recortar entradas, quedarse con la pieza del clic y
 * simplificar. `best` (la cara) y `cuts` están en la proyección `proj`.
 */
export function finishBlock(
  best: XY[],
  bestArea: number,
  cuts: XY[][],
  proj: ReturnType<typeof makeLocalProjection>,
  input: FinishOptions,
): BlockResult {
  const ringLL = best.map(([x, y]) => proj.toLonLat(x, y));
  const face: Feature<Polygon> = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [ringLL] },
  };

  const cutShrink = input.cutShrinkMeters ?? input.shrinkMeters;
  let shrunk: Feature<Polygon | MultiPolygon> | undefined | null = face;
  if (cutShrink !== input.shrinkMeters && cuts.length > 0) {
    shrunk = shrinkPerSide(best, cuts, proj, input.shrinkMeters, cutShrink);
  } else if (input.shrinkMeters > 0) {
    shrunk = buffer(face, -input.shrinkMeters, { units: 'meters' }) as
      | Feature<Polygon | MultiPolygon>
      | undefined;
  }
  if (!shrunk || !shrunk.geometry || shrunk.geometry.coordinates.length === 0) {
    return { ok: false, reason: 'too-small' };
  }

  // Líneas de corte que entran a la manzana sin cruzarla (una entrada, un
  // pasillo): no cierran caras, así que se recortan como una calle angosta.
  if (cuts.length > 0) {
    shrunk = carveCutLines(shrunk, best, cuts, proj, Math.max(cutShrink, 0.5));
    if (!shrunk) return { ok: false, reason: 'too-small' };
  }

  // Si al encoger se partió en varias piezas, quedarse con la que tiene el clic
  // (o la más grande).
  let geom: Polygon | MultiPolygon = shrunk.geometry;
  if (geom.type === 'MultiPolygon') {
    const parts = geom.coordinates.map((c) => ({ type: 'Polygon', coordinates: c }) as Polygon);
    const containing = parts.find((p) => booleanPointInPolygon(input.click, p));
    geom = containing ?? parts.reduce((a, b) => (area(a) >= area(b) ? a : b));
  }

  let result: Feature<Polygon | MultiPolygon> = { type: 'Feature', properties: {}, geometry: geom };
  if (input.simplifyMeters > 0) {
    result = simplify(result, {
      tolerance: input.simplifyMeters / METERS_PER_DEG_LAT,
      highQuality: true,
      mutate: false,
    });
  }
  result.geometry = roundGeometry(result.geometry);
  return { ok: true, polygon: result, faceAreaM2: bestArea, areaM2: area(result) };
}

/**
 * Encoge la cara con distinta distancia según el lado: `shrink` desde las
 * calles y `cutShrink` desde las líneas de corte. Resta a la cara una franja
 * alrededor de cada grupo de lados.
 */
function shrinkPerSide(
  ring: XY[],
  cuts: XY[][],
  proj: ReturnType<typeof makeLocalProjection>,
  shrink: number,
  cutShrink: number,
): Feature<Polygon | MultiPolygon> | null {
  const onCut = (a: XY, b: XY) => {
    const m: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    for (const c of cuts)
      for (let i = 0; i + 1 < c.length; i++) if (closestOnSegment(m, c[i], c[i + 1]).dist < 0.01) return true;
    return false;
  };
  const ll = (p: XY) => proj.toLonLat(p[0], p[1]);
  const streetSides: Position[][] = [];
  const cutSides: Position[][] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    (onCut(a, b) ? cutSides : streetSides).push([ll(a), ll(b)]);
  }

  const face: Feature<Polygon> = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [ring.map(ll)] },
  };
  const strips: Feature<Polygon | MultiPolygon>[] = [];
  const strip = (sides: Position[][], d: number) => {
    if (sides.length === 0 || d <= 0) return;
    const b = buffer({ type: 'MultiLineString', coordinates: sides }, d, { units: 'meters', steps: 8 });
    if (b) strips.push(b as Feature<Polygon | MultiPolygon>);
  };
  strip(streetSides, shrink);
  strip(cutSides, cutShrink);
  if (strips.length === 0) return face;
  return difference(featureCollection([face, ...strips])) as Feature<Polygon | MultiPolygon> | null;
}

/** Resta a la manzana una franja de `half` metros a cada lado de las líneas de corte que la tocan. */
function carveCutLines(
  block: Feature<Polygon | MultiPolygon>,
  face: XY[],
  cuts: XY[][],
  proj: ReturnType<typeof makeLocalProjection>,
  half: number,
): Feature<Polygon | MultiPolygon> | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of face) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const touching = cuts.filter((c) =>
    c.some(([x, y]) => x >= minX - half && x <= maxX + half && y >= minY - half && y <= maxY + half) ||
    c.some((_, i) => i + 1 < c.length && segBoxHit(c[i], c[i + 1], minX, minY, maxX, maxY)),
  );
  if (touching.length === 0) return block;
  const ml = touching.map((c) => c.map(([x, y]) => proj.toLonLat(x, y)));
  const strip = buffer({ type: 'MultiLineString', coordinates: ml }, half, { units: 'meters', steps: 8 });
  if (!strip) return block;
  return difference(featureCollection([block, strip as Feature<Polygon | MultiPolygon>])) as
    | Feature<Polygon | MultiPolygon>
    | null;
}

function segBoxHit(a: XY, b: XY, minX: number, minY: number, maxX: number, maxY: number) {
  return !(
    Math.max(a[0], b[0]) < minX ||
    Math.min(a[0], b[0]) > maxX ||
    Math.max(a[1], b[1]) < minY ||
    Math.min(a[1], b[1]) > maxY
  );
}
