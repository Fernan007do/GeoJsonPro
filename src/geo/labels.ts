import polylabel from 'polylabel';
import { area } from '@turf/turf';
import type { Feature, MultiPolygon, Point, Polygon, Position } from 'geojson';
import { compareTerritory } from './ops';

type Poly = Feature<Polygon | MultiPolygon>;

function largestPolygon(g: Polygon | MultiPolygon): Position[][] {
  if (g.type === 'Polygon') return g.coordinates;
  let best = g.coordinates[0];
  let bestA = -1;
  for (const p of g.coordinates) {
    const a = area({ type: 'Polygon', coordinates: p });
    if (a > bestA) {
      bestA = a;
      best = p;
    }
  }
  return best;
}

const cache = new WeakMap<object, [number, number]>();

/** Punto interior más alejado del borde: la etiqueta nunca cae afuera. */
export function labelPoint(g: Polygon | MultiPolygon): [number, number] {
  const hit = cache.get(g);
  if (hit) return hit;
  const r = computeLabelPoint(g);
  cache.set(g, r);
  return r;
}

function computeLabelPoint(g: Polygon | MultiPolygon): [number, number] {
  const poly = largestPolygon(g);
  // Escalamos la longitud por cos(lat) para que polylabel trabaje "en metros".
  const lat = poly[0][0][1];
  const k = Math.cos((lat * Math.PI) / 180);
  const scaled = poly.map((r) => r.map(([x, y]) => [x * k, y]));
  const p = polylabel(scaled, 0.000002);
  return [p[0] / k, p[1]];
}

/**
 * Una etiqueta por territorio: dentro de la manzana más cercana al centro del grupo.
 */
export function territoryLabels(features: Poly[], key = 'territorio'): Feature<Point, { territorio: string }>[] {
  const groups = new Map<string, [number, number][]>();
  for (const f of features) {
    const v = String(f.properties?.[key] ?? '').trim();
    if (!v) continue;
    if (!groups.has(v)) groups.set(v, []);
    groups.get(v)!.push(labelPoint(f.geometry));
  }
  const out: Feature<Point, { territorio: string }>[] = [];
  for (const [v, pts] of [...groups].sort((a, b) => compareTerritory(a[0], b[0]))) {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let best = pts[0];
    let bd = Infinity;
    for (const p of pts) {
      const d = (p[0] - cx) ** 2 + (p[1] - cy) ** 2;
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    out.push({ type: 'Feature', properties: { territorio: v }, geometry: { type: 'Point', coordinates: best } });
  }
  return out;
}
