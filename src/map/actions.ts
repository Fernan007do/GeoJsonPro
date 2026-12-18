import { area, bbox as turfBbox, booleanPointInPolygon } from '@turf/turf';
import type { LineString, MultiPolygon, Polygon } from 'geojson';
import { blockFromLines } from '../geo/blockFromLines';
import { mergePolygons, sameBlock, subtractExisting } from '../geo/ops';
import { labelPoint } from '../geo/labels';
import { roundGeometry } from '../geo/round';
import { fetchLinesAround, OverpassError, prefetchArea } from '../services/overpass';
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
} from '../state/store';
import { TERRITORY_KEY, newId, type PolyFeature, type Props } from '../state/types';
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

export function addCutLineFromDrawing(geom: LineString) {
  addCutLine({ type: 'Feature', id: newId(), properties: {}, geometry: roundGeometry(geom) });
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

  // Con capa de referencia (catastro), copiar el polígono en lugar de calcularlo.
  const ref = p.reference?.features.find((f) => booleanPointInPolygon(click, f));
  if (ref) {
    addPolygon(ref.geometry, 'polígono de la capa de referencia');
    return;
  }

  busy.value = 'Buscando las calles de la zona…';
  try {
    const geom = await computeBlock(click);
    if (geom) addPolygon(geom, 'polígono de la manzana', click);
  } catch (e) {
    toast(e instanceof OverpassError ? e.message : `Error inesperado: ${(e as Error).message}`, 'error');
  } finally {
    busy.value = null;
  }
}

/** `quiet`: sin avisos (para recalcular muchas manzanas de una vez). */
async function computeBlock(click: [number, number], quiet = false): Promise<Polygon | MultiPolygon | null> {
  const s = project.value.settings;
  const cutLines = project.value.cutLines.map((c) => c.geometry.coordinates);
  for (let i = 0; i < MARGINS.length; i++) {
    const data = await fetchLinesAround(click[0], click[1], MARGINS[i], s.highways, (msg) => (busy.value = msg));
    const r = blockFromLines({
      click,
      lines: data.lines,
      cutLines,
      dataBBox: data.bbox,
      shrinkMeters: s.shrinkMeters,
      cutShrinkMeters: s.cutShrinkMeters,
      simplifyMeters: s.simplifyMeters,
    });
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
    if (r.reason === 'too-small') {
      if (!quiet)
        toast(
        `La manzana es demasiado chica para encogerla ${s.shrinkMeters} m. Bajá ese valor en Ajustes o dibujala con el polígono libre (P).`,
        'warn',
      );
      return null;
    }
    if (!quiet && i < MARGINS.length - 1) busy.value = 'Ampliando la búsqueda…';
  }
  if (!quiet)
    toast(
    'No encontré una manzana cerrada en ese lugar. Puede faltar una calle en OpenStreetMap: trazá una línea de corte (L) donde falta y volvé a hacer clic, o dibujala con el polígono libre (P).',
    'warn',
    12000,
  );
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

/**
 * Baja de una vez las calles de todo lo que se ve en el mapa (con un pequeño
 * margen), así después cada manzana de esa zona sale al instante.
 */
export async function downloadVisibleStreets() {
  const map = getMap();
  if (!map || busy.value) return;
  const b = map.getBounds();
  const m = 0.004; // margen para que las manzanas del borde también se cierren
  const bbox: [number, number, number, number] = [b.getWest() - m, b.getSouth() - m, b.getEast() + m, b.getNorth() + m];
  busy.value = 'Descargando calles…';
  try {
    const r = await prefetchArea(bbox, project.value.settings.highways, (msg) => (busy.value = msg));
    toast(
      r.downloaded === 0
        ? 'Las calles de esta zona ya estaban descargadas. Las manzanas salen al instante.'
        : 'Listo: calles descargadas. Las manzanas de esta zona ahora salen al instante (por 7 días).',
      'ok',
      6000,
    );
  } catch (e) {
    toast(e instanceof OverpassError ? e.message : `Error inesperado: ${(e as Error).message}`, 'error');
  } finally {
    busy.value = null;
  }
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
      `No se pudo terminar de recalcular, no cambió nada. ${e instanceof OverpassError ? e.message : (e as Error).message}`,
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
