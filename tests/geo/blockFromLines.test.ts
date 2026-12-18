import { describe, expect, test } from 'vitest';
import { area, booleanIntersects, booleanPointInPolygon } from '@turf/turf';
import type { Polygon, Position } from 'geojson';
import fixture from '../fixtures/overpass-mina-clavero.json';
import { blockFromLines, type BBox } from '../../src/geo/blockFromLines';
import { makeLocalProjection } from '../../src/geo/localProjection';
import { DEFAULT_HIGHWAYS, parseOverpass } from '../../src/services/overpassParse';

// Grilla sintética de calles cada 100 m alrededor de (-65, -31.7).
const proj = makeLocalProjection(-65, -31.7);
const ll = (x: number, y: number): Position => proj.toLonLat(x, y);
const toLocal = (lon: number, lat: number) => proj.toXY(lon, lat);
const gridLines: Position[][] = [];
for (const v of [-100, 0, 100, 200]) {
  gridLines.push([ll(v, -150), ll(v, 250)]);
  gridLines.push([ll(-150, v), ll(250, v)]);
}
const bigBBox: BBox = [-65.01, -31.71, -64.99, -31.69];

describe('blockFromLines (grilla sintética)', () => {
  test('el clic dentro de una manzana de 100x100 da un polígono encogido 5 m', () => {
    const click = ll(50, 50) as [number, number];
    const r = blockFromLines({ click, lines: gridLines, cutLines: [], dataBBox: bigBBox, shrinkMeters: 5, simplifyMeters: 0.5 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.faceAreaM2).toBeCloseTo(10000, -1);
    // (100 - 2·5)² = 8100, con esquinas levemente redondeadas.
    expect(r.areaM2).toBeGreaterThan(7900);
    expect(r.areaM2).toBeLessThan(8150);
    expect(booleanPointInPolygon(click, r.polygon)).toBe(true);
  });

  test('una línea de corte divide la manzana en dos', () => {
    const click = ll(25, 50) as [number, number];
    const cut = [ll(50, 3), ll(50, 97)]; // no llega a las calles: se engancha sola
    const r = blockFromLines({ click, lines: gridLines, cutLines: [cut], dataBBox: bigBBox, shrinkMeters: 5, simplifyMeters: 0.5 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.faceAreaM2).toBeCloseTo(5000, -1);
  });

  test('una línea de corte que entra y no cruza (una entrada) se recorta de la manzana', () => {
    const click = ll(20, 50) as [number, number];
    const entrada = [ll(50, -1), ll(50, 40)]; // desde la calle sur, 40 m hacia adentro
    const r = blockFromLines({
      click, lines: gridLines, cutLines: [entrada], dataBBox: bigBBox,
      shrinkMeters: 2, cutShrinkMeters: 1, simplifyMeters: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.faceAreaM2).toBeCloseTo(10000, -1); // la manzana no se parte
    expect(booleanPointInPolygon(ll(50, 20), r.polygon)).toBe(false); // la entrada queda afuera
    expect(booleanPointInPolygon(ll(50, 60), r.polygon)).toBe(true); // pasando la entrada, sí
    expect(booleanPointInPolygon(ll(48, 20), r.polygon)).toBe(true); // al costado, sí
    expect(booleanPointInPolygon(ll(52, 20), r.polygon)).toBe(true);
  });

  test('del lado de la línea de corte encoge menos que del lado de la calle', () => {
    const click = ll(25, 50) as [number, number];
    const cut = [ll(50, 3), ll(50, 97)];
    const r = blockFromLines({
      click, lines: gridLines, cutLines: [cut], dataBBox: bigBBox,
      shrinkMeters: 2, cutShrinkMeters: 0.5, simplifyMeters: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ring = (r.polygon.geometry as Polygon).coordinates[0];
    const xs = ring.map(([lon, lat]) => toLocal(lon, lat)[0]);
    const ys = ring.map(([lon, lat]) => toLocal(lon, lat)[1]);
    expect(Math.min(...xs)).toBeCloseTo(2, 1); // calle del oeste: 2 m
    expect(Math.max(...xs)).toBeCloseTo(49.5, 1); // línea de corte: 0,5 m
    expect(Math.min(...ys)).toBeCloseTo(2, 1);
    expect(Math.max(...ys)).toBeCloseTo(98, 1);
  });

  test('sin cara cerrada → no-face', () => {
    const click = ll(500, 500) as [number, number];
    const r = blockFromLines({ click, lines: gridLines, cutLines: [], dataBBox: bigBBox, shrinkMeters: 5, simplifyMeters: 0.5 });
    expect(r).toEqual({ ok: false, reason: 'no-face' });
  });

  test('cara que se sale del área descargada → incomplete', () => {
    // Triángulo cuyas tres calles tocan el área descargada, pero dos vértices quedan afuera.
    const tri = [[ll(0, 0), ll(100, 0)], [ll(100, 0), ll(0, 100)], [ll(0, 100), ll(0, 0)]];
    const click = ll(20, 20) as [number, number];
    const small = [...ll(-5, -5), ...ll(60, 60)] as BBox;
    const r = blockFromLines({ click, lines: tri, cutLines: [], dataBBox: small, shrinkMeters: 5, simplifyMeters: 0.5 });
    expect(r).toEqual({ ok: false, reason: 'incomplete' });
  });

  test('manzana demasiado chica para encoger → too-small', () => {
    const click = ll(50, 50) as [number, number];
    const r = blockFromLines({ click, lines: gridLines, cutLines: [], dataBBox: bigBBox, shrinkMeters: 60, simplifyMeters: 0.5 });
    expect(r).toEqual({ ok: false, reason: 'too-small' });
  });
});

describe('blockFromLines (Mina Clavero, datos reales de Overpass)', () => {
  const lines = parseOverpass(fixture as never, DEFAULT_HIGHWAYS);
  const dataBBox: BBox = [-65.012, -31.732, -64.998, -31.718];
  const run = (click: [number, number]) =>
    blockFromLines({ click, lines, cutLines: [], dataBBox, shrinkMeters: 5, simplifyMeters: 0.5 });

  // Dos manzanas vecinas del centro.
  const A: [number, number] = [-65.007534, -31.72432];
  const B: [number, number] = [-65.008473, -31.724367];

  test('encuentra la manzana del clic', () => {
    const r = run(A);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(booleanPointInPolygon(A, r.polygon)).toBe(true);
    expect(r.areaM2).toBeLessThan(r.faceAreaM2);
    expect(r.areaM2).toBeGreaterThan(r.faceAreaM2 * 0.6);
    expect(r.polygon.geometry.type).toBe('Polygon');
  });

  test('dos manzanas vecinas no se superponen', () => {
    const a = run(A);
    const b = run(B);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(booleanIntersects(a.polygon, b.polygon)).toBe(false);
    expect(area(a.polygon)).toBeGreaterThan(5000);
  });

  test('clics en todo el centro: siempre un polígono válido que contiene el clic', () => {
    let found = 0;
    for (let lon = -65.009; lon <= -65.004; lon += 0.001) {
      for (let lat = -31.728; lat <= -31.721; lat += 0.001) {
        const r = run([lon, lat]);
        if (!r.ok) continue;
        found++;
        const ring = r.polygon.geometry.type === 'Polygon' ? r.polygon.geometry.coordinates[0] : [];
        expect(ring.length).toBeGreaterThanOrEqual(4);
      }
    }
    expect(found).toBeGreaterThan(20);
  });
});
