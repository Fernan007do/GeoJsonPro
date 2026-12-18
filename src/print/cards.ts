import * as maplibregl from 'maplibre-gl';
import { bbox as turfBbox } from '@turf/turf';
import type { FeatureCollection } from 'geojson';
import { territoryColor } from '../geo/colors';
import { labelPoint } from '../geo/labels';
import { dissolveBy } from '../geo/ops';
import { FONT_BOLD, STYLE_URL } from '../map/mapView';
import { project } from '../state/store';
import { BLOCK_KEY, TERRITORY_KEY, type CardSize, type PolyFeature } from '../state/types';

export const CARD_SIZES: Record<CardSize, { w: number; h: number; label: string }> = {
  'A5-landscape': { w: 210, h: 148, label: 'A5 apaisado (210 × 148 mm)' },
  'A6-landscape': { w: 148, h: 105, label: 'A6 apaisado (148 × 105 mm)' },
  'A4-landscape': { w: 297, h: 210, label: 'A4 apaisado (297 × 210 mm)' },
  'A4-portrait': { w: 210, h: 297, label: 'A4 vertical (210 × 297 mm)' },
};

const MM_TO_PX = 96 / 25.4;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function blockNumber(f: PolyFeature, i: number): string {
  return (f.properties[BLOCK_KEY] ?? '').trim() || String(i + 1);
}

async function renderTerritoryMap(
  territory: string,
  blocks: PolyFeature[],
  others: PolyFeature[],
  widthPx: number,
  heightPx: number,
): Promise<string> {
  const container = document.createElement('div');
  Object.assign(container.style, {
    position: 'fixed',
    left: '-30000px',
    top: '0',
    width: `${widthPx}px`,
    height: `${heightPx}px`,
  });
  document.body.appendChild(container);

  const b = turfBbox({ type: 'FeatureCollection', features: blocks });
  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    interactive: false,
    attributionControl: false,
    pixelRatio: 2,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    bounds: [
      [b[0], b[1]],
      [b[2], b[3]],
    ],
    fitBoundsOptions: { padding: Math.round(Math.min(widthPx, heightPx) * 0.08) },
  });

  try {
    await new Promise<void>((resolve, reject) => {
      map.once('load', () => resolve());
      setTimeout(() => reject(new Error('El mapa base no cargó a tiempo.')), 20000);
    });

    const color = territoryColor(territory);
    const outline = dissolveBy(blocks, TERRITORY_KEY, 12)[0];
    const fc = (features: unknown[]) => ({ type: 'FeatureCollection', features }) as FeatureCollection;

    map.addSource('others', { type: 'geojson', data: fc(others) });
    map.addSource('blocks', { type: 'geojson', data: fc(blocks) });
    map.addSource('outline', {
      type: 'geojson',
      data: fc(outline ? [{ type: 'Feature', properties: {}, geometry: outline.geometry }] : []),
    });
    map.addSource('nums', {
      type: 'geojson',
      data: fc(
        blocks.map((f, i) => ({
          type: 'Feature',
          properties: { n: blockNumber(f, i) },
          geometry: { type: 'Point', coordinates: labelPoint(f.geometry) },
        })),
      ),
    });
    map.addLayer({ id: 'others', type: 'fill', source: 'others', paint: { 'fill-color': '#868e96', 'fill-opacity': 0.12 } });
    map.addLayer({ id: 'blocks-fill', type: 'fill', source: 'blocks', paint: { 'fill-color': color, 'fill-opacity': 0.22 } });
    map.addLayer({ id: 'blocks-line', type: 'line', source: 'blocks', paint: { 'line-color': color, 'line-width': 1.5 } });
    map.addLayer({
      id: 'outline-casing',
      type: 'line',
      source: 'outline',
      paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.9 },
    });
    map.addLayer({ id: 'outline', type: 'line', source: 'outline', paint: { 'line-color': '#c92a2a', 'line-width': 3.5 } });
    map.addLayer({
      id: 'nums',
      type: 'symbol',
      source: 'nums',
      layout: { 'text-field': ['get', 'n'], 'text-font': FONT_BOLD, 'text-size': 17, 'text-allow-overlap': true },
      paint: { 'text-color': '#111', 'text-halo-color': '#fff', 'text-halo-width': 2.5 },
    });

    await new Promise<void>((resolve) => {
      map.once('idle', () => resolve());
      setTimeout(resolve, 20000);
    });
    return map.getCanvas().toDataURL('image/png');
  } finally {
    map.remove();
    container.remove();
  }
}

/**
 * Genera las tarjetas de los territorios elegidos y abre el diálogo de
 * impresión del navegador (desde ahí se puede guardar como PDF).
 */
export async function printCards(territories: string[], onProgress: (msg: string) => void): Promise<void> {
  const p = project.value;
  const s = p.settings;
  const size = CARD_SIZES[s.cardSize];
  const margin = size.w < 160 ? 6 : 9;
  const contentW = size.w - 2 * margin;
  const contentH = size.h - 2 * margin;
  const header = size.w < 160 ? 9 : 12;
  const notes = Math.max(size.w < 160 ? 16 : 24, contentH * 0.17);
  const mapH = contentH - header - notes - 4;
  const locality = s.locality.trim() || p.name;

  let html = '';
  for (let i = 0; i < territories.length; i++) {
    const t = territories[i];
    onProgress(`Generando tarjeta ${i + 1} de ${territories.length} (territorio ${t})…`);
    const blocks = p.features
      .filter((f) => (f.properties[TERRITORY_KEY] ?? '').trim() === t)
      .sort((a, b) => (parseInt(a.properties[BLOCK_KEY] ?? '', 10) || 1e9) - (parseInt(b.properties[BLOCK_KEY] ?? '', 10) || 1e9));
    const others = p.features.filter((f) => (f.properties[TERRITORY_KEY] ?? '').trim() !== t);
    const img = await renderTerritoryMap(t, blocks, others, Math.round(contentW * MM_TO_PX), Math.round(mapH * MM_TO_PX));
    const blockNotes = blocks
      .map((f, j) => ({ n: blockNumber(f, j), note: (f.properties.notas ?? '').trim() }))
      .filter((x) => x.note)
      .map((x) => `<li><b>Mz ${esc(x.n)}:</b> ${esc(x.note)}</li>`)
      .join('');
    html += `
      <section class="card" style="width:${size.w}mm;height:${size.h}mm;padding:${margin}mm">
        <header style="height:${header}mm">
          <h1>Territorio ${esc(t)}</h1>
          <div class="meta"><div>${esc(locality)}</div><div>${blocks.length} manzana${blocks.length === 1 ? '' : 's'}</div></div>
        </header>
        <img src="${img}" style="height:${mapH}mm" alt="Mapa del territorio ${esc(t)}" />
        <div class="notes" style="height:${notes}mm">
          <div class="notes-title">Notas</div>
          ${blockNotes ? `<ul>${blockNotes}</ul>` : ''}
        </div>
        <div class="attr">Mapa: © colaboradores de OpenStreetMap · OpenFreeMap</div>
      </section>`;
  }

  const root = document.getElementById('print-root')!;
  root.innerHTML = html;
  let pageStyle = document.getElementById('print-page-size');
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = 'print-page-size';
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = `@page { size: ${size.w}mm ${size.h}mm; margin: 0; }`;

  // Esperar a que las imágenes estén decodificadas antes de imprimir.
  await Promise.all([...root.querySelectorAll('img')].map((im) => im.decode().catch(() => {})));
  onProgress('Abriendo la impresión…');
  const cleanup = () => {
    root.innerHTML = '';
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}
