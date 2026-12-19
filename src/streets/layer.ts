/**
 * Capa «Calles por fuente»: muestra las calles locales coloreadas según de
 * dónde salieron, para ver dónde falta cargar calles en OpenStreetMap.
 */
import { effect, signal } from '@preact/signals';
import type { FeatureCollection, LineString } from 'geojson';
import { usesLine } from '../services/overpassParse';
import { zoneLines, zones } from './zones';

const STORAGE_KEY = 'geojsonpro:capa-calles';

export const showStreets = signal(typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) === '1');
effect(() => {
  try {
    localStorage.setItem(STORAGE_KEY, showStreets.value ? '1' : '0');
  } catch {
    /* sin localStorage */
  }
});

/** Colores de la capa (Open Color): OSM azul, Overture rosa, Overture sin tipo violeta. */
export const STREET_COLORS = {
  osm: '#1c7ed6',
  overture: '#e64980',
  sinTipo: '#7048e8',
} as const;

export type StreetKind = keyof typeof STREET_COLORS;

export interface StreetProps {
  clase: StreetKind;
  tipo: string;
  /** Si se usa como borde de manzana con los tipos de calle elegidos en Ajustes. */
  uso: boolean;
  zona: string;
}

/** Texto del cartel al pasar el mouse por una calle de la capa. */
export function streetTooltip(p: StreetProps): string {
  const tipo = p.tipo.replace('=', ' = ');
  const base =
    p.clase === 'sinTipo'
      ? 'Overture/TomTom sin tipo: revisar'
      : p.clase === 'overture'
        ? `Overture/TomTom (no está en OpenStreetMap): ${tipo}`
        : `OpenStreetMap: ${tipo}`;
  return p.uso ? base : `${base} · no se usa para las manzanas`;
}

/** Todas las calles de las zonas locales, con su clase para colorearlas. */
export async function streetsLayerData(highways: string[]): Promise<FeatureCollection<LineString, StreetProps>> {
  const allowed = new Set(highways);
  const features: FeatureCollection<LineString, StreetProps>['features'] = [];
  for (const z of zones.value) {
    let lines;
    try {
      lines = await zoneLines(z);
    } catch {
      continue;
    }
    for (const l of lines) {
      const clase: StreetKind = l.fuente === 'osm' ? 'osm' : l.tipo === 'highway=unknown' ? 'sinTipo' : 'overture';
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: l.coords },
        properties: { clase, tipo: l.tipo, uso: usesLine(l.tipo, allowed), zona: z.nombre },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}
