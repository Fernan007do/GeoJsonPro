import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MLMap, MapMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { TerraDraw, TerraDrawLineStringMode, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import { effect, signal, untracked } from '@preact/signals';
import { bbox as turfBbox, booleanPointInPolygon, pointToLineDistance, polygonToLine } from '@turf/turf';
import type { Feature, FeatureCollection, LineString, Polygon, Position } from 'geojson';
import type { BBox } from '../geo/blockFromLines';
import { territoryColor } from '../geo/colors';
import { snapPoint } from '../geo/snap';
import { zoneDiagnostics } from '../streets/zoneBlocks';
import { labelPoint, territoryLabels } from '../geo/labels';
import { roundGeometry } from '../geo/round';
import { BLOCK_KEY, TERRITORY_KEY, snapMetersOf, type Project } from '../state/types';
import { project, replaceGeometry, selection, tool, toast, type Tool } from '../state/store';
import { addCutLineFromDrawing, addPolygonFromDrawing, createBlockAt, snapTargetsNear } from './actions';
import { showStreets, STREET_COLORS, streetsLayerData, streetTooltip, type StreetProps } from '../streets/layer';
import { zones } from '../streets/zones';

export const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const INITIAL_CENTER: [number, number] = [-65.01, -31.72];
export const INITIAL_ZOOM = 15;
export const FONT_REGULAR = ['Noto Sans Regular'];
export const FONT_BOLD = ['Noto Sans Bold'];

let mapInstance: MLMap | null = null;
export const getMap = () => mapInstance;
/** Id del polígono/línea que se está editando con Terra Draw (oculto en nuestras capas). */
const editingId = signal<string | null>(null);

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

export function fitBBox(b: number[], maxZoom = 18) {
  mapInstance?.fitBounds(
    [
      [b[0], b[1]],
      [b[2], b[3]],
    ],
    { padding: 60, maxZoom, duration: 600 },
  );
}

export function mountMap(container: HTMLElement): () => void {
  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    center: INITIAL_CENTER,
    zoom: INITIAL_ZOOM,
    attributionControl: { compact: false, customAttribution: 'Calles: © OpenStreetMap, Overture Maps Foundation' },
    canvasContextAttributes: { preserveDrawingBuffer: false },
  });
  mapInstance = map;
  map.dragRotate.disable();
  map.touchZoomRotate.disableRotation();
  map.keyboard.disable(); // usamos nuestros propios atajos
  map.boxZoom.disable(); // Shift se usa para selección múltiple
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

  const disposers: (() => void)[] = [];
  map.on('load', () => {
    addLayers(map);
    const draw = setupDraw(map);
    disposers.push(
      ...bindData(map),
      bindStreets(map),
      bindDraw(map, draw),
      bindSnapDots(map, draw),
      bindDiagnostics(map),
      bindClicks(map),
      bindSpacePan(map),
      bindBoxSelect(map),
    );
  });

  return () => {
    disposers.forEach((d) => d());
    map.remove();
    mapInstance = null;
  };
}

function addLayers(map: MLMap) {
  map.addSource('ref', { type: 'geojson', data: EMPTY });
  map.addSource('polys', { type: 'geojson', data: EMPTY });
  map.addSource('cuts', { type: 'geojson', data: EMPTY });
  map.addSource('labels-terr', { type: 'geojson', data: EMPTY });
  map.addSource('labels-block', { type: 'geojson', data: EMPTY });
  map.addSource('streets', { type: 'geojson', data: EMPTY });

  map.addLayer({ id: 'ref-fill', type: 'fill', source: 'ref', paint: { 'fill-color': '#495057', 'fill-opacity': 0.06 } });
  map.addLayer({
    id: 'ref-line',
    type: 'line',
    source: 'ref',
    paint: { 'line-color': '#495057', 'line-width': 1, 'line-dasharray': [3, 2], 'line-opacity': 0.8 },
  });
  // Capa «Calles por fuente» (debajo de los polígonos).
  map.addLayer({
    id: 'streets-line',
    type: 'line',
    source: 'streets',
    layout: { visibility: 'none', 'line-cap': 'round' },
    paint: {
      'line-color': ['match', ['get', 'clase'], 'overture', STREET_COLORS.overture, 'sinTipo', STREET_COLORS.sinTipo, STREET_COLORS.osm],
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, ['case', ['==', ['get', 'clase'], 'osm'], 1, 2.5], 18, ['case', ['==', ['get', 'clase'], 'osm'], 3, 6]],
      // Las que no se usan para las manzanas (por el tipo de calle), más tenues.
      'line-opacity': ['case', ['get', 'uso'], 0.9, 0.35],
    },
  });
  map.addLayer({
    id: 'streets-hit',
    type: 'line',
    source: 'streets',
    layout: { visibility: 'none' },
    paint: { 'line-color': '#000', 'line-width': 12, 'line-opacity': 0.01 },
  });
  map.addLayer({
    id: 'polys-fill',
    type: 'fill',
    source: 'polys',
    filter: ['!', ['get', '_hidden']],
    paint: { 'fill-color': ['get', '_color'], 'fill-opacity': ['case', ['get', '_sel'], 0.55, 0.32] },
  });
  map.addLayer({
    id: 'polys-line',
    type: 'line',
    source: 'polys',
    filter: ['!', ['get', '_hidden']],
    paint: { 'line-color': ['get', '_color'], 'line-width': 1.6 },
  });
  map.addLayer({
    id: 'polys-sel',
    type: 'line',
    source: 'polys',
    filter: ['all', ['get', '_sel'], ['!', ['get', '_hidden']]],
    paint: { 'line-color': '#111', 'line-width': 3 },
  });
  map.addLayer({
    id: 'cuts-line',
    type: 'line',
    source: 'cuts',
    filter: ['!', ['get', '_hidden']],
    paint: {
      'line-color': ['case', ['get', '_sel'], '#111', '#e8590c'],
      'line-width': ['case', ['get', '_sel'], 3.5, 2.5],
      'line-dasharray': [2, 1.5],
    },
  });
  // Capa invisible y ancha para que sea fácil hacer clic en las líneas de corte.
  map.addLayer({
    id: 'cuts-hit',
    type: 'line',
    source: 'cuts',
    filter: ['!', ['get', '_hidden']],
    paint: { 'line-color': '#000', 'line-width': 14, 'line-opacity': 0.01 },
  });
  // Modo diagnóstico: caras calculadas, cruces y puntas de las líneas de corte.
  map.addSource('diag-faces', { type: 'geojson', data: EMPTY });
  map.addSource('diag-points', { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: 'diag-faces',
    type: 'line',
    source: 'diag-faces',
    paint: { 'line-color': '#7048e8', 'line-width': 1.2, 'line-opacity': 0.85 },
  });
  map.addLayer({
    id: 'diag-points',
    type: 'circle',
    source: 'diag-points',
    paint: {
      'circle-radius': ['match', ['get', 'tipo'], 'nodo', 3, 5],
      'circle-color': ['match', ['get', 'tipo'], 'suelta', '#e03131', 'pegada', '#2f9e44', '#1971c2'],
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 1.2,
    },
  });
  // Mientras se dibuja una línea de corte: verde = la punta se pega, rojo = queda suelta.
  map.addSource('snap-dots', { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: 'snap-dots',
    type: 'circle',
    source: 'snap-dots',
    paint: {
      'circle-radius': 6,
      'circle-color': ['case', ['get', 'pegada'], '#2f9e44', '#e03131'],
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'labels-block',
    type: 'symbol',
    source: 'labels-block',
    minzoom: 15,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': FONT_REGULAR,
      'text-size': 11,
      'text-offset': [0, 1.4],
      'text-allow-overlap': false,
    },
    paint: { 'text-color': '#212529', 'text-halo-color': '#fff', 'text-halo-width': 1.4 },
  });
  map.addLayer({
    id: 'labels-terr',
    type: 'symbol',
    source: 'labels-terr',
    layout: {
      'text-field': ['get', 'territorio'],
      'text-font': FONT_BOLD,
      'text-size': ['interpolate', ['linear'], ['zoom'], 12, 12, 16, 20],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#fff', 'text-halo-width': 2.2 },
  });
}

function setSource(map: MLMap, id: string, data: FeatureCollection) {
  (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
}

function bindData(map: MLMap): (() => void)[] {
  const d1 = effect(() => {
    const p = project.value;
    const sel = new Set(selection.value);
    const editing = editingId.value;
    setSource(map, 'polys', {
      type: 'FeatureCollection',
      features: p.features.map((f) => ({
        type: 'Feature',
        geometry: f.geometry,
        properties: {
          _id: f.id,
          _color: territoryColor(f.properties[TERRITORY_KEY]),
          _sel: sel.has(f.id),
          _hidden: f.id === editing,
        },
      })),
    });
    setSource(map, 'cuts', {
      type: 'FeatureCollection',
      features: p.cutLines.map((c) => ({
        type: 'Feature',
        geometry: c.geometry,
        properties: { _id: c.id, _sel: sel.has(c.id), _hidden: c.id === editing },
      })),
    });
  });
  const d2 = effect(() => {
    const p = project.value;
    setSource(map, 'labels-terr', {
      type: 'FeatureCollection',
      features: territoryLabels(p.features).map((l) => ({
        ...l,
        properties: { ...l.properties, color: territoryColor(l.properties.territorio) },
      })),
    });
    const show = p.settings.showBlockLabels;
    map.setLayoutProperty('labels-block', 'visibility', show ? 'visible' : 'none');
    setSource(map, 'labels-block', {
      type: 'FeatureCollection',
      features: show
        ? p.features
            .filter((f) => (f.properties[BLOCK_KEY] ?? '').trim())
            .map((f) => ({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: labelPoint(f.geometry) },
              properties: { label: `Mz ${f.properties[BLOCK_KEY]}` },
            }))
        : [],
    });
  });
  const d3 = effect(() => {
    const p = project.value;
    setSource(map, 'ref', p.reference ?? EMPTY);
    const vis = p.settings.showReference === false ? 'none' : 'visible';
    map.setLayoutProperty('ref-fill', 'visibility', vis);
    map.setLayoutProperty('ref-line', 'visibility', vis);
  });
  // Al abrir otro proyecto, encuadrar sus polígonos.
  let lastProjectId = '';
  const d4 = effect(() => {
    const p = project.value;
    if (p.id === lastProjectId) return;
    lastProjectId = p.id;
    untracked(() => fitProject(p));
  });
  return [d1, d2, d3, d4];
}

/** Capa «Calles por fuente»: datos, visibilidad y cartel al pasar el mouse. */
function bindStreets(map: MLMap): () => void {
  let seq = 0;
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'street-popup', offset: 8 });
  const dispose = effect(() => {
    const on = showStreets.value;
    const highways = project.value.settings.highways;
    void zones.value; // recargar si cambian las zonas
    for (const id of ['streets-line', 'streets-hit']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (!on) {
      popup.remove();
      return;
    }
    const mine = ++seq;
    void streetsLayerData(highways).then((fc) => {
      if (mine === seq) setSource(map, 'streets', fc);
    });
  });

  const onMove = (e: MapMouseEvent & { features?: { properties: unknown }[] }) => {
    const f = e.features?.[0];
    if (!f) return;
    popup.setLngLat(e.lngLat).setText(streetTooltip(f.properties as StreetProps)).addTo(map);
  };
  const onLeave = () => popup.remove();
  map.on('mousemove', 'streets-hit', onMove);
  map.on('mouseleave', 'streets-hit', onLeave);
  return () => {
    dispose();
    popup.remove();
    map.off('mousemove', 'streets-hit', onMove);
    map.off('mouseleave', 'streets-hit', onLeave);
  };
}

export function fitProject(p: Project = project.value) {
  const all = [...p.features, ...p.cutLines];
  if (all.length === 0) return;
  fitBBox(turfBbox({ type: 'FeatureCollection', features: all }));
}

// ---------------- Terra Draw ----------------

function setupDraw(map: MLMap): TerraDraw {
  const editFlags = {
    feature: {
      draggable: true,
      coordinates: { draggable: true, midpoints: true, deletable: true },
    },
  };
  const draw = new TerraDraw({
    adapter: new TerraDrawMapLibreGLAdapter({ map, coordinatePrecision: 9 }),
    idStrategy: {
      isValidId: (id) => typeof id === 'string' && id.length > 0,
      getId: () => crypto.randomUUID(),
    },
    modes: [
      new TerraDrawPolygonMode({
        styles: {
          fillColor: '#1971c2',
          fillOpacity: 0.2,
          outlineColor: '#1971c2',
          outlineWidth: 2,
          closingPointColor: '#ffffff',
          closingPointOutlineColor: '#1971c2',
          closingPointWidth: 5,
          closingPointOutlineWidth: 2,
        },
      }),
      new TerraDrawLineStringMode({
        styles: { lineStringColor: '#e8590c', lineStringWidth: 3 },
      }),
      new TerraDrawSelectMode({
        allowManualSelection: false,
        allowManualDeselection: false,
        keyEvents: null,
        flags: { polygon: editFlags, linestring: editFlags },
        styles: {
          selectedPolygonColor: '#1971c2',
          selectedPolygonFillOpacity: 0.25,
          selectedPolygonOutlineColor: '#111111',
          selectedPolygonOutlineWidth: 2.5,
          selectedLineStringColor: '#111111',
          selectedLineStringWidth: 3.5,
          selectionPointColor: '#ffffff',
          selectionPointOutlineColor: '#111111',
          selectionPointWidth: 5,
          selectionPointOutlineWidth: 2,
          midPointColor: '#1971c2',
          midPointOutlineColor: '#ffffff',
          midPointWidth: 4,
          midPointOutlineWidth: 1,
        },
      }),
    ],
  });
  draw.start();
  draw.setMode('static');
  return draw;
}

function geomKey(g: Polygon | LineString | object): string {
  return JSON.stringify(roundGeometry(g as Polygon));
}

function bindDraw(map: MLMap, draw: TerraDraw): () => void {
  let suppress = false;
  let notEditableWarned = '';

  draw.on('finish', (id, ctx) => {
    if (suppress) return;
    const snap = draw.getSnapshotFeature(id);
    if (!snap) return;
    const fid = String(id);
    if (ctx.action === 'draw') {
      // Lo que se dibuja pasa a nuestro estado; Terra Draw solo lo muestra mientras se dibuja.
      setTimeout(() => {
        suppress = true;
        draw.removeFeatures([id]);
        suppress = false;
        if (ctx.mode === 'polygon') addPolygonFromDrawing(snap.geometry as Polygon);
        else if (ctx.mode === 'linestring') addCutLineFromDrawing(snap.geometry as LineString);
      });
    } else if (fid === editingId.value) {
      replaceGeometry(fid, roundGeometry(snap.geometry as Polygon | LineString));
    }
  });

  const sync = (t: Tool, sel: string[], p: Project) => {
    const clear = () => {
      if (editingId.value) {
        suppress = true;
        draw.clear();
        suppress = false;
        editingId.value = null;
      }
    };

    if (t === 'polygon' || t === 'cutline') {
      clear();
      const mode = t === 'polygon' ? 'polygon' : 'linestring';
      if (draw.getMode() !== mode) draw.setMode(mode);
      map.doubleClickZoom.disable();
      return;
    }
    map.doubleClickZoom.enable();

    const id = t === 'select' && sel.length === 1 ? sel[0] : null;
    const target: Feature | undefined = id
      ? (p.features.find((f) => f.id === id) ?? p.cutLines.find((c) => c.id === id))
      : undefined;
    const g = target?.geometry;
    const editable = g && (g.type === 'LineString' || (g.type === 'Polygon' && g.coordinates.length === 1));
    if (!target || !editable) {
      if (target && !editable && notEditableWarned !== id) {
        notEditableWarned = id!;
        toast('Este polígono tiene varias partes o huecos: se puede mover, unir o borrar, pero no editar vértice a vértice.', 'info');
      }
      clear();
      if (draw.getMode() !== 'static') draw.setMode('static');
      return;
    }
    if (editingId.value === id && id) {
      const current = draw.getSnapshotFeature(id);
      if (current && geomKey(current.geometry) === geomKey(g)) return;
    }
    suppress = true;
    draw.clear();
    if (draw.getMode() !== 'select') draw.setMode('select');
    const [res] = draw.addFeatures([
      { id, type: 'Feature', geometry: g, properties: { mode: g.type === 'Polygon' ? 'polygon' : 'linestring' } },
    ] as Parameters<TerraDraw['addFeatures']>[0]);
    if (res?.valid) {
      draw.selectFeature(id!);
      editingId.value = id;
    } else {
      editingId.value = null;
      if (notEditableWarned !== id) {
        notEditableWarned = id!;
        toast('Este polígono no se puede editar vértice a vértice (geometría inválida). Probá redibujarlo.', 'warn');
      }
    }
    suppress = false;
  };

  return effect(() => {
    const t = tool.value;
    const sel = selection.value;
    const p = project.value;
    untracked(() => sync(t, sel, p));
  });
}

/**
 * Con la herramienta Línea de corte: un punto en el cursor y otro en la
 * primera punta de la línea que se está dibujando, verde si esa punta se va a
 * pegar a una calle u otra línea de corte, rojo si quedaría suelta.
 */
function bindSnapDots(map: MLMap, draw: TerraDraw): () => void {
  const dot = (p: Position) => {
    const tol = snapMetersOf(project.value.settings);
    const s = snapPoint(p, snapTargetsNear([p[0], p[1], p[0], p[1]], tol), tol);
    return {
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: s ? s.point : p },
      properties: { pegada: !!s },
    };
  };
  const onMove = (e: MapMouseEvent) => {
    if (tool.value !== 'cutline') return;
    const drawing = draw.getSnapshot().find((f) => f.geometry.type === 'LineString');
    const start = drawing ? (drawing.geometry as LineString).coordinates[0] : null;
    setSource(map, 'snap-dots', {
      type: 'FeatureCollection',
      features: [...(start ? [dot(start)] : []), dot([e.lngLat.lng, e.lngLat.lat])],
    });
  };
  const clear = () => setSource(map, 'snap-dots', EMPTY);
  map.on('mousemove', onMove);
  map.getCanvas().addEventListener('mouseleave', clear);
  const dispose = effect(() => {
    if (tool.value !== 'cutline') clear();
  });
  return () => {
    map.off('mousemove', onMove);
    map.getCanvas().removeEventListener('mouseleave', clear);
    dispose();
  };
}

/** Modo diagnóstico (Ajustes): caras calculadas, cruces y puntas sueltas de lo que se ve. */
function bindDiagnostics(map: MLMap): () => void {
  let seq = 0;
  const refresh = () => {
    const p = project.value;
    const on = !!p.settings.diagnostics;
    for (const id of ['diag-faces', 'diag-points']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    const mine = ++seq;
    if (!on || map.getZoom() < 13) {
      setSource(map, 'diag-faces', EMPTY);
      setSource(map, 'diag-points', EMPTY);
      return;
    }
    const b = map.getBounds();
    const view: BBox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    void zoneDiagnostics(
      view,
      p.cutLines.map((c) => c.geometry.coordinates),
      p.settings.highways,
      snapMetersOf(p.settings),
    ).then((d) => {
      if (mine !== seq) return;
      setSource(map, 'diag-faces', {
        type: 'FeatureCollection',
        features: d.faces.map((r) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: r }, properties: {} })),
      });
      const pts = (list: Position[], tipo: string) =>
        list.map((c) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: c }, properties: { tipo } }));
      setSource(map, 'diag-points', {
        type: 'FeatureCollection',
        features: [...pts(d.diag.nodos, 'nodo'), ...pts(d.diag.pegadas, 'pegada'), ...pts(d.diag.sueltas, 'suelta')],
      });
    });
  };
  map.on('moveend', refresh);
  const dispose = effect(() => {
    void project.value;
    void zones.value;
    untracked(refresh);
  });
  return () => {
    map.off('moveend', refresh);
    dispose();
  };
}

// ---------------- Clics ----------------

function metersPerPixel(map: MLMap): number {
  const lat = map.getCenter().lat;
  return (78271.517 * Math.cos((lat * Math.PI) / 180)) / 2 ** map.getZoom();
}

function nearEditing(map: MLMap, e: MapMouseEvent): boolean {
  const id = editingId.value;
  if (!id) return false;
  const p = project.value;
  const f = p.features.find((x) => x.id === id) ?? p.cutLines.find((x) => x.id === id);
  if (!f) return false;
  const pt: [number, number] = [e.lngLat.lng, e.lngLat.lat];
  const tol = metersPerPixel(map) * 10;
  if (f.geometry.type === 'LineString') {
    return pointToLineDistance(pt, f.geometry, { units: 'meters' }) < tol;
  }
  if (booleanPointInPolygon(pt, f.geometry)) return true;
  const outline = polygonToLine(f.geometry as Polygon);
  const lines = outline.type === 'FeatureCollection' ? outline.features : [outline];
  return lines.some((l) => pointToLineDistance(pt, l.geometry as LineString, { units: 'meters' }) < tol);
}

function bindClicks(map: MLMap): () => void {
  const onClick = (e: MapMouseEvent) => {
    if (spaceDown || Date.now() < suppressClickUntil) return;
    const t = tool.value;
    if (t === 'block') {
      void createBlockAt([e.lngLat.lng, e.lngLat.lat]);
      return;
    }
    if (t !== 'select') return;
    const shift = e.originalEvent.shiftKey;
    if (!shift && nearEditing(map, e)) return;
    const { x, y } = e.point;
    const hits = map.queryRenderedFeatures(
      [
        [x - 2, y - 2],
        [x + 2, y + 2],
      ],
      { layers: ['cuts-hit', 'polys-fill'] },
    );
    const id = hits[0]?.properties?._id as string | undefined;
    if (!id) {
      if (!shift) selection.value = [];
      return;
    }
    if (shift) {
      const s = selection.value;
      selection.value = s.includes(id) ? s.filter((x) => x !== id) : [...s, id];
    } else {
      selection.value = [id];
    }
  };
  map.on('click', onClick);

  const canvas = map.getCanvas();
  const onEnter = () => {
    if (tool.value === 'select') canvas.style.cursor = 'pointer';
  };
  const onLeave = () => {
    if (tool.value === 'select') canvas.style.cursor = '';
  };
  map.on('mouseenter', 'polys-fill', onEnter);
  map.on('mouseleave', 'polys-fill', onLeave);
  map.on('mouseenter', 'cuts-hit', onEnter);
  map.on('mouseleave', 'cuts-hit', onLeave);
  const disposeCursor = effect(() => {
    canvas.style.cursor = tool.value === 'block' ? 'crosshair' : '';
  });

  return () => {
    map.off('click', onClick);
    disposeCursor();
  };
}

/** true mientras se mantiene apretada la barra espaciadora (mover el mapa). */
let spaceDown = false;

const isTypingTarget = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/**
 * Barra espaciadora apretada = mover el mapa, con cualquier herramienta y sin
 * perder lo que se está dibujando. Terra Draw escucha eventos "pointer" en el
 * canvas y MapLibre arrastra con eventos "mouse": mientras dure, se frenan los
 * "pointer" antes de llegar al canvas y el arrastre queda solo para el mapa.
 */
function bindSpacePan(map: MLMap): () => void {
  const container = map.getCanvasContainer();
  const root = map.getContainer();
  let dragPanWasEnabled = true;

  const block = (e: PointerEvent) => {
    if (spaceDown) e.stopPropagation();
  };
  const types = ['pointerdown', 'pointermove', 'pointerup'] as const;
  types.forEach((t) => container.addEventListener(t, block, true));

  const start = () => {
    if (spaceDown) return;
    spaceDown = true;
    dragPanWasEnabled = map.dragPan.isEnabled();
    map.dragPan.enable();
    root.classList.add('space-pan');
  };
  const end = () => {
    if (!spaceDown) return;
    spaceDown = false;
    if (!dragPanWasEnabled) map.dragPan.disable();
    root.classList.remove('space-pan');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    e.preventDefault(); // que no "apriete" un botón con foco ni haga scroll
    start();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code !== 'Space') return;
    if (spaceDown) e.preventDefault();
    end();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', end);

  return () => {
    end();
    types.forEach((t) => container.removeEventListener(t, block, true));
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', end);
  };
}

/**
 * Selección con cuadro: Shift + arrastrar con la herramienta Seleccionar.
 * Suma a la selección los polígonos que toque el cuadro.
 */
function bindBoxSelect(map: MLMap): () => void {
  const container = map.getCanvasContainer();
  let start: { x: number; y: number } | null = null;
  let box: HTMLDivElement | null = null;
  let dragPanWasEnabled = true;

  const pos = (e: PointerEvent) => {
    const r = container.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: PointerEvent) => {
    if (tool.value !== 'select' || !e.shiftKey || e.button !== 0 || spaceDown) return;
    e.stopPropagation(); // que Terra Draw no lo tome como arrastrar un polígono
    start = pos(e);
    dragPanWasEnabled = map.dragPan.isEnabled();
    map.dragPan.disable();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const onMove = (e: PointerEvent) => {
    if (!start) return;
    const p = pos(e);
    if (!box) {
      if (Math.hypot(p.x - start.x, p.y - start.y) < 4) return;
      box = document.createElement('div');
      box.className = 'box-select';
      container.appendChild(box);
    }
    box.style.left = `${Math.min(start.x, p.x)}px`;
    box.style.top = `${Math.min(start.y, p.y)}px`;
    box.style.width = `${Math.abs(p.x - start.x)}px`;
    box.style.height = `${Math.abs(p.y - start.y)}px`;
  };

  const finish = (e?: PointerEvent) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    if (dragPanWasEnabled) map.dragPan.enable();
    if (start && box && e) {
      const p = pos(e);
      const hits = map.queryRenderedFeatures(
        [
          [Math.min(start.x, p.x), Math.min(start.y, p.y)],
          [Math.max(start.x, p.x), Math.max(start.y, p.y)],
        ],
        // Solo polígonos: así "Borrar" no se lleva líneas de corte sin querer.
        { layers: ['polys-fill'] },
      );
      const ids = new Set(selection.value);
      for (const h of hits) {
        const id = h.properties?._id as string | undefined;
        if (id) ids.add(id);
      }
      selection.value = [...ids];
      // Evitar que el clic que dispara el navegador al soltar cambie la selección.
      suppressClickUntil = Date.now() + 300;
    }
    box?.remove();
    box = null;
    start = null;
  };
  const onUp = (e: PointerEvent) => finish(e);

  container.addEventListener('pointerdown', onDown, true);
  return () => {
    finish();
    container.removeEventListener('pointerdown', onDown, true);
  };
}

/** Tras un cuadro de selección, ignorar el clic que llega al soltar el mouse. */
let suppressClickUntil = 0;
