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

export function buildOverpassQuery(b: BBox, highways: string[], timeoutSec = 25): string {
  const bb = `(${b[1]},${b[0]},${b[3]},${b[2]})`;
  const hw = highways.length
    ? `way["highway"~"^(${highways.map((h) => h.replace(/[^a-z_]/g, '')).join('|')})$"]${bb};`
    : '';
  return (
    `[out:json][timeout:${timeoutSec}];(` +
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

/** Vía con su tipo, p. ej. "highway=residential", "railway=rail", "waterway=river", "natural=water". */
export interface TypedLine {
  tipo: string;
  coords: Position[];
}

function tipoDe(tags: Record<string, string> = {}): string {
  for (const k of ['highway', 'railway', 'waterway', 'natural']) if (tags[k]) return `${k}=${tags[k]}`;
  return 'otro';
}

/** Convierte la respuesta de Overpass (`out geom`) en polilíneas [lon, lat] con su tipo. */
export function parseOverpassTyped(json: { elements?: OsmElement[] }): TypedLine[] {
  const out: TypedLine[] = [];
  for (const el of json.elements ?? []) {
    const tipo = tipoDe(el.tags);
    if (el.type === 'way') for (const c of toLine(el.geometry)) out.push({ tipo, coords: c });
    else if (el.type === 'relation')
      for (const m of el.members ?? []) if (m.type === 'way') for (const c of toLine(m.geometry)) out.push({ tipo, coords: c });
  }
  return out;
}

/**
 * ¿Esta vía se usa como borde de manzana con los tipos de calle elegidos?
 * Las vías del tren, ríos y espejos de agua se usan siempre; las calles, solo
 * si su tipo está en la lista (los tramos de Overture sin tipo, "unknown", no).
 */
export function usesLine(tipo: string, highways: ReadonlySet<string>): boolean {
  if (!tipo.startsWith('highway=')) return tipo !== 'otro';
  return highways.has(tipo.slice('highway='.length));
}

/**
 * Convierte la respuesta de Overpass (`out geom`) en polilíneas [lon, lat].
 * Si se pasa `highways`, descarta las calles de otros tipos.
 */
export function parseOverpass(json: { elements?: OsmElement[] }, highways?: string[]): Position[][] {
  const allowed = highways ? new Set(highways) : null;
  return parseOverpassTyped(json)
    .filter((l) => !allowed || !l.tipo.startsWith('highway=') || allowed.has(l.tipo.slice('highway='.length)))
    .map((l) => l.coords);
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
