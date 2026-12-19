/**
 * Descarga una vez las vías de una zona (OpenStreetMap + Overture Maps) y las
 * guarda en public/data/calles/<zona>.geojson, para que la herramienta Manzana
 * no dependa de Overpass en cada clic.
 *
 * Uso:
 *   npm run calles -- <zona> --bbox=oeste,sur,este,norte --localidades="Villa Cura Brochero;Mina Clavero"
 *   npm run calles -- <zona>            (vuelve a bajar una zona que ya está en index.json)
 *
 * Opciones:
 *   --sin-overture   solo OpenStreetMap
 *   --overture=<versión>  versión de Overture (por defecto, la última publicada)
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { booleanPointInPolygon } from '@turf/turf';
import { DuckDBInstance } from '@duckdb/node-api';
import { ALL_HIGHWAYS } from '../src/services/overpassParse.ts';
import { clipLineToBBox, lengthMeters, midpoint, overlapsReference, roundLine } from '../src/geo/dedupeLines.ts';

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
  osm: string; // "r8200431"
  bbox: BBox;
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
const UA = 'geojsonpro-calles/0.1 (script de descarga)';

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

function parseArgs(argv: string[]) {
  const opts: Record<string, string | true> = {};
  const pos: string[] = [];
  for (const a of argv) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (m) opts[m[1]] = m[2] ?? true;
    else pos.push(a);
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

// ---------------------------------------------------------------- localidades

interface LocalidadGeo extends Localidad {
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
}

async function buscarLocalidad(nombre: string, zona: BBox): Promise<LocalidadGeo> {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({
    q: nombre,
    format: 'jsonv2',
    polygon_geojson: '1',
    viewbox: zona.join(','),
    bounded: '1',
    limit: '5',
  }).toString();
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`Nominatim respondió ${res.status} al buscar «${nombre}».`);
  const list = (await res.json()) as {
    osm_type: string;
    osm_id: number;
    name: string;
    boundingbox: string[];
    geojson: GeoJSON.Geometry;
  }[];
  const hit = list.find((e) => e.geojson.type === 'Polygon' || e.geojson.type === 'MultiPolygon');
  if (!hit) throw new Error(`No encontré el límite de «${nombre}» dentro del bbox de la zona.`);
  const [s, n, w, e] = hit.boundingbox.map(Number);
  return {
    nombre: hit.name,
    osm: `${hit.osm_type[0]}${hit.osm_id}`,
    bbox: [w, s, e, n],
    geometry: hit.geojson as GeoJSON.Polygon | GeoJSON.MultiPolygon,
  };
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

// ---------------------------------------------------------------- principal

async function main() {
  const { zona, opts } = parseArgs(process.argv.slice(2));
  if (!zona || !/^[a-z0-9-]+$/.test(zona))
    throw new Error('Falta el nombre de la zona (minúsculas, números y guiones). Ej.: npm run calles -- traslasierra --bbox=-65.05,-31.78,-64.98,-31.68');

  const index = await readIndex();
  const previa = index.zonas.find((z) => z.id === zona);
  const bbox = typeof opts.bbox === 'string' ? parseBBox(opts.bbox) : previa?.bbox;
  if (!bbox) throw new Error(`La zona «${zona}» no está en index.json: pasá --bbox=oeste,sur,este,norte.`);
  const nombres =
    typeof opts.localidades === 'string'
      ? opts.localidades.split(';').map((s) => s.trim()).filter(Boolean)
      : (previa?.localidades.map((l) => l.nombre) ?? []);

  log(`Zona «${zona}», bbox ${bbox.join(',')}`);
  const localidades: LocalidadGeo[] = [];
  for (const n of nombres) {
    localidades.push(await buscarLocalidad(n, bbox));
    await sleep(1100); // política de uso de Nominatim: 1 pedido por segundo
  }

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

  const archivo = `${zona}.geojson`;
  const lineas = vias.map((v) =>
    JSON.stringify({
      type: 'Feature',
      properties: { tipo: v.tipo, fuente: v.fuente, origen: v.origen },
      geometry: { type: 'LineString', coordinates: v.coords },
    }),
  );
  const contenido = `{"type":"FeatureCollection","features":[\n${lineas.join(',\n')}\n]}\n`;
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, archivo), contenido);

  const entrada: Zona = {
    id: zona,
    archivo,
    bbox,
    localidades: localidades.map(({ nombre, osm, bbox }) => ({ nombre, osm, bbox })),
    generado: new Date().toISOString(),
    overture: release,
    vias: { osm: vias.filter((v) => v.fuente === 'osm').length, overture: vias.filter((v) => v.fuente === 'overture').length },
  };
  index.zonas = [...index.zonas.filter((z) => z.id !== zona), entrada].sort((a, b) => a.id.localeCompare(b.id));
  await writeFile(INDEX, JSON.stringify(index, null, 2) + '\n');

  // Informe
  const out: string[] = [];
  out.push(`\nZona «${zona}» → public/data/calles/${archivo} (${(Buffer.byteLength(contenido) / 1024 / 1024).toFixed(2)} MB, ${vias.length} líneas)`);
  if (release !== null) {
    out.push(`Overture ${release}: ${ov.total} tramos en el bbox`);
    out.push(`  ${ov.deOsm} tomados de OSM → descartados por id (${ov.deOsmAusentes} de ellos ya no están en OSM o son de tipos que no se bajan)`);
    out.push(`  ${ov.otras} de otras fuentes → ${ov.duplicadas} repiten una vía de OSM, ${ov.otras - ov.duplicadas} se agregan`);
  }
  out.push('Por localidad (una vía cuenta donde cae su punto medio; Overture cuenta tramos, OSM cuenta ways):');
  for (const l of localidades) out.push(fila(l.nombre, contar(vias, (p) => booleanPointInPolygon(p, l.geometry))));
  out.push(fila('Toda la zona', contar(vias, () => true)));
  console.log(out.join('\n'));
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
