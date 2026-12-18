import type { Position } from 'geojson';
import type { BBox } from '../geo/blockFromLines';
import { kv } from '../persistence/kv';
import { buildOverpassQuery, cellQuery, linesInBBox, parseOverpass, tilesForBBox } from './overpassParse';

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

async function fetchOnce(endpoint: string, query: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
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
const tileKey = (k: string, highways: string[]) => `overpass-tile:${k}:${hwKey(highways)}`;

/** Pide las vías de un bbox, probando varios servidores con espera creciente. */
async function queryBBox(bbox: BBox, highways: string[], onStatus?: (msg: string) => void): Promise<Position[][]> {
  const query = buildOverpassQuery(bbox, highways);
  let lastReason = '';
  const attempts = ENDPOINTS.length + 1;
  for (let i = 0; i < attempts; i++) {
    const endpoint = ENDPOINTS[nextEndpoint % ENDPOINTS.length];
    try {
      const json = (await fetchOnce(endpoint, query)) as Parameters<typeof parseOverpass>[0];
      return parseOverpass(json);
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

/** Si toda la zona ya se descargó con «Descargar calles», arma la respuesta desde ahí. */
async function fromTiles(bbox: BBox, highways: string[]): Promise<Position[][] | null> {
  const groups: Position[][][] = [];
  for (const t of tilesForBBox(bbox)) {
    const v = await readCache(tileKey(t.key, highways));
    if (!v) return null;
    groups.push(v.lines);
  }
  return linesInBBox(groups, bbox);
}

/** Máximo de mosaicos (~3 km cada uno) por descarga, para no abusar del servidor público. */
export const MAX_TILES = 12;

/**
 * Descarga de una vez las calles de toda una zona (lo que se ve en el mapa),
 * para que después cada manzana salga al instante. Devuelve cuántos mosaicos
 * bajó y cuántos ya estaban.
 */
export async function prefetchArea(
  bbox: BBox,
  highways: string[],
  onStatus?: (msg: string) => void,
): Promise<{ downloaded: number; cached: number }> {
  const tiles = tilesForBBox(bbox);
  if (tiles.length > MAX_TILES)
    throw new OverpassError('La zona es demasiado grande para descargarla de una vez. Acercá un poco el mapa (por ejemplo, un pueblo por vez).');
  let downloaded = 0;
  let cached = 0;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const key = tileKey(t.key, highways);
    if (await readCache(key)) {
      cached++;
      continue;
    }
    const prefix = tiles.length > 1 ? `Descargando calles (parte ${i + 1} de ${tiles.length})` : 'Descargando calles';
    onStatus?.(`${prefix}…`);
    const lines = await queryBBox(t.bbox, highways, (m) => onStatus?.(`${prefix}: ${m}`));
    writeCache(key, { lines, bbox: t.bbox });
    downloaded++;
  }
  return { downloaded, cached };
}

/**
 * Descarga las vías alrededor de un punto. Usa caché (memoria + navegador)
 * por celda de grilla, las zonas ya descargadas, varios servidores y reintentos.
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

  const tiled = await fromTiles(cell.bbox, highways);
  if (tiled) {
    const v = { lines: tiled, bbox: cell.bbox };
    memory.set(key, v);
    return v;
  }

  const v = { lines: await queryBBox(cell.bbox, highways, onStatus), bbox: cell.bbox };
  writeCache(key, v);
  return v;
}
