/**
 * Partes puras del script de calles (sin red ni archivos), para poder
 * probarlas. Sin imports relativos: lo carga Node directo y también Vitest.
 */
export type BBox = [number, number, number, number]; // [oeste, sur, este, norte]

/** Tamaño máximo de un archivo de zona publicado. */
export const LIMITE_MB = 15;
/** Margen alrededor del límite de la localidad (~550 m). */
export const MARGEN_LOCALIDAD_DEG = 0.005;
/** Una localidad a menos de esta distancia de una zona se suma a esa zona. */
export const DISTANCIA_UNIR_M = 1000;

const M_POR_GRADO = 111_320;

/** Minúsculas, sin tildes y con espacios simples: para comparar nombres. */
export function normalizar(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Nombre de localidad aceptable: letras (con tildes), espacios y guiones, hasta 60 caracteres. */
export function nombreValido(s: string): boolean {
  return /^[\p{L}][\p{L} -]{0,59}$/u.test(s.trim()) && s.trim().length <= 60;
}

/** Id de zona a partir de un nombre: "Villa Cura Brochero" → "villa-cura-brochero". */
export function slug(s: string): string {
  return normalizar(s)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function agrandar(b: BBox, metros: number): BBox {
  const dLat = metros / M_POR_GRADO;
  const dLon = dLat / Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180);
  return [b[0] - dLon, b[1] - dLat, b[2] + dLon, b[3] + dLat];
}

export function margen(b: BBox, grados: number): BBox {
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return [r(b[0] - grados), r(b[1] - grados), r(b[2] + grados), r(b[3] + grados)];
}

export function union(bs: BBox[]): BBox {
  return [
    Math.min(...bs.map((b) => b[0])),
    Math.min(...bs.map((b) => b[1])),
    Math.max(...bs.map((b) => b[2])),
    Math.max(...bs.map((b) => b[3])),
  ];
}

export const seTocan = (a: BBox, b: BBox) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

/** Zonas que se solapan con el recuadro o están a menos de `metros`. */
export function zonasCercanas<Z extends { bbox: BBox }>(zonas: Z[], b: BBox, metros = DISTANCIA_UNIR_M): Z[] {
  const cerca = agrandar(b, metros);
  return zonas.filter((z) => seTocan(z.bbox, cerca));
}

/** Resultado de búsqueda de Nominatim (jsonv2 con polygon_geojson). */
export interface ResultadoNominatim {
  osm_type: string;
  osm_id: number;
  name: string;
  display_name: string;
  category?: string;
  addresstype?: string;
  boundingbox: string[];
  type?: string;
  geojson: { type: string; coordinates?: unknown };
}

/** Tipos de lugar de Nominatim que cuentan como localidad (no barrios ni provincias). */
export const TIPOS_LOCALIDAD = new Set(['city', 'town', 'village', 'hamlet', 'municipality', 'isolated_dwelling']);

const esPoligono = (r: ResultadoNominatim) => r.geojson?.type === 'Polygon' || r.geojson?.type === 'MultiPolygon';

/** Recuadro [oeste, sur, este, norte] de un resultado (Nominatim da [sur, norte, oeste, este]). */
export function bboxDe(r: ResultadoNominatim): BBox {
  const [s, n, w, e] = r.boundingbox.map(Number);
  return [w, s, e, n];
}

/**
 * Candidatos a «la localidad X»: mismo nombre (sin importar tildes ni
 * mayúsculas), ciudad/pueblo/villa/paraje (no barrio ni calle) y, si se pide,
 * en esa provincia. Se prefieren los límites dibujados (polígonos); un pueblo
 * que en OSM es solo un punto (`place=village`) también vale, salvo que ese
 * punto caiga dentro de un límite ya encontrado (es el mismo lugar).
 */
/** Quita prefijos administrativos: «Municipio de Pampa del Indio» → «pampa del indio». */
export function nombreBase(s: string): string {
  return normalizar(s).replace(/^(municipio|municipalidad|comuna|localidad) de /, '');
}

export function candidatos(lista: ResultadoNominatim[], nombre: string, provincia?: string): ResultadoNominatim[] {
  const n = normalizar(nombre);
  const p = provincia ? normalizar(provincia) : null;
  const vistos = new Set<string>();
  const ok = lista.filter((r) => {
    if (normalizar(r.name ?? '') !== n && nombreBase(r.name ?? '') !== n) return false;
    if (esPoligono(r)) {
      if (r.addresstype && !TIPOS_LOCALIDAD.has(r.addresstype)) return false;
    } else if (r.geojson?.type === 'Point') {
      if (r.category !== 'place' || !TIPOS_LOCALIDAD.has(r.type ?? r.addresstype ?? '')) return false;
    } else return false;
    if (p && !normalizar(r.display_name).split(',').some((parte) => parte.trim() === p)) return false;
    const id = `${r.osm_type}${r.osm_id}`;
    if (vistos.has(id)) return false;
    vistos.add(id);
    return true;
  });
  const limites = ok.filter(esPoligono);
  return ok.filter((r) => {
    if (esPoligono(r)) return true;
    const [lon, lat] = r.geojson.coordinates as number[];
    return !limites.some((l) => {
      const b = bboxDe(l);
      return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
    });
  });
}

/** Problemas que impiden publicar una zona (lista vacía = se puede publicar). */
export function problemasDeZona(nombre: string, calles: number, bytes: number): string[] {
  const out: string[] = [];
  if (calles === 0) out.push(`La zona «${nombre}» quedó sin calles: revisá el nombre de la localidad o probá de nuevo más tarde.`);
  const mb = bytes / 1024 / 1024;
  if (mb > LIMITE_MB)
    out.push(`El archivo de «${nombre}» pesa ${mb.toFixed(1)} MB (máximo ${LIMITE_MB} MB): hay que partir la zona o cambiar de formato.`);
  return out;
}
