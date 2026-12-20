import { area, bbox as turfBbox, booleanPointInPolygon } from '@turf/turf';
import type { LineString, MultiPolygon, Polygon } from 'geojson';
import { effect } from '@preact/signals';
import { blockFromLines, type BBox, type BlockResult, type FinishOptions } from '../geo/blockFromLines';
import { mergePolygons, sameBlock, subtractExisting } from '../geo/ops';
import { labelPoint } from '../geo/labels';
import { roundGeometry } from '../geo/round';
import { downloadZone, fetchLinesAround, OverpassError } from '../services/overpass';
import { blockFromZones, loadedStreetsNear, prewarm, zoneBase } from '../streets/zoneBlocks';
import { snapCutEnds } from '../geo/snap';
import { loadZones, publishedCovering, saveDownloadedZone, ZoneError } from '../streets/zones';
import {
  addCutLine,
  addFeature,
  busy,
  commit,
  newFeatureProps,
  project,
  selectedFeatures,
  selection,
  toast,
  tool,
} from '../state/store';
import { TERRITORY_KEY, newId, snapMetersOf, type PolyFeature, type Props } from '../state/types';
import { fitBBox, getMap } from './mapView';

/** Margen de búsqueda alrededor de la celda (grados): ~330 m y luego ~880 m. */
const MARGINS = [0.003, 0.008];
const HUGE_BLOCK_M2 = 150_000;

function applyNoOverlap(geom: Polygon | MultiPolygon): Polygon | MultiPolygon | null {
  const p = project.value;
  if (!p.settings.noOverlap) return geom;
  return subtractExisting({ type: 'Feature', properties: {}, geometry: geom }, p.features);
}

function addPolygon(geom: Polygon | MultiPolygon, fromWhat: string, click?: [number, number]) {
  const g = applyNoOverlap(roundGeometry(geom));
  if (!g) {
    toast(`El ${fromWhat} quedó completamente tapado por polígonos existentes (opción "no superponer").`, 'warn');
    return;
  }
  addFeature({
    type: 'Feature',
    id: newId(),
    properties: newFeatureProps(),
    geometry: g,
    ...(click ? { origin: 'block' as const, click } : { origin: 'manual' as const }),
  });
}

export function addPolygonFromDrawing(geom: Polygon) {
  addPolygon(geom, 'polígono');
}

/** Calles cargadas y líneas de corte cerca de un recuadro (para pegar puntas). */
export function snapTargetsNear(b: BBox, tol: number): number[][][] {
  const dLat = (tol * 2) / 111_320;
  const dLon = dLat / Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180);
  return [
    ...loadedStreetsNear([b[0] - dLon, b[1] - dLat, b[2] + dLon, b[3] + dLat]),
    ...project.value.cutLines.map((c) => c.geometry.coordinates),
  ];
}

export function addCutLineFromDrawing(geom: LineString) {
  // Pegar cada punta a la calle u otra línea de corte cercana.
  const tol = snapMetersOf(project.value.settings);
  const others = snapTargetsNear(turfBbox(geom) as BBox, tol);
  const { line, ends } = snapCutEnds(geom.coordinates, others, tol);
  addCutLine({ type: 'Feature', id: newId(), properties: {}, geometry: roundGeometry({ ...geom, coordinates: line }) });
  const loose = ends.filter((x) => x === 'suelta').length;
  if (loose > 0)
    toast(
      loose === 2
        ? `Las dos puntas de la línea quedaron sueltas (a más de ${tol} m de una calle u otra línea de corte): así no cierra ninguna manzana.`
        : `Una punta de la línea quedó suelta (a más de ${tol} m de una calle u otra línea de corte). Si tenía que cerrar una manzana, acercala.`,
      'info',
      6000,
    );
}

/** Herramienta Manzana: clic dentro de una manzana → polígono que la contornea. */
export async function createBlockAt(click: [number, number]) {
  if (busy.value) return;
  const p = project.value;

  const existing = p.features.find((f) => booleanPointInPolygon(click, f));
  if (existing) {
    selection.value = [existing.id];
    toast('Ya hay un polígono en ese lugar: quedó seleccionado.', 'info');
    return;
  }

  // La capa de referencia es solo visual: no interviene en el cálculo de la manzana.
  busy.value = 'Buscando las calles de la zona…';
  try {
    const geom = await computeBlock(click);
    if (geom) addPolygon(geom, 'polígono de la manzana', click);
  } catch (e) {
    toast(e instanceof OverpassError || e instanceof ZoneError ? e.message : `Error inesperado: ${(e as Error).message}`, 'error');
  } finally {
    busy.value = null;
  }
}

let warnedNoLocal = false;

/** Último recurso: pedir a Overpass las calles alrededor del clic (ampliando una vez). */
async function blockFromOverpass(cutLines: number[][][], opts: FinishOptions, quiet: boolean): Promise<BlockResult> {
  const s = project.value.settings;
  if (!quiet && !warnedNoLocal) {
    warnedNoLocal = true;
    toast(
      'Esta zona no tiene calles descargadas: cada clic consulta OpenStreetMap y es más lento. Apretá «Descargar calles» (D) para bajar las de lo que ves y que las manzanas salgan al instante.',
      'info',
      12000,
    );
  }
  let r: BlockResult = { ok: false, reason: 'no-face' };
  for (let i = 0; i < MARGINS.length; i++) {
    const data = await fetchLinesAround(opts.click[0], opts.click[1], MARGINS[i], s.highways, (msg) => (busy.value = msg));
    r = blockFromLines({ ...opts, lines: data.lines, cutLines, dataBBox: data.bbox, cutLineSnapMeters: snapMetersOf(s) });
    if (r.ok || r.reason === 'too-small') return r;
    if (!quiet && i < MARGINS.length - 1) busy.value = 'Ampliando la búsqueda…';
  }
  return r;
}

/** `quiet`: sin avisos (para recalcular muchas manzanas de una vez). */
async function computeBlock(click: [number, number], quiet = false): Promise<Polygon | MultiPolygon | null> {
  const s = project.value.settings;
  const cutLines = project.value.cutLines.map((c) => c.geometry.coordinates);
  const opts: FinishOptions = {
    click,
    shrinkMeters: s.shrinkMeters,
    cutShrinkMeters: s.cutShrinkMeters,
    simplifyMeters: s.simplifyMeters,
  };
  // Primero, las calles locales (archivo publicado o «Descargar calles»).
  const r = (await blockFromZones(cutLines, s.highways, opts, snapMetersOf(s), (msg) => (busy.value = msg))) ?? (await blockFromOverpass(cutLines, opts, quiet));
  if (r.ok) {
    if (!quiet && r.faceAreaM2 > HUGE_BLOCK_M2) {
      toast(
        `La manzana encontrada es muy grande (${(r.faceAreaM2 / 10000).toFixed(1)} ha). Revisala: puede faltar una calle en OpenStreetMap. Podés deshacer (Ctrl+Z), trazar una línea de corte y volver a intentar.`,
        'warn',
        10000,
      );
    }
    return r.polygon.geometry;
  }
  if (quiet) return null;
  if (r.reason === 'too-small') {
    toast(
      `La manzana es demasiado chica para encogerla ${s.shrinkMeters} m. Bajá ese valor en Ajustes o dibujala con el polígono libre (P).`,
      'warn',
    );
  } else {
    toast(
      'No encontré una manzana cerrada en ese lugar. Puede faltar una calle en OpenStreetMap: trazá una línea de corte (L) donde falta y volvé a hacer clic, o dibujala con el polígono libre (P).',
      'warn',
      12000,
    );
  }
  return null;
}

/** Une los polígonos seleccionados en uno solo. */
export function mergeSelected() {
  const fs = selectedFeatures.value;
  if (fs.length < 2) {
    toast('Seleccioná dos o más polígonos (Shift + clic) para unirlos.', 'info');
    return;
  }
  // Cerrar huecos del ancho de una calle entre manzanas ya encogidas.
  const gap = project.value.settings.shrinkMeters + 3;
  const g = mergePolygons(fs, gap);
  if (!g) {
    toast('No se pudieron unir los polígonos.', 'error');
    return;
  }
  const props: Props = {};
  for (const f of fs) for (const [k, v] of Object.entries(f.properties)) if (!props[k]) props[k] = v;
  const merged: PolyFeature = { type: 'Feature', id: fs[0].id, properties: props, geometry: g, origin: 'manual' };
  const ids = new Set(fs.map((f) => f.id));
  const features = project.value.features.flatMap((f) => (f.id === fs[0].id ? [merged] : ids.has(f.id) ? [] : [f]));
  commit({ features }, [merged.id]);
  if (g.type === 'MultiPolygon') {
    toast('Algunas partes estaban demasiado lejos y quedaron como un polígono de varias partes.', 'info');
  } else {
    toast(`Unidos ${fs.length} polígonos.`, 'ok');
  }
}

export function zoomToTerritory(value: string) {
  const fs = project.value.features.filter((f) => (f.properties[TERRITORY_KEY] ?? '').trim() === value);
  if (fs.length === 0) return;
  fitBBox(turfBbox({ type: 'FeatureCollection', features: fs }));
  selection.value = fs.map((f) => f.id);
}

export function zoomToSelection() {
  const fs = selectedFeatures.value;
  if (fs.length) fitBBox(turfBbox({ type: 'FeatureCollection', features: fs }));
}

export function areaLabel(fs: PolyFeature[]): string {
  const a = fs.reduce((s, f) => s + area(f), 0);
  return a >= 10000 ? `${(a / 10000).toFixed(2)} ha` : `${Math.round(a)} m²`;
}

function visibleBBox(marginDeg = 0): BBox | null {
  const map = getMap();
  if (!map) return null;
  const b = map.getBounds();
  return [b.getWest() - marginDeg, b.getSouth() - marginDeg, b.getEast() + marginDeg, b.getNorth() + marginDeg];
}

/**
 * Baja de una vez todas las calles de lo que se ve en el mapa (con un pequeño
 * margen) y las guarda en este navegador como una zona más: sus manzanas se
 * precalculan igual que las de un archivo publicado.
 */
export async function downloadVisibleStreets() {
  if (busy.value) return;
  // Margen para que las manzanas del borde también se cierren.
  const bbox = visibleBBox(0.004);
  if (!bbox) return;
  const pub = publishedCovering(bbox);
  if (pub) {
    toast(`Esta zona ya tiene calles publicadas con la app (${pub.nombre}): las manzanas salen al instante.`, 'info', 6000);
    return;
  }
  busy.value = 'Descargando calles…';
  try {
    const lines = await downloadZone(bbox, (msg) => (busy.value = msg));
    const z = await saveDownloadedZone(bbox, lines);
    busy.value = 'Preparando las manzanas de la zona…';
    await zoneBase(z, project.value.settings.highways);
    toast(
      `Listo: ${lines.length} calles, vías y arroyos descargados. Las manzanas de esta zona ahora salen al instante. Si cargás calles nuevas en OpenStreetMap, volvé a descargar (D).`,
      'ok',
      8000,
    );
  } catch (e) {
    toast(e instanceof OverpassError ? e.message : `Error inesperado: ${(e as Error).message}`, 'error');
  } finally {
    busy.value = null;
  }
}

/**
 * Carga las zonas con calles locales (y avisa si cambiaron las publicadas).
 * Al elegir la herramienta Manzana, deja listas las de lo que se ve.
 */
export async function initStreets() {
  const changed = await loadZones();
  if (changed.length)
    toast(`Se actualizaron las calles de ${changed.map((z) => z.nombre).join(', ')}: las manzanas nuevas usan los datos nuevos.`, 'info', 6000);
  effect(() => {
    // También con Línea de corte: para poder pegar sus puntas a las calles.
    if (tool.value !== 'block' && tool.value !== 'cutline') return;
    const view = visibleBBox();
    if (view) prewarm(view, project.value.settings.highways);
  });
}

/**
 * Vuelve a calcular todas las manzanas hechas con la herramienta Manzana con
 * los ajustes actuales (encoger, líneas de corte, simplificar). Los polígonos
 * dibujados o editados a mano no se tocan. Se deshace con Ctrl+Z.
 */
export async function reapplyBlocks() {
  if (busy.value) return;
  const before = project.value.features;
  const cands = before.filter((f) => f.origin !== 'manual');
  if (cands.length === 0) {
    toast('No hay manzanas hechas con la herramienta Manzana para recalcular.', 'info');
    return;
  }
  const updated = new Map<string, PolyFeature>();
  let skipped = 0;
  try {
    for (let i = 0; i < cands.length; i++) {
      const f = cands[i];
      busy.value = `Recalculando manzanas (${i + 1} de ${cands.length})…`;
      const click = f.click ?? labelPoint(f.geometry);
      const g = await computeBlock(click, true);
      if (!g || (f.origin === undefined && !sameBlock(f.geometry, g))) {
        skipped++;
        continue;
      }
      updated.set(f.id, { ...f, geometry: roundGeometry(g), origin: 'block', click });
    }
  } catch (e) {
    toast(
      `No se pudo terminar de recalcular, no cambió nada. ${(e as Error).message}`,
      'error',
    );
    return;
  } finally {
    busy.value = null;
  }

  // Aplicar sobre el estado actual (por si algo cambió mientras se calculaba).
  const now = project.value.features;
  const fresh = (f: PolyFeature) => before.find((b) => b.id === f.id)?.geometry === f.geometry;
  const keep = now.filter((f) => !updated.has(f.id) || !fresh(f));
  const features = now.map((f) => {
    const u = updated.get(f.id);
    if (!u || !fresh(f)) return f;
    if (!project.value.settings.noOverlap) return u;
    // No superponer: recortar contra los polígonos que no se recalcularon.
    const others = keep.filter((o) => o.id !== f.id);
    const g = subtractExisting({ type: 'Feature', properties: {}, geometry: u.geometry }, others);
    return g ? { ...u, geometry: g } : f;
  });
  commit({ features });
  toast(
    `Listo: ${updated.size} manzana${updated.size === 1 ? '' : 's'} recalculada${updated.size === 1 ? '' : 's'}` +
      (skipped ? `. ${skipped} no se tocaron (polígonos a mano o que no se pudieron recalcular)` : '') +
      '. Ctrl+Z para deshacer.',
    'ok',
    8000,
  );
}
