import type { Feature, FeatureCollection, LineString, MultiPolygon, Polygon } from 'geojson';
import { LEGACY_SNAP_METERS } from '../geo/noding';
import { DEFAULT_HIGHWAYS } from '../services/overpassParse';

export type Props = Record<string, string>;
export type PolyFeature = Feature<Polygon | MultiPolygon, Props> & {
  id: string;
  /**
   * De dónde salió el polígono (uso interno, no se exporta):
   * 'block' = herramienta Manzana (se puede recalcular desde `click`),
   * 'manual' = dibujado, editado a mano, unido o importado.
   * Sin valor = polígonos de versiones anteriores.
   */
  origin?: 'block' | 'manual';
  click?: [number, number];
};
export type CutLine = Feature<LineString, Props> & { id: string };

export type CardSize = 'A5-landscape' | 'A4-landscape' | 'A4-portrait' | 'A6-landscape';

export interface ProjectSettings {
  /** Claves que se crean vacías en cada polígono nuevo. */
  defaultKeys: string[];
  /** Cuánto se encoge la manzana desde el eje de la calle (m). */
  shrinkMeters: number;
  /** Cuánto encoger desde las líneas de corte (más fino que una calle). */
  cutShrinkMeters: number;
  /** Versión de los ajustes, para migrar valores por defecto viejos. */
  v?: number;
  simplifyMeters: number;
  highways: string[];
  /** Recortar los polígonos nuevos contra los existentes. */
  noOverlap: boolean;
  /** Localidad que aparece en las tarjetas. */
  locality: string;
  /** Territorio que se asigna a cada polígono nuevo (vacío = ninguno). */
  activeTerritory: string;
  /** Numerar automáticamente `manzana` dentro del territorio activo. */
  autoNumber: boolean;
  showBlockLabels: boolean;
  /** Mostrar la capa de referencia (solo visual). Sin definir = visible. */
  showReference?: boolean;
  /**
   * Distancia (m) hasta la que se pega la punta de una línea de corte a la
   * calle u otra línea. Sin definir = 12 m (proyectos anteriores a este ajuste).
   */
  cutSnapMeters?: number;
  /** Modo diagnóstico: dibujar caras calculadas, cruces y puntas sueltas. */
  diagnostics?: boolean;
  cardSize: CardSize;
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  features: PolyFeature[];
  cutLines: CutLine[];
  /** Capa de manzanas de referencia (solo lectura). */
  reference: FeatureCollection<Polygon | MultiPolygon> | null;
  settings: ProjectSettings;
}

export const TERRITORY_KEY = 'territorio';
export const BLOCK_KEY = 'manzana';

export function defaultSettings(): ProjectSettings {
  return {
    defaultKeys: [TERRITORY_KEY, BLOCK_KEY, 'notas'],
    shrinkMeters: 2,
    cutShrinkMeters: 1,
    v: 2,
    simplifyMeters: 0.5,
    highways: [...DEFAULT_HIGHWAYS],
    noOverlap: true,
    locality: '',
    activeTerritory: '',
    autoNumber: true,
    showBlockLabels: false,
    cutSnapMeters: 8,
    cardSize: 'A5-landscape',
  };
}

/** Tolerancia de enganche de las líneas de corte del proyecto. */
export function snapMetersOf(s: ProjectSettings): number {
  return s.cutSnapMeters ?? LEGACY_SNAP_METERS;
}

export function newId(): string {
  return crypto.randomUUID();
}

export function newProject(name: string): Project {
  const now = Date.now();
  return {
    id: newId(),
    name,
    createdAt: now,
    updatedAt: now,
    features: [],
    cutLines: [],
    reference: null,
    settings: defaultSettings(),
  };
}
