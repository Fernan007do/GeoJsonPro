/**
 * Zonas con calles locales: las publicadas con la app (public/data/calles,
 * generadas con `npm run calles`) y las bajadas desde el navegador con
 * «Descargar calles». Las dos se usan igual: líneas con tipo y fuente.
 */
import { signal } from '@preact/signals';
import type { Position } from 'geojson';
import type { BBox } from '../geo/blockFromLines';
import { clipLineToBBox, roundLine } from '../geo/dedupeLines';
import { kv } from '../persistence/kv';
import type { TypedLine } from '../services/overpassParse';

export type Fuente = 'osm' | 'overture';

export interface ZoneLine {
  tipo: string;
  fuente: Fuente;
  coords: Position[];
}

export interface Zone {
  /** "pub:<id>" (publicada) o "local:<id>" (descargada en este navegador). */
  key: string;
  nombre: string;
  bbox: BBox;
  /** Fecha de generación: si cambia, se recalculan sus manzanas. */
  version: string;
  tipo: 'publicada' | 'descargada';
  archivo?: string;
}

/** Publicadas primero; después las descargadas, de la más nueva a la más vieja. */
export const zones = signal<Zone[]>([]);

const LOCAL_LIST = 'zonas-locales';
export const linesKey = (z: Zone) => `zona-lineas:${z.key}`;
export const facesKey = (z: Zone) => `caras:${z.key}`;

const linesMem = new Map<string, { version: string; lines: ZoneLine[] }>();

interface IndexJson {
  zonas: { id: string; archivo: string; bbox: BBox; generado: string; localidades?: { nombre: string }[] }[];
}

async function fetchPublished(): Promise<Zone[]> {
  try {
    // Sin caché HTTP: es chico y es lo que dice si cambiaron las calles.
    const res = await fetch(`${import.meta.env.BASE_URL}data/calles/index.json`, { cache: 'no-cache' });
    if (!res.ok) return [];
    const j = (await res.json()) as IndexJson;
    return j.zonas.map((z) => ({
      key: `pub:${z.id}`,
      nombre: z.localidades?.length ? z.localidades.map((l) => l.nombre).join(' + ') : z.id,
      bbox: z.bbox,
      version: z.generado,
      tipo: 'publicada' as const,
      archivo: z.archivo,
    }));
  } catch {
    return [];
  }
}

async function readLocalList(): Promise<Zone[]> {
  try {
    return (await kv.get<Zone[]>(LOCAL_LIST)) ?? [];
  } catch {
    return [];
  }
}

const byNewest = (a: Zone, b: Zone) => b.version.localeCompare(a.version);

/**
 * Carga el índice de zonas publicadas y las descargadas. Borra del navegador
 * lo que quedó viejo: caras de zonas que ya no existen y mosaicos del sistema
 * de descarga anterior. Devuelve las zonas publicadas cuyas calles cambiaron
 * desde la última vez (según la fecha del index.json).
 */
export async function loadZones(): Promise<Zone[]> {
  const [pub, local] = await Promise.all([fetchPublished(), readLocalList()]);
  zones.value = [...pub, ...local.sort(byNewest)];
  const changed: Zone[] = [];
  try {
    const byKey = new Map(zones.value.map((z) => [z.key, z]));
    for (const k of await kv.keys()) {
      if (typeof k !== 'string') continue;
      if (k.startsWith('overpass-tile:')) await kv.del(k);
      else if (k.startsWith('caras:')) {
        const z = byKey.get(k.slice('caras:'.length));
        if (!z) await kv.del(k);
        else {
          const stored = await kv.get<{ version: string }>(k);
          if (stored && stored.version !== z.version) {
            await kv.del(k);
            if (z.tipo === 'publicada') changed.push(z);
          }
        }
      }
    }
  } catch {
    /* sin IndexedDB: se recalcula en memoria */
  }
  return changed;
}

export function zonesAt(p: Position): Zone[] {
  return zones.value.filter((z) => p[0] >= z.bbox[0] && p[0] <= z.bbox[2] && p[1] >= z.bbox[1] && p[1] <= z.bbox[3]);
}

export function zonesTouching(b: BBox): Zone[] {
  return zones.value.filter((z) => !(z.bbox[2] < b[0] || z.bbox[0] > b[2] || z.bbox[3] < b[1] || z.bbox[1] > b[3]));
}

export class ZoneError extends Error {}

/** Líneas de una zona (con caché en memoria). */
export async function zoneLines(z: Zone): Promise<ZoneLine[]> {
  const mem = linesMem.get(z.key);
  if (mem && mem.version === z.version) return mem.lines;
  let lines: ZoneLine[];
  if (z.tipo === 'publicada') {
    // La versión en la URL evita usar un archivo viejo de la caché del navegador.
    const res = await fetch(`${import.meta.env.BASE_URL}data/calles/${z.archivo}?v=${encodeURIComponent(z.version)}`);
    if (!res.ok) throw new ZoneError(`No se pudo leer el archivo de calles de ${z.nombre} (error ${res.status}).`);
    const fc = (await res.json()) as {
      features: { properties: { tipo: string; fuente: Fuente }; geometry: { coordinates: Position[] } }[];
    };
    lines = fc.features.map((f) => ({ tipo: f.properties.tipo, fuente: f.properties.fuente, coords: f.geometry.coordinates }));
  } else {
    const stored = await kv.get<ZoneLine[]>(linesKey(z));
    if (!stored) throw new ZoneError(`Las calles descargadas de «${z.nombre}» ya no están en este navegador. Volvé a descargarlas (D).`);
    lines = stored;
  }
  linesMem.set(z.key, { version: z.version, lines });
  return lines;
}

const contains = (outer: BBox, inner: BBox) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

/** Zona publicada que ya cubre todo el recuadro, si hay. */
export function publishedCovering(b: BBox): Zone | undefined {
  return zones.value.find((z) => z.tipo === 'publicada' && contains(z.bbox, b));
}

/**
 * Guarda una zona bajada con «Descargar calles». Las descargas anteriores que
 * quedan enteras adentro de la nueva se borran (la nueva las reemplaza).
 */
export async function saveDownloadedZone(bbox: BBox, lines: TypedLine[]): Promise<Zone> {
  const now = new Date();
  const z: Zone = {
    key: `local:${now.getTime().toString(36)}`,
    nombre: `Descarga del ${now.toLocaleDateString('es-AR')} ${now.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`,
    bbox,
    version: now.toISOString(),
    tipo: 'descargada',
  };
  // Overpass devuelve cada vía entera (un río puede seguir decenas de km):
  // recortar al recuadro con un margen de ~200 m, como el script de calles.
  const m = 0.002;
  const clip: BBox = [bbox[0] - m, bbox[1] - m, bbox[2] + m, bbox[3] + m];
  const zl: ZoneLine[] = lines.flatMap((l) =>
    clipLineToBBox(l.coords, clip)
      .map(roundLine)
      .filter((c) => c.length >= 2)
      .map((coords) => ({ tipo: l.tipo, fuente: 'osm' as const, coords })),
  );
  await kv.set(linesKey(z), zl);
  linesMem.set(z.key, { version: z.version, lines: zl });

  const local = await readLocalList();
  const replaced = local.filter((o) => contains(bbox, o.bbox));
  for (const o of replaced) {
    await kv.del(linesKey(o)).catch(() => {});
    await kv.del(facesKey(o)).catch(() => {});
    linesMem.delete(o.key);
  }
  const keep = [z, ...local.filter((o) => !replaced.includes(o))].sort(byNewest);
  await kv.set(LOCAL_LIST, keep);
  zones.value = [...zones.value.filter((o) => o.tipo === 'publicada'), ...keep];
  return z;
}
