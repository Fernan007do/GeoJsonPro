/** Punto en un plano local, en metros. */
export type XY = [number, number];

const R = 6371008.8;
const D2R = Math.PI / 180;

export interface LocalProjection {
  toXY(lon: number, lat: number): XY;
  toLonLat(x: number, y: number): [number, number];
}

/**
 * Proyección equirectangular centrada en (lon0, lat0). Para áreas de pocos km
 * el error es despreciable y permite trabajar en metros con aritmética simple.
 */
export function makeLocalProjection(lon0: number, lat0: number): LocalProjection {
  const k = Math.cos(lat0 * D2R);
  return {
    toXY: (lon, lat) => [(lon - lon0) * D2R * R * k, (lat - lat0) * D2R * R],
    toLonLat: (x, y) => [lon0 + x / (D2R * R * k), lat0 + y / (D2R * R)],
  };
}

/** Metros aproximados por grado de latitud. */
export const METERS_PER_DEG_LAT = D2R * R;
