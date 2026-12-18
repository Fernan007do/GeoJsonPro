import { describe, expect, test } from 'vitest';
import type { Polygon } from 'geojson';
import { buildExport, DEFAULT_EXPORT, ImportError, parseImport, safeFilename } from '../../src/io/geojson';
import { toKML } from '../../src/io/kml';
import { makeLocalProjection } from '../../src/geo/localProjection';
import type { CutLine, PolyFeature } from '../../src/state/types';

const proj = makeLocalProjection(-65, -31.7);
function sq(id: string, x: number, props: Record<string, string>): PolyFeature {
  const s = 90;
  const c = [[x, 0], [x + s, 0], [x + s, s], [x, s], [x, 0]].map(([a, b]) => proj.toLonLat(a, b));
  return { type: 'Feature', id, properties: props, geometry: { type: 'Polygon', coordinates: [c] } };
}
const blocks = [
  sq('a', 0, { territorio: '1', manzana: '1', notas: '' }),
  sq('b', 100, { territorio: '1', manzana: '2', notas: 'perro bravo' }),
  sq('c', 300, { territorio: '2', manzana: '1', notas: '' }),
];
const cut: CutLine = {
  type: 'Feature',
  id: 'cut1',
  properties: {},
  geometry: { type: 'LineString', coordinates: [[-65, -31.7], [-65.001, -31.701]] },
};

describe('exportar GeoJSON', () => {
  test('manzanas: FeatureCollection con ids y propiedades, sin líneas de corte', () => {
    const fc = buildExport(blocks, [cut], DEFAULT_EXPORT);
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features.map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(fc.features[1].properties).toEqual({ territorio: '1', manzana: '2', notas: 'perro bravo' });
  });

  test('territorios unidos: uno por territorio, en un solo polígono', () => {
    const fc = buildExport(blocks, [], { ...DEFAULT_EXPORT, mode: 'territories' });
    expect(fc.features).toHaveLength(2);
    expect(fc.features[0].properties).toEqual({ territorio: '1', manzanas: '2' });
    expect(fc.features[0].geometry.type).toBe('Polygon');
  });

  test('ambos: marca el tipo; con estilo y líneas de corte', () => {
    const fc = buildExport(blocks, [cut], { ...DEFAULT_EXPORT, mode: 'both', includeCutLines: true, includeStyle: true });
    const tipos = fc.features.map((f) => f.properties?.tipo);
    expect(tipos.filter((t) => t === 'territorio')).toHaveLength(2);
    expect(tipos.filter((t) => t === 'manzana')).toHaveLength(3);
    expect(tipos).toContain('linea_de_corte');
    expect(fc.features[0].properties?.fill).toMatch(/^#/);
  });

  test('ida y vuelta: exportar e importar conserva manzanas y quita lo agregado', () => {
    const fc = buildExport(blocks, [cut], { ...DEFAULT_EXPORT, mode: 'both', includeCutLines: true, includeStyle: true });
    const r = parseImport(JSON.stringify(fc));
    expect(r.polygons).toHaveLength(3);
    expect(r.skippedTerritories).toBe(2);
    expect(r.cutLines).toHaveLength(1);
    expect(r.polygons[1].properties).toEqual(blocks[1].properties);
    expect(r.polygons.map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('importar GeoJSON', () => {
  test('acepta un Feature suelto, convierte valores a texto y genera ids', () => {
    const r = parseImport(
      JSON.stringify({ type: 'Feature', properties: { territorio: 14, x: null }, geometry: blocks[0].geometry }),
    );
    expect(r.polygons[0].properties).toEqual({ territorio: '14', x: '' });
    expect(r.polygons[0].id).toMatch(/[0-9a-f-]{36}/);
  });

  test('ids repetidos con el proyecto se reemplazan', () => {
    const r = parseImport(JSON.stringify(buildExport(blocks, [], DEFAULT_EXPORT)), new Set(['a']));
    expect(r.polygons[0].id).not.toBe('a');
    expect(r.polygons[1].id).toBe('b');
  });

  test('descarta puntos y cuenta los descartados', () => {
    const r = parseImport(
      JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } }] }),
    );
    expect(r.skipped).toBe(1);
  });

  test('rechaza coordenadas proyectadas y JSON inválido', () => {
    const g: Polygon = { type: 'Polygon', coordinates: [[[350000, 6490000], [350100, 6490000], [350100, 6490100], [350000, 6490000]]] };
    expect(() => parseImport(JSON.stringify(g))).toThrow(ImportError);
    expect(() => parseImport('{no es json')).toThrow(ImportError);
  });
});

describe('KML', () => {
  test('carpetas por territorio, nombres, estilos y datos extendidos', () => {
    const kml = toKML(buildExport(blocks, [cut], { ...DEFAULT_EXPORT, includeCutLines: true }), 'Congregación <Norte>');
    expect(kml).toContain('<name>Congregación &lt;Norte&gt;</name>');
    expect(kml).toContain('<Folder><name>Territorio 1</name>');
    expect(kml).toContain('<name>Territorio 1 – Manzana 2</name>');
    expect(kml).toContain('<Data name="notas"><value>perro bravo</value></Data>');
    expect(kml).toContain('<Folder><name>Líneas de corte</name>');
    expect(kml.match(/<Placemark>/g)).toHaveLength(4);
    expect(kml.indexOf('Territorio 1')).toBeLessThan(kml.indexOf('Territorio 2'));
  });
});

test('nombre de archivo seguro', () => {
  expect(safeFilename('Congregación Mina Clavero / Norte')).toBe('Congregacion-Mina-Clavero-Norte');
});
