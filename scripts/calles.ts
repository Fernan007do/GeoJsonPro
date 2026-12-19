/**
 * Descarga una vez las vías de una zona (OpenStreetMap + Overture Maps) y las
 * guarda en public/data/calles/<zona>.geojson, para que la herramienta Manzana
 * no dependa de Overpass en cada clic.
 *
 * Uso:
 *   npm run calles -- --localidad "Salsacate" [--provincia "Córdoba"]
 *       Busca el límite de la localidad en OpenStreetMap. Si queda a menos de
 *       1 km de una zona existente (o se solapa), se suma a esa zona; si no,
 *       crea una zona nueva.
 *   npm run calles -- --todas
 *       Vuelve a bajar todas las zonas de index.json.
 *   npm run calles -- <zona>
 *       Vuelve a bajar una zona de index.json.
 *   npm run calles -- <zona> --bbox=oeste,sur,este,norte --localidades="A;B"
 *       Zona con un recuadro elegido a mano.
 *
 * Opciones:
 *   --sin-overture          solo OpenStreetMap
 *   --overture=<versión>    versión de Overture (por defecto, la última publicada)
 */
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { booleanPointInPolygon } from '@turf/turf';
import { DuckDBInstance } from '@duckdb/node-api';
import { ALL_HIGHWAYS } from '../src/services/overpassParse.ts';
import { clipLineToBBox, lengthMeters, midpoint, overlapsReference, roundLine } from '../src/geo/dedupeLines.ts';
import {
  bboxDe,
  candidatos,
  MARGEN_LOCALIDAD_DEG,
  margen,
  nombreValido,
  problemasDeZona,
  slug,
  union,
  zonasCercanas,
  type ResultadoNominatim,
} from './callesLib.ts';

type BBox = [number, number, number, number];
type Pos = number[];
type Fuente = 'osm' | 'overture';

interface Via {
  tipo: string; // p. ej. "highway=residential", "railway=rail", "waterway=river"
  fuente: Fuente;
  origen: string; // "w123" (way de OSM) o id de Overture
  coords: Pos[];
}

interface Localidad {
  nombre: string;
  osm: string; // "r8200431" (límite) o "n198418513" (pueblo que en OSM es solo un punto)
  bbox: BBox;
  provincia?: string;
  /** Sin límite dibujado en OSM: el recuadro es una estimación alrededor del punto. */
  aproximada?: boolean;
}

interface Zona {
  id: string;
  archivo: string;
  bbox: BBox;
  localidades: Localidad[];
  generado: string;
  overture: string | null;
  vias: Record<Fuente, number>;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'data', 'calles');
const INDEX = join(OUT_DIR, 'index.json');
// Política de uso de Nominatim: User-Agent propio y un pedido por segundo.
const UA = 'GeoJsonPro-calles/1.0 (script de descarga de calles por localidad)';

/** Margen alrededor del bbox que se conserva de cada vía (~200 m), para que cierren las manzanas del borde. */
const CLIP_MARGIN_DEG = 0.002;

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

// Node le da 250 ms a cada IP para conectar; con conexiones lentas no alcanza.
setDefaultAutoSelectFamilyAttemptTimeout(5000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.error(...a);

// ---------------------------------------------------------------- argumentos

const FLAGS = new Set(['todas', 'sin-overture']);

/** Acepta `--clave=valor` y `--clave valor`. */
function parseArgs(argv: string[]) {
  const opts: Record<string, string | true> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) pos.push(argv[i]);
    else if (m[2] !== undefined) opts[m[1]] = m[2];
    else if (!FLAGS.has(m[1]) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts[m[1]] = argv[++i];
    else opts[m[1]] = true;
  }
  return { zona: pos[0], opts };
}

function parseBBox(s: string): BBox {
  const n = s.split(',').map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x)) || n[0] >= n[2] || n[1] >= n[3])
    throw new Error(`--bbox inválido: «${s}». Formato: oeste,sur,este,norte (en grados, oeste < este y sur < norte).`);
  return n as BBox;
}

async function readIndex(): Promise<{ zonas: Zona[] }> {
  try {
    return JSON.parse(await readFile(INDEX, 'utf8'));
  } catch {
    return { zonas: [] };
  }
}

// ---------------------------------------------------------------- localidades (Nominatim)

interface LocalidadGeo extends Localidad {
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
}

let ultimoNominatim = 0;

/** Pedido a Nominatim respetando su política (un pedido por segundo como máximo). */
async function nominatim(path: string, params: Record<string, string>): Promise<ResultadoNominatim[]> {
  const espera = ultimoNominatim + 1100 - Date.now();
  if (espera > 0) await sleep(espera);
  ultimoNominatim = Date.now();
  const url = new URL(`https://nominatim.openstreetmap.org/${path}`);
  url.search = new URLSearchParams({ format: 'jsonv2', polygon_geojson: '1', ...params }).toString();
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'es' } });
  if (!res.ok) throw new Error(`Nominatim (búsqueda de localidades) respondió con error ${res.status}. Probá de nuevo en un rato.`);
  return (await res.json()) as ResultadoNominatim[];
}

function aLocalidad(r: ResultadoNominatim, provincia?: string): LocalidadGeo {
  const bbox = bboxDe(r);
  const [w, s, e, n] = bbox;
  // Pueblo sin límite dibujado (solo un punto): se usa el recuadro que estima Nominatim.
  const geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon =
    r.geojson.type === 'Point'
      ? { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }
      : (r.geojson as unknown as GeoJSON.Polygon | GeoJSON.MultiPolygon);
  return {
    nombre: r.name.replace(/^(municipio|municipalidad|comuna|localidad) de /i, ""),
    osm: `${r.osm_type[0]}${r.osm_id}`,
    bbox,
    ...(provincia ? { provincia } : {}),
    ...(r.geojson.type === 'Point' ? { aproximada: true } : {}),
    geometry,
  };
}

/** Busca una localidad por nombre (y provincia). Corta con error si no hay una sola. */
async function buscarPorNombre(nombre: string, provincia?: string): Promise<LocalidadGeo> {
  const q = [nombre, provincia, 'Argentina'].filter(Boolean).join(', ');
  const lista = await nominatim('search', { q, countrycodes: 'ar', limit: '20' });
  const ok = candidatos(lista, nombre, provincia);
  if (ok.length === 0) {
    const parecidos = lista.slice(0, 5).map((r) => `  - ${r.display_name}`);
    throw new Error(
      `No encontré en OpenStreetMap una localidad (ciudad, pueblo o paraje) llamada «${nombre}»${provincia ? ` en ${provincia}` : ''}.` +
        (parecidos.length ? `\nResultados parecidos:\n${parecidos.join('\n')}` : '') +
        `\nRevisá cómo está escrita (con tildes, como figura en el mapa)${provincia ? '' : ' o indicá la provincia con --provincia'}.`,
    );
  }
  if (ok.length > 1) {
    const opciones = ok.map((r) => `  - ${r.display_name} (OSM ${r.osm_type} ${r.osm_id})`);
    throw new Error(
      `Hay ${ok.length} localidades llamadas «${nombre}»${provincia ? ` en ${provincia}` : ''}:\n${opciones.join('\n')}\n` +
        'Indicá la provincia con --provincia (o elegí el nombre exacto) para saber cuál querés.',
    );
  }
  return aLocalidad(ok[0], provincia);
}

/** Vuelve a pedir una localidad ya conocida por su id de OSM ("r8200431"). */
async function buscarPorId(l: Localidad): Promise<LocalidadGeo> {
  const lista = await nominatim('lookup', { osm_ids: l.osm.toUpperCase() });
  const r = lista[0];
  if (!r) throw new Error(`Ya no encuentro «${l.nombre}» (OSM ${l.osm}) en OpenStreetMap.`);
  // Si en OSM no tiene límite, se mantiene el recuadro con el que se publicó.
  const loc = { ...aLocalidad(r, l.provincia), nombre: l.nombre };
  return loc;
}

/** Busca una localidad dentro del recuadro de una zona (zonas armadas a mano con --localidades). */
async function buscarEnZona(nombre: string, zona: BBox): Promise<LocalidadGeo> {
  const lista = await nominatim('search', { q: nombre, viewbox: zona.join(','), bounded: '1', limit: '5' });
  const r = lista.find((e) => e.geojson?.type === 'Polygon' || e.geojson?.type === 'MultiPolygon');
  if (!r) throw new Error(`No encontré el límite de «${nombre}» dentro del bbox de la zona.`);
  return aLocalidad(r);
}

// ---------------------------------------------------------------- OpenStreetMap

interface OsmPoint {
  lat: number;
  lon: number;
}
interface OsmElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: (OsmPoint | null)[];
  members?: { type: string; ref: number; geometry?: (OsmPoint | null)[] }[];
}

function osmQuery(b: BBox): string {
  const bb = `(${b[1]},${b[0]},${b[3]},${b[2]})`;
  return (
    `[out:json][timeout:120];(` +
    `way["highway"~"^(${ALL_HIGHWAYS.join('|')})$"]${bb};` +
    `way["railway"~"^(rail|light_rail|narrow_gauge|tram|subway|disused|abandoned)$"]${bb};` +
    `way["waterway"~"^(river|stream|canal|drain|ditch|riverbank)$"]${bb};` +
    `way["natural"="water"]${bb};` +
    `relation["natural"="water"]${bb};` +
    `);out geom;`
  );
}

function tipoOsm(tags: Record<string, string> = {}): string {
  for (const k of ['highway', 'railway', 'waterway', 'natural']) if (tags[k]) return `${k}=${tags[k]}`;
  return 'otro';
}

function partes(geom: (OsmPoint | null)[] | undefined): Pos[][] {
  if (!geom) return [];
  const out: Pos[][] = [];
  let cur: Pos[] = [];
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

async function descargarOsm(b: BBox): Promise<Via[]> {
  const body = new URLSearchParams({ data: osmQuery(b) });
  let motivo = '';
  for (let i = 0; i < OVERPASS.length * 2; i++) {
    const ep = OVERPASS[i % OVERPASS.length];
    try {
      log(`  OSM: pidiendo a ${new URL(ep).host}…`);
      const res = await fetch(ep, { method: 'POST', body, headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(180_000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = JSON.parse(text) as { elements: OsmElement[]; remark?: string };
      if (json.remark && /error|timed out/i.test(json.remark)) throw new Error(json.remark);
      const vias: Via[] = [];
      for (const el of json.elements) {
        const tipo = tipoOsm(el.tags);
        if (el.type === 'way') for (const c of partes(el.geometry)) vias.push({ tipo, fuente: 'osm', origen: `w${el.id}`, coords: c });
        else if (el.type === 'relation')
          for (const m of el.members ?? [])
            if (m.type === 'way') for (const c of partes(m.geometry)) vias.push({ tipo, fuente: 'osm', origen: `w${m.ref}`, coords: c });
      }
      return vias;
    } catch (e) {
      motivo = (e as Error).message;
      const espera = Math.min(30_000, 2000 * 2 ** i);
      log(`  OSM: falló (${motivo}); reintento en ${espera / 1000} s`);
      await sleep(espera);
    }
  }
  throw new Error(`No se pudo descargar de Overpass: ${motivo}`);
}

// ---------------------------------------------------------------- Overture

interface OvertureSeg {
  id: string;
  subtype: string;
  cls: string | null;
  osmWays: string[]; // ways de OSM de los que salió (vacío si viene de otra fuente)
  datasets: string[];
  coords: Pos[];
}

/**
 * Forma recomendada por Overture para un bbox: el catálogo STAC de la versión
 * dice qué archivos GeoParquet tocan el bbox, y se leen solo esos filtrando
 * por la columna `bbox` (DuckDB solo baja los grupos de filas necesarios).
 */
async function descargarOverture(b: BBox, version?: string): Promise<{ release: string; segs: OvertureSeg[] }> {
  const cat = (await (await fetch('https://stac.overturemaps.org/catalog.json')).json()) as { latest: string };
  const release = version ?? cat.latest;
  log(`  Overture: versión ${release}`);
  const db = await (await DuckDBInstance.create()).connect();
  await db.run('INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;');
  const [w, s, e, n] = b;
  const files = (
    await db.runAndReadAll(
      `SELECT assets.aws.href FROM read_parquet('https://stac.overturemaps.org/${release}/collections.parquet')
       WHERE collection = 'segment' AND bbox.xmin <= ${e} AND bbox.xmax >= ${w} AND bbox.ymin <= ${n} AND bbox.ymax >= ${s}`,
    )
  ).getRows().map((r) => String(r[0]));
  if (files.length === 0) return { release, segs: [] };
  log(`  Overture: ${files.length} archivo(s) del tema transportation/segment`);
  const list = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(',');
  const rows = (
    await db.runAndReadAll(
      `SELECT id, subtype, class,
              to_json(list_transform(sources, lambda x: x.record_id))::VARCHAR AS rids,
              to_json(list_transform(sources, lambda x: x.dataset))::VARCHAR AS datasets,
              ST_AsGeoJSON(geometry) AS g
       FROM read_parquet([${list}])
       WHERE bbox.xmin <= ${e} AND bbox.xmax >= ${w} AND bbox.ymin <= ${n} AND bbox.ymax >= ${s}
         AND subtype IN ('road', 'rail')`,
    )
  ).getRows();
  const segs: OvertureSeg[] = rows.map((r) => {
    const rids = (JSON.parse(String(r[3])) ?? []) as (string | null)[];
    const datasets = (JSON.parse(String(r[4])) ?? []) as (string | null)[];
    const osmWays = rids
      .map((rid, i) => (datasets[i] === 'OpenStreetMap' && rid ? /^w(\d+)/.exec(rid)?.[0] : undefined))
      .filter((x): x is string => !!x);
    const geom = JSON.parse(String(r[5])) as GeoJSON.LineString;
    return {
      id: String(r[0]),
      subtype: String(r[1]),
      cls: r[2] == null ? null : String(r[2]),
      osmWays,
      datasets: datasets.filter((d): d is string => !!d),
      coords: geom.coordinates,
    };
  });
  return { release, segs };
}

// ---------------------------------------------------------------- informe

interface Conteo {
  n: number;
  km: number;
}
const vacio = (): Conteo => ({ n: 0, km: 0 });

function contar(vias: Via[], dentro: (p: Pos) => boolean) {
  const r: Record<Fuente, { calles: Conteo; otras: Conteo }> = {
    osm: { calles: vacio(), otras: vacio() },
    overture: { calles: vacio(), otras: vacio() },
  };
  for (const v of vias) {
    if (!dentro(midpoint(v.coords))) continue;
    const c = r[v.fuente][v.tipo.startsWith('highway=') ? 'calles' : 'otras'];
    c.n++;
    c.km += lengthMeters(v.coords) / 1000;
  }
  return r;
}

function fila(nombre: string, c: ReturnType<typeof contar>) {
  const f = (x: Conteo) => `${String(x.n).padStart(6)} (${x.km.toFixed(1).padStart(6)} km)`;
  return `  ${nombre.padEnd(22)} calles OSM ${f(c.osm.calles)} · calles Overture ${f(c.overture.calles)} · otras (tren/agua) ${f(c.osm.otras)}`;
}

// ---------------------------------------------------------------- generar una zona

interface Generada {
  entrada: Zona;
  contenido: string;
  informe: string[];
}

/** Baja y combina las vías de una zona. No escribe nada: valida y devuelve el resultado. */
async function generarZona(id: string, bbox: BBox, localidades: LocalidadGeo[], opts: Record<string, string | true>): Promise<Generada> {
  log(`\nZona «${id}» (${localidades.map((l) => l.nombre).join(', ') || 'sin localidades'}), bbox ${bbox.join(',')}`);
  log('Descargando OpenStreetMap…');
  const osm = await descargarOsm(bbox);
  log(`  ${osm.length} vías`);

  let release: string | null = null;
  let overture: Via[] = [];
  const ov = { total: 0, deOsm: 0, deOsmAusentes: 0, otras: 0, duplicadas: 0 };
  if (!opts['sin-overture']) {
    log('Descargando Overture…');
    const r = await descargarOverture(bbox, typeof opts.overture === 'string' ? opts.overture : undefined);
    release = r.release;
    ov.total = r.segs.length;
    const osmIds = new Set(osm.map((v) => v.origen));
    const candidatas: OvertureSeg[] = [];
    for (const s of r.segs) {
      // Tramos que Overture tomó de OSM: ya están en la descarga de OSM (o se
      // borraron/cambiaron después en OSM, que manda). Se descartan por id.
      if (s.osmWays.length > 0) {
        ov.deOsm++;
        if (!s.osmWays.some((w) => osmIds.has(w))) ov.deOsmAusentes++;
      } else candidatas.push(s);
    }
    ov.otras = candidatas.length;
    // Del resto, quitar los que repiten (casi) una vía de OSM.
    const dup = overlapsReference(
      candidatas.map((s) => s.coords),
      osm.map((v) => v.coords),
    );
    overture = candidatas
      .filter((_, i) => !dup[i])
      .map((s) => ({
        tipo: `${s.subtype === 'rail' ? 'railway' : 'highway'}=${s.cls ?? 'unknown'}`,
        fuente: 'overture' as const,
        origen: s.id,
        coords: s.coords,
      }));
    ov.duplicadas = dup.filter(Boolean).length;
    const ds = new Map<string, number>();
    for (const s of candidatas) for (const d of s.datasets) ds.set(d, (ds.get(d) ?? 0) + 1);
    if (ds.size) log(`  Fuentes de los tramos que no vienen de OSM: ${[...ds].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }

  // Recortar al bbox (con margen), redondear y armar el archivo.
  const clip: BBox = [bbox[0] - CLIP_MARGIN_DEG, bbox[1] - CLIP_MARGIN_DEG, bbox[2] + CLIP_MARGIN_DEG, bbox[3] + CLIP_MARGIN_DEG];
  const vias: Via[] = [];
  const vistos = new Set<string>();
  for (const v of [...osm, ...overture])
    for (const parte of clipLineToBBox(v.coords, clip)) {
      const coords = roundLine(parte);
      if (coords.length < 2) continue;
      const key = `${v.origen}|${JSON.stringify(coords)}`;
      if (vistos.has(key)) continue; // un way puede venir dos veces (como way y como miembro de relación)
      vistos.add(key);
      vias.push({ ...v, coords });
    }

  const archivo = `${id}.geojson`;
  const lineas = vias.map((v) =>
    JSON.stringify({
      type: 'Feature',
      properties: { tipo: v.tipo, fuente: v.fuente, origen: v.origen },
      geometry: { type: 'LineString', coordinates: v.coords },
    }),
  );
  const contenido = `{"type":"FeatureCollection","features":[\n${lineas.join(',\n')}\n]}\n`;

  const calles = vias.filter((v) => v.tipo.startsWith('highway=')).length;
  const problemas = problemasDeZona(id, calles, Buffer.byteLength(contenido));
  if (problemas.length) throw new Error(problemas.join('\n'));

  const entrada: Zona = {
    id,
    archivo,
    bbox,
    localidades: localidades.map(({ nombre, osm, bbox, provincia, aproximada }) => ({
      nombre,
      osm,
      bbox,
      ...(provincia ? { provincia } : {}),
      ...(aproximada ? { aproximada } : {}),
    })),
    generado: new Date().toISOString(),
    overture: release,
    vias: { osm: vias.filter((v) => v.fuente === 'osm').length, overture: vias.filter((v) => v.fuente === 'overture').length },
  };

  const informe: string[] = [];
  informe.push(`Zona «${id}» → public/data/calles/${archivo} (${(Buffer.byteLength(contenido) / 1024 / 1024).toFixed(2)} MB, ${vias.length} líneas)`);
  if (release !== null) {
    informe.push(`Overture ${release}: ${ov.total} tramos en el bbox`);
    informe.push(`  ${ov.deOsm} tomados de OSM → descartados por id (${ov.deOsmAusentes} de ellos ya no están en OSM o son de tipos que no se bajan)`);
    informe.push(`  ${ov.otras} de otras fuentes → ${ov.duplicadas} repiten una vía de OSM, ${ov.otras - ov.duplicadas} se agregan`);
  }
  informe.push('Por localidad (una vía cuenta donde cae su punto medio; Overture cuenta tramos, OSM cuenta ways):');
  for (const l of localidades)
    informe.push(fila(l.aproximada ? `${l.nombre} (aprox.)` : l.nombre, contar(vias, (p) => booleanPointInPolygon(p, l.geometry))));
  if (localidades.some((l) => l.aproximada))
    informe.push('  (aprox.: sin límite dibujado en OSM; se cuenta el recuadro estimado alrededor del punto del pueblo)');
  informe.push(fila('Toda la zona', contar(vias, () => true)));
  return { entrada, contenido, informe };
}

/** Localidades de una zona existente, con su límite actual. */
async function localidadesDe(z: Zona): Promise<LocalidadGeo[]> {
  const out: LocalidadGeo[] = [];
  for (const l of z.localidades) out.push(l.osm ? await buscarPorId(l) : await buscarEnZona(l.nombre, z.bbox));
  return out;
}

// ---------------------------------------------------------------- principal

interface Plan {
  generar: { id: string; bbox: BBox; localidades: LocalidadGeo[] }[];
  /** Zonas que quedan unidas a otra y se borran. */
  borrar: string[];
}

async function planLocalidad(nombre: string, provincia: string | undefined, zonas: Zona[]): Promise<Plan> {
  const loc = await buscarPorNombre(nombre, provincia);
  log(`Localidad: ${loc.nombre} (OSM ${loc.osm}), recuadro ${loc.bbox.map((x) => x.toFixed(4)).join(',')}`);
  if (loc.aproximada)
    log('  Aviso: en OpenStreetMap no tiene el límite dibujado (es solo un punto); uso el recuadro estimado alrededor del punto.');
  const cercanas = zonasCercanas(zonas, loc.bbox);
  if (cercanas.length === 0) {
    let id = slug(loc.nombre) || 'zona';
    for (let i = 2; zonas.some((z) => z.id === id); i++) id = `${slug(loc.nombre)}-${i}`;
    log(`No hay zonas a menos de 1 km: zona nueva «${id}».`);
    return { generar: [{ id, bbox: margen(loc.bbox, MARGEN_LOCALIDAD_DEG), localidades: [loc] }], borrar: [] };
  }
  // Se suma a la (primera) zona cercana; si toca varias, quedan todas unidas en una.
  const destino = cercanas[0];
  log(
    cercanas.length === 1
      ? `Está a menos de 1 km de la zona «${destino.id}» (o se solapa): se suma a esa zona.`
      : `Toca las zonas ${cercanas.map((z) => `«${z.id}»`).join(', ')}: quedan unidas en «${destino.id}».`,
  );
  const localidades: LocalidadGeo[] = [];
  for (const z of cercanas) for (const l of await localidadesDe(z)) if (!localidades.some((x) => x.osm === l.osm)) localidades.push(l);
  if (!localidades.some((x) => x.osm === loc.osm)) localidades.push(loc);
  const bbox = union([...cercanas.map((z) => z.bbox), margen(loc.bbox, MARGEN_LOCALIDAD_DEG)]);
  return { generar: [{ id: destino.id, bbox, localidades }], borrar: cercanas.slice(1).map((z) => z.id) };
}

async function main() {
  const { zona, opts } = parseArgs(process.argv.slice(2));
  const index = await readIndex();
  let plan: Plan;

  if (opts.todas) {
    if (index.zonas.length === 0) throw new Error('No hay zonas en index.json para actualizar.');
    plan = { generar: [], borrar: [] };
    for (const z of index.zonas) plan.generar.push({ id: z.id, bbox: z.bbox, localidades: await localidadesDe(z) });
  } else if (typeof opts.localidad === 'string') {
    const nombre = opts.localidad.trim().replace(/\s+/g, ' ');
    if (!nombre) throw new Error('Falta el nombre de la localidad.');
    if (!nombreValido(nombre)) throw new Error(`«${nombre}» no es un nombre válido: solo letras, espacios y guiones (hasta 60 caracteres).`);
    if (typeof opts.provincia === 'string' && opts.provincia.trim() && !nombreValido(opts.provincia))
      throw new Error(`«${opts.provincia}» no es una provincia válida: solo letras, espacios y guiones.`);
    plan = await planLocalidad(nombre, typeof opts.provincia === 'string' ? opts.provincia.trim() || undefined : undefined, index.zonas);
  } else {
    if (!zona || !/^[a-z0-9-]+$/.test(zona))
      throw new Error(
        'Indicá qué bajar. Ejemplos:\n' +
          '  npm run calles -- --localidad "Salsacate" --provincia "Córdoba"\n' +
          '  npm run calles -- --todas\n' +
          '  npm run calles -- traslasierra',
      );
    const previa = index.zonas.find((z) => z.id === zona);
    const bbox = typeof opts.bbox === 'string' ? parseBBox(opts.bbox) : previa?.bbox;
    if (!bbox) throw new Error(`La zona «${zona}» no está en index.json: usá --localidad o pasá --bbox=oeste,sur,este,norte.`);
    let localidades: LocalidadGeo[];
    if (typeof opts.localidades === 'string') {
      localidades = [];
      for (const n of opts.localidades.split(';').map((s) => s.trim()).filter(Boolean)) localidades.push(await buscarEnZona(n, bbox));
    } else localidades = previa ? await localidadesDe(previa) : [];
    plan = { generar: [{ id: zona, bbox, localidades }], borrar: [] };
  }

  // Primero se genera y valida todo; recién al final se escribe (si algo falla, no cambia nada).
  const hechas: Generada[] = [];
  for (const g of plan.generar) hechas.push(await generarZona(g.id, g.bbox, g.localidades, opts));

  await mkdir(OUT_DIR, { recursive: true });
  for (const h of hechas) await writeFile(join(OUT_DIR, h.entrada.archivo), h.contenido);
  for (const id of plan.borrar) {
    const z = index.zonas.find((x) => x.id === id);
    if (z) await rm(join(OUT_DIR, z.archivo), { force: true });
  }
  const nuevas = new Set([...hechas.map((h) => h.entrada.id), ...plan.borrar]);
  index.zonas = [...index.zonas.filter((z) => !nuevas.has(z.id)), ...hechas.map((h) => h.entrada)].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  await writeFile(INDEX, JSON.stringify(index, null, 2) + '\n');

  const informe = hechas.flatMap((h) => ['', ...h.informe]);
  if (plan.borrar.length) informe.push('', `Zonas unidas (se borraron sus archivos): ${plan.borrar.join(', ')}`);
  console.log(informe.join('\n'));
  // En GitHub Actions, el informe queda también en el resumen del run.
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `## Calles publicadas\n\n\`\`\`\n${informe.join('\n').trim()}\n\`\`\`\n`);
}

main().catch((e) => {
  const msg = (e as Error).message;
  console.error(`\nError: ${msg}`);
  // En GitHub Actions, que el motivo se vea arriba del run.
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=No se publicaron calles::${msg.replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
  process.exit(1);
});
