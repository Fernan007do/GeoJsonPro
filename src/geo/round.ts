import type { Geometry, Position } from 'geojson';

/** 7 decimales ≈ 1 cm: más que suficiente y achica los archivos. */
const F = 1e7;

function roundPos(p: Position): Position {
  return [Math.round(p[0] * F) / F, Math.round(p[1] * F) / F];
}

export function roundGeometry<G extends Geometry>(g: G): G {
  switch (g.type) {
    case 'Point':
      return { ...g, coordinates: roundPos(g.coordinates) };
    case 'LineString':
    case 'MultiPoint':
      return { ...g, coordinates: g.coordinates.map(roundPos) };
    case 'Polygon':
    case 'MultiLineString':
      return { ...g, coordinates: g.coordinates.map((r) => r.map(roundPos)) };
    case 'MultiPolygon':
      return { ...g, coordinates: g.coordinates.map((p) => p.map((r) => r.map(roundPos))) };
    default:
      return g;
  }
}
