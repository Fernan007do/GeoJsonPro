import type { Feature, FeatureCollection, Geometry, LineString, MultiPolygon, Polygon } from 'geojson';
import { territoryColor } from '../geo/colors';
import { dissolveBy } from '../geo/ops';
import { roundGeometry } from '../geo/round';
import { TERRITORY_KEY, newId, type CutLine, type PolyFeature, type Props } from '../state/types';

/** Propiedades de estilo (simplestyle) que agregamos al exportar y quitamos al importar. */
const STYLE_KEYS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity'];
const KIND_KEY = 'tipo';

export type ExportMode = 'blocks' | 'territories' | 'both';

export interface ExportOptions {
  mode: ExportMode;
  includeCutLines: boolean;
  /** Agregar colores simplestyle (los muestra geojson.io). */
  includeStyle: boolean;
  /** Cerrar huecos al unir territorios (m): el contorno incluye las calles internas. */
  territoryCloseGap: number;
}

export const DEFAULT_EXPORT: ExportOptions = {
  mode: 'blocks',
  includeCutLines: false,
  includeStyle: false,
  territoryCloseGap: 12,
};

function style(color: string, fillOpacity: number): Props {
  return { fill: color, 'fill-opacity': String(fillOpacity), stroke: color, 'stroke-width': '2' };
}

/** Arma la FeatureCollection a exportar (RFC 7946, compatible con geojson.io). */
export function buildExport(
  features: PolyFeature[],
  cutLines: CutLine[],
  opts: ExportOptions,
): FeatureCollection<Polygon | MultiPolygon | LineString> {
  const out: Feature<Polygon | MultiPolygon | LineString>[] = [];
  const both = opts.mode === 'both';

  if (opts.mode === 'territories' || both) {
    for (const d of dissolveBy(features, TERRITORY_KEY, opts.territoryCloseGap)) {
      const props: Props = { [TERRITORY_KEY]: d.territorio, manzanas: String(d.count) };
      if (both) props[KIND_KEY] = 'territorio';
      if (opts.includeStyle) Object.assign(props, style(territoryColor(d.territorio), 0.15));
      out.push({ type: 'Feature', id: `territorio-${d.territorio}`, properties: props, geometry: roundGeometry(d.geometry) });
    }
  }
  if (opts.mode === 'blocks' || both) {
    for (const f of features) {
      const props: Props = { ...f.properties };
      if (both) props[KIND_KEY] = 'manzana';
      if (opts.includeStyle) Object.assign(props, style(territoryColor(f.properties[TERRITORY_KEY]), 0.35));
      out.push({ type: 'Feature', id: f.id, properties: props, geometry: roundGeometry(f.geometry) });
    }
  }
  if (opts.includeCutLines) {
    for (const c of cutLines) {
      const props: Props = { ...c.properties, [KIND_KEY]: 'linea_de_corte' };
      if (opts.includeStyle) Object.assign(props, { stroke: '#e8590c', 'stroke-width': '2' });
      out.push({ type: 'Feature', id: c.id, properties: props, geometry: roundGeometry(c.geometry) });
    }
  }
  return { type: 'FeatureCollection', features: out };
}

export interface ImportResult {
  polygons: PolyFeature[];
  cutLines: CutLine[];
  skipped: number;
  skippedTerritories: number;
}

export class ImportError extends Error {}

function toStringProps(p: Record<string, unknown> | null | undefined): Props {
  const out: Props = {};
  for (const [k, v] of Object.entries(p ?? {})) {
    if (STYLE_KEYS.includes(k)) continue;
    if (v === null || v === undefined) out[k] = '';
    else if (typeof v === 'object') out[k] = JSON.stringify(v);
    else out[k] = String(v);
  }
  return out;
}

function looksLikeLonLat(g: Geometry): boolean {
  const s = JSON.stringify(g);
  const nums = s.match(/-?\d+(\.\d+)?(e-?\d+)?/gi);
  if (!nums) return true;
  return nums.every((n) => Math.abs(parseFloat(n)) <= 180);
}

/**
 * Lee un GeoJSON (FeatureCollection, Feature, geometría o GeometryCollection).
 * Polígonos → manzanas; líneas → líneas de corte; el resto se descarta.
 */
export function parseImport(text: string, existingIds: Set<string> = new Set()): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportError('El archivo no es un JSON válido.');
  }
  const feats: Feature[] = [];
  const pushGeom = (g: Geometry | null, props: Record<string, unknown> | null, id?: string | number) => {
    if (!g) return;
    if (g.type === 'GeometryCollection') g.geometries.forEach((x) => pushGeom(x, props));
    else feats.push({ type: 'Feature', id, properties: props, geometry: g });
  };
  const d = data as { type?: string; features?: Feature[] };
  if (d?.type === 'FeatureCollection' && Array.isArray(d.features)) {
    for (const f of d.features) pushGeom(f.geometry, f.properties, f.id);
  } else if (d?.type === 'Feature') {
    const f = data as Feature;
    pushGeom(f.geometry, f.properties, f.id);
  } else if (d?.type) {
    pushGeom(data as Geometry, {});
  } else {
    throw new ImportError('No parece un archivo GeoJSON.');
  }

  const result: ImportResult = { polygons: [], cutLines: [], skipped: 0, skippedTerritories: 0 };
  const used = new Set(existingIds);
  const takeId = (id: unknown) => {
    const s = id === undefined || id === null ? '' : String(id);
    const v = s && !used.has(s) ? s : newId();
    used.add(v);
    return v;
  };

  for (const f of feats) {
    const g = f.geometry;
    if (!looksLikeLonLat(g)) {
      throw new ImportError(
        'Las coordenadas no están en longitud/latitud (WGS84). Convertí el archivo a EPSG:4326 antes de importarlo.',
      );
    }
    const props = toStringProps(f.properties as Record<string, unknown>);
    if (props[KIND_KEY] === 'territorio') {
      result.skippedTerritories++;
      continue;
    }
    if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      if (props[KIND_KEY] === 'manzana') delete props[KIND_KEY];
      result.polygons.push({ type: 'Feature', id: takeId(f.id), properties: props, geometry: roundGeometry(g), origin: 'manual' });
    } else if (g.type === 'LineString' || g.type === 'MultiLineString') {
      if (props[KIND_KEY] === 'linea_de_corte') delete props[KIND_KEY];
      const parts = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
      parts.forEach((coords, i) =>
        result.cutLines.push({
          type: 'Feature',
          id: takeId(i === 0 ? f.id : undefined),
          properties: props,
          geometry: roundGeometry({ type: 'LineString', coordinates: coords }),
        }),
      );
    } else {
      result.skipped++;
    }
  }
  return result;
}

/** Para la capa de referencia: solo polígonos, propiedades tal cual. */
export function parseReference(text: string): FeatureCollection<Polygon | MultiPolygon> {
  const r = parseImport(text);
  if (r.polygons.length === 0) throw new ImportError('El archivo no tiene polígonos.');
  return { type: 'FeatureCollection', features: r.polygons };
}

export function downloadText(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFilename(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'territorios'
  );
}
