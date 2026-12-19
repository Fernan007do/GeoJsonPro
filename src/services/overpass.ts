import type { Position } from 'geojson';
import type { BBox } from '../geo/blockFromLines';
import { kv } from '../persistence/kv';
import { ALL_HIGHWAYS, buildOverpassQuery, cellQuery, parseOverpass, parseOverpassTyped, type TypedLine } from './overpassParse';

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const TTL_MS = 7 * 24 * 3600 * 1000;
const memory = new Map<string, { lines: Position[][]; bbox: BBox }>();
let nextEndpoint = 0;

export class OverpassError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchOnce(endpoint: string, query: string, timeoutMs = 60_000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal: ctrl.signal,
    });
    if (res.status === 429) throw new RetryableError('limite');
    if (res.status >= 500) throw new RetryableError('servidor');
    if (!res.ok) throw new OverpassError(`El servidor de OpenStreetMap respondió con error ${res.status}.`);
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      // Algunos servidores devuelven HTML con el error aunque el código sea 200.
      throw new RetryableError('respuesta inválida');
    }
  } catch (e) {
    if (e instanceof OverpassError) throw e;
    if (e instanceof RetryableError) throw e;
    throw new RetryableError((e as Error).name === 'AbortError' ? 'tiempo' : 'red');
  } finally {
    clearTimeout(timer);
  }
}

class RetryableError extends Error {}

async function readCache(key: string): Promise<{ lines: Position[][]; bbox: BBox } | null> {
  const mem = memory.get(key);
  if (mem) return mem;
  try {
    const stored = await kv.get<{ t: number; lines: Position[][]; bbox: BBox }>(key);
    if (stored && Date.now() - stored.t < TTL_MS) {
      const v = { lines: stored.lines, bbox: stored.bbox };
      memory.set(key, v);
      return v;
    }
  } catch {
    /* sin caché persistente: seguimos */
  }
  return null;
}

function writeCache(key: string, v: { lines: Position[][]; bbox: BBox }) {
  memory.set(key, v);
  kv.set(key, { t: Date.now(), ...v }).catch(() => {});
}

const hwKey = (highways: string[]) => [...highways].sort().join(',');

type OverpassJson = Parameters<typeof parseOverpass>[0];

/** Hace una consulta a Overpass, probando varios servidores con espera creciente. */
async function runQuery(query: string, onStatus?: (msg: string) => void, timeoutMs?: number): Promise<OverpassJson> {
  let lastReason = '';
  const attempts = ENDPOINTS.length + 1;
  for (let i = 0; i < attempts; i++) {
    const endpoint = ENDPOINTS[nextEndpoint % ENDPOINTS.length];
    try {
      return (await fetchOnce(endpoint, query, timeoutMs)) as OverpassJson;
    } catch (e) {
      if (e instanceof OverpassError) throw e;
      lastReason = (e as Error).message;
      nextEndpoint++;
      if (i < attempts - 1) {
        const wait = 800 * 2 ** i;
        onStatus?.(
          lastReason === 'limite'
            ? `Servidor de mapas ocupado, reintentando en ${Math.round(wait / 1000)} s…`
            : `Sin respuesta del servidor de mapas, probando otro (intento ${i + 2})…`,
        );
        await sleep(wait);
      }
    }
  }
  const msg =
    lastReason === 'limite'
      ? 'Los servidores de OpenStreetMap están limitando los pedidos. Esperá un minuto y volvé a intentar.'
      : lastReason === 'red'
        ? 'No se pudo conectar con OpenStreetMap. Revisá la conexión a internet.'
        : 'Los servidores de OpenStreetMap no responden ahora. Probá de nuevo en un rato o usá el polígono libre.';
  throw new OverpassError(msg);
}

/** Pide las vías de un bbox (solo los tipos de calle pedidos). */
async function queryBBox(bbox: BBox, highways: string[], onStatus?: (msg: string) => void): Promise<Position[][]> {
  return parseOverpass(await runQuery(buildOverpassQuery(bbox, highways), onStatus));
}

/** Lado máximo (en grados, ~13 km) de una zona descargada con «Descargar calles». */
export const MAX_ZONE_DEG = 0.12;

/**
 * Descarga de una vez todas las vías de una zona (todos los tipos de calle,
 * con su tipo, más tren y agua), para precalcular sus manzanas.
 */
export async function downloadZone(bbox: BBox, onStatus?: (msg: string) => void): Promise<TypedLine[]> {
  if (bbox[2] - bbox[0] > MAX_ZONE_DEG || bbox[3] - bbox[1] > MAX_ZONE_DEG)
    throw new OverpassError('La zona es demasiado grande para descargarla de una vez. Acercá un poco el mapa (por ejemplo, un pueblo por vez).');
  onStatus?.('Descargando calles…');
  const json = await runQuery(buildOverpassQuery(bbox, ALL_HIGHWAYS, 120), (m) => onStatus?.(`Descargando calles: ${m}`), 150_000);
  return parseOverpassTyped(json);
}

/**
 * Último recurso de la herramienta Manzana cuando no hay calles locales para
 * la zona: descarga las vías alrededor de un punto. Usa caché (memoria +
 * navegador) por celda de grilla, varios servidores y reintentos.
 */
export async function fetchLinesAround(
  lon: number,
  lat: number,
  marginDeg: number,
  highways: string[],
  onStatus?: (msg: string) => void,
): Promise<{ lines: Position[][]; bbox: BBox }> {
  const cell = cellQuery(lon, lat, marginDeg);
  const key = `overpass:${cell.key}:${hwKey(highways)}`;
  const hit = await readCache(key);
  if (hit) return hit;

  const v = { lines: await queryBBox(cell.bbox, highways, onStatus), bbox: cell.bbox };
  writeCache(key, v);
  return v;
}
