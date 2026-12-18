import { area, bbox, buffer, difference, featureCollection, intersect, union } from '@turf/turf';
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import { roundGeometry } from './round';

type Poly = Feature<Polygon | MultiPolygon>;
type BBox4 = [number, number, number, number];

function bboxesIntersect(a: BBox4, b: BBox4): boolean {
  return !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
}

/** Limpia: descarta anillos degenerados y piezas diminutas (< minArea m²). */
function clean(g: Polygon | MultiPolygon | undefined | null, minArea = 1): Polygon | MultiPolygon | null {
  if (!g) return null;
  const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).filter(
    (p) => p.length > 0 && p[0].length >= 4 && area({ type: 'Polygon', coordinates: p }) >= minArea,
  );
  if (polys.length === 0) return null;
  return roundGeometry(
    polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys },
  );
}

/**
 * "Cierre" morfológico: agranda y vuelve a encoger. Une piezas separadas por
 * menos de 2·d metros (por ejemplo, manzanas separadas por una calle).
 */
export function closeGaps(f: Poly, d: number): Poly {
  if (d <= 0) return f;
  const grown = buffer(f, d, { units: 'meters' }) as Poly | undefined;
  if (!grown) return f;
  const back = buffer(grown, -d, { units: 'meters' }) as Poly | undefined;
  const g = clean(back?.geometry);
  return g ? { ...f, geometry: g } : f;
}

/**
 * Une varios polígonos en uno. Si quedan piezas separadas (típico de manzanas
 * ya encogidas), intenta cerrar los huecos de hasta 2·closeGapMeters.
 */
export function mergePolygons(features: Poly[], closeGapMeters = 0): Polygon | MultiPolygon | null {
  if (features.length === 0) return null;
  const u = features.length === 1 ? features[0] : union(featureCollection(features));
  if (!u) return null;
  let geom = clean(u.geometry);
  if (geom && geom.type === 'MultiPolygon' && closeGapMeters > 0) {
    geom = closeGaps({ type: 'Feature', properties: {}, geometry: geom }, closeGapMeters).geometry;
  }
  return geom;
}

/** Recorta `target` contra los polígonos existentes ("no superponer"). */
export function subtractExisting(target: Poly, existing: Poly[]): Polygon | MultiPolygon | null {
  const tb = bbox(target) as BBox4;
  const near = existing.filter((f) => bboxesIntersect(tb, bbox(f) as BBox4));
  if (near.length === 0) return target.geometry;
  const d = difference(featureCollection([target, ...near]));
  return clean(d?.geometry, 2);
}

export interface Dissolved {
  territorio: string;
  count: number;
  geometry: Polygon | MultiPolygon;
}

/**
 * Agrupa por el valor de `key` y une cada grupo. Con `closeGapMeters` > 0
 * el territorio queda como un contorno continuo que incluye las calles internas.
 */
export function dissolveBy(features: Poly[], key: string, closeGapMeters: number): Dissolved[] {
  const groups = new Map<string, Poly[]>();
  for (const f of features) {
    const v = String(f.properties?.[key] ?? '').trim();
    if (!v) continue;
    if (!groups.has(v)) groups.set(v, []);
    groups.get(v)!.push(f);
  }
  const out: Dissolved[] = [];
  for (const [v, fs] of groups) {
    const g = mergePolygons(fs, closeGapMeters);
    if (g) out.push({ territorio: v, count: fs.length, geometry: g });
  }
  return out.sort((a, b) => compareTerritory(a.territorio, b.territorio));
}

/** Orden natural: "2" < "10" < "A". */
export function compareTerritory(a: string, b: string): number {
  return a.localeCompare(b, 'es', { numeric: true, sensitivity: 'base' });
}

/**
 * ¿El polígono recalculado es "la misma manzana" que el viejo? Para polígonos
 * de versiones anteriores, que no guardan cómo se hicieron: si se parecen
 * mucho, era una manzana de la herramienta Manzana; si no, se deja como está
 * (puede ser un polígono libre o editado a mano).
 */
export function sameBlock(a: Polygon | MultiPolygon, b: Polygon | MultiPolygon): boolean {
  const aa = area(a);
  const ab = area(b);
  const min = Math.min(aa, ab);
  if (min <= 0 || Math.max(aa, ab) / min > 3) return false;
  const inter = intersect(featureCollection([
    { type: 'Feature', properties: {}, geometry: a },
    { type: 'Feature', properties: {}, geometry: b },
  ]));
  return !!inter && area(inter) / min >= 0.8;
}
