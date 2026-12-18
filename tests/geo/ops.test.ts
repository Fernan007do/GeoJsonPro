import { describe, expect, test } from 'vitest';
import { area } from '@turf/turf';
import type { Feature, Polygon } from 'geojson';
import { compareTerritory, dissolveBy, mergePolygons, sameBlock, subtractExisting } from '../../src/geo/ops';
import { territoryColor, NO_TERRITORY_COLOR } from '../../src/geo/colors';
import { territoryLabels } from '../../src/geo/labels';
import { makeLocalProjection } from '../../src/geo/localProjection';

const proj = makeLocalProjection(-65, -31.7);
function square(x: number, y: number, s: number, props: Record<string, string> = {}): Feature<Polygon> {
  const c = [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]].map(([a, b]) => proj.toLonLat(a, b));
  return { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [c] } };
}

describe('mergePolygons', () => {
  test('une dos cuadrados contiguos en un solo polígono', () => {
    const g = mergePolygons([square(0, 0, 100), square(100, 0, 100)]);
    expect(g?.type).toBe('Polygon');
    expect(area(g!)).toBeCloseTo(20000, -2);
  });

  test('sin cerrar huecos, dos manzanas separadas quedan como MultiPolygon', () => {
    expect(mergePolygons([square(0, 0, 90), square(100, 0, 90)])?.type).toBe('MultiPolygon');
  });

  test('cerrando huecos, dos manzanas separadas 10 m quedan en un polígono', () => {
    expect(mergePolygons([square(0, 0, 90), square(100, 0, 90)], 8)?.type).toBe('Polygon');
  });
});

describe('subtractExisting', () => {
  test('recorta la parte superpuesta', () => {
    const g = subtractExisting(square(0, 0, 100), [square(50, 0, 100)]);
    expect(area(g!)).toBeCloseTo(5000, -2);
  });
  test('si queda todo tapado devuelve null', () => {
    expect(subtractExisting(square(10, 10, 50), [square(0, 0, 100)])).toBeNull();
  });
  test('sin vecinos devuelve la geometría intacta', () => {
    const t = square(0, 0, 100);
    expect(subtractExisting(t, [square(500, 500, 10)])).toBe(t.geometry);
  });
});

describe('dissolveBy', () => {
  test('agrupa por territorio e ignora los vacíos', () => {
    const fs = [
      square(0, 0, 90, { territorio: '2' }),
      square(100, 0, 90, { territorio: '2' }),
      square(300, 0, 90, { territorio: '10' }),
      square(500, 0, 90, { territorio: '' }),
    ];
    const d = dissolveBy(fs, 'territorio', 8);
    expect(d.map((x) => x.territorio)).toEqual(['2', '10']);
    expect(d[0].count).toBe(2);
    expect(d[0].geometry.type).toBe('Polygon');
  });
});

describe('utilidades', () => {
  test('orden natural de territorios', () => {
    expect(['10', '2', 'B', '1'].sort(compareTerritory)).toEqual(['1', '2', '10', 'B']);
  });
  test('color estable, gris sin territorio, consecutivos distintos', () => {
    expect(territoryColor('14')).toBe(territoryColor(' 14 '));
    expect(territoryColor('')).toBe(NO_TERRITORY_COLOR);
    expect(territoryColor('14')).not.toBe(territoryColor('15'));
    expect(territoryColor('14')).toMatch(/^#[0-9a-f]{6}$/);
  });
  test('una etiqueta por territorio, dentro de una manzana', () => {
    const labels = territoryLabels([
      square(0, 0, 90, { territorio: '3' }),
      square(100, 0, 90, { territorio: '3' }),
      square(200, 0, 90, { territorio: '3' }),
    ]);
    expect(labels).toHaveLength(1);
    const [x] = proj.toXY(...(labels[0].geometry.coordinates as [number, number]));
    expect(x).toBeGreaterThan(100);
    expect(x).toBeLessThan(190);
  });
});

describe('sameBlock (reconocer manzanas viejas al recalcular)', () => {
  const sq = (x0: number, y0: number, s: number): Polygon => ({
    type: 'Polygon',
    coordinates: [[[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]],
  });
  test('la misma manzana con otro margen es la misma', () => {
    // 90 m vs 96 m de lado, centradas (~0,00001° ≈ 1 m)
    expect(sameBlock(sq(-65, -31.7, 0.0009), sq(-65.00003, -31.70003, 0.00096))).toBe(true);
  });
  test('un polígono libre en otro lugar no es la misma', () => {
    expect(sameBlock(sq(-65, -31.7, 0.0009), sq(-65.0005, -31.7, 0.0009))).toBe(false);
  });
  test('un polígono mucho más chico adentro no es la misma', () => {
    expect(sameBlock(sq(-65, -31.7, 0.0009), sq(-64.9997, -31.6997, 0.0003))).toBe(false);
  });
});
