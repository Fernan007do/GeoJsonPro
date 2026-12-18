import type { Position } from 'geojson';
import type { BBox } from '../geo/blockFromLines';

/** Tipos de calle que se usan por defecto como borde de manzana. */
export const DEFAULT_HIGHWAYS = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'pedestrian',
  'track',
];

/** Todos los tipos que se ofrecen en Ajustes (incluye los apagados por defecto). */
export const ALL_HIGHWAYS = [...DEFAULT_HIGHWAYS, 'service', 'road', 'footway', 'path', 'steps', 'cycleway'];

export function buildOverpassQuery(b: BBox, highways: string[]): string {
  const bb = `(${b[1]},${b[0]},${b[3]},${b[2]})`;
  const hw = highways.length
    ? `way["highway"~"^(${highways.map((h) => h.replace(/[^a-z_]/g, '')).join('|')})$"]${bb};`
    : '';
  return (
    `[out:json][timeout:25];(` +
    hw +
    `way["railway"~"^(rail|light_rail|narrow_gauge|tram|subway|disused|abandoned)$"]${bb};` +
    `way["waterway"~"^(river|stream|canal|drain|ditch|riverbank)$"]${bb};` +
    `way["natural"="water"]${bb};` +
    `relation["natural"="water"]${bb};` +
    `);out geom;`
  );
}

interface OsmGeomPoint {
  lat: number;
  lon: number;
}
interface OsmElement {
  type: string;
  tags?: Record<string, string>;
  geometry?: (OsmGeomPoint | null)[];
  members?: { type: string; geometry?: (OsmGeomPoint | null)[] }[];
}

function toLine(geom: (OsmGeomPoint | null)[] | undefined): Position[][] {
  if (!geom) return [];
  // Puede haber nulls (nodos fuera de la respuesta): partir la línea ahí.
  const out: Position[][] = [];
  let cur: Position[] = [];
  for (const p of geom) {
    if (p) cur.push([p.lon, p.lat]);
    else {
      if (cur.length >= 2) out.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 2) out.push(cur);
  return out;
}

/**
 * Convierte la respuesta de Overpass (`out geom`) en polilíneas [lon, lat].
 * Si se pasa `highways`, descarta las calles de otros tipos.
 */
export function parseOverpass(json: { elements?: OsmElement[] }, highways?: string[]): Position[][] {
  const lines: Position[][] = [];
  const allowed = highways ? new Set(highways) : null;
  for (const el of json.elements ?? []) {
    const hw = el.tags?.highway;
    if (allowed && hw && !allowed.has(hw)) continue;
    if (el.type === 'way') lines.push(...toLine(el.geometry));
    else if (el.type === 'relation') {
      for (const m of el.members ?? []) if (m.type === 'way') lines.push(...toLine(m.geometry));
    }
  }
  return lines;
}

/** Tamaño de celda de la grilla de caché, en grados (~500 m). */
export const CELL_DEG = 0.005;

/**
 * Recuadro a descargar para un clic: la celda de grilla que lo contiene más un
 * margen. Clics en manzanas vecinas caen en la misma celda y reusan la caché.
 */
export function cellQuery(lon: number, lat: number, marginDeg: number): { key: string; bbox: BBox } {
  const cx = Math.floor(lon / CELL_DEG);
  const cy = Math.floor(lat / CELL_DEG);
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    key: `${cx},${cy},${marginDeg}`,
    bbox: [
      r(cx * CELL_DEG - marginDeg),
      r(cy * CELL_DEG - marginDeg),
      r((cx + 1) * CELL_DEG + marginDeg),
      r((cy + 1) * CELL_DEG + marginDeg),
    ],
  };
}

/** Tamaño de los "mosaicos" que se descargan con «Descargar calles de lo que veo» (~3 km). */
export const TILE_DEG = 0.03;

/** Índices de los mosaicos alineados a la grilla que tocan un bbox. */
export function tilesForBBox(b: BBox): { key: string; bbox: BBox }[] {
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  const eps = 1e-9;
  const x0 = Math.floor(b[0] / TILE_DEG);
  const x1 = Math.floor((b[2] - eps) / TILE_DEG);
  const y0 = Math.floor(b[1] / TILE_DEG);
  const y1 = Math.floor((b[3] - eps) / TILE_DEG);
  const out: { key: string; bbox: BBox }[] = [];
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++)
      out.push({
        key: `${x},${y}`,
        bbox: [r(x * TILE_DEG), r(y * TILE_DEG), r((x + 1) * TILE_DEG), r((y + 1) * TILE_DEG)],
      });
  return out;
}

/**
 * Junta las líneas de varios mosaicos que tocan un bbox, sin repetir
 * (una calle que cruza el borde entre mosaicos viene en los dos).
 */
export function linesInBBox(groups: Position[][][], b: BBox): Position[][] {
  const seen = new Set<string>();
  const out: Position[][] = [];
  for (const lines of groups) {
    for (const line of lines) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of line) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (maxX < b[0] || minX > b[2] || maxY < b[1] || minY > b[3]) continue;
      const key = line.map((p) => `${p[0]},${p[1]}`).join(';');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
    }
  }
  return out;
}
