import { describe, expect, test } from 'vitest';
import { extendDangles, nodeLines } from '../../src/geo/noding';
import { polygonize, signedArea } from '../../src/geo/polygonize';
import type { XY } from '../../src/geo/localProjection';

describe('nodeLines', () => {
  test('corta dos líneas que se cruzan en 4 aristas', () => {
    const edges = nodeLines([
      [[0, 0], [10, 10]],
      [[0, 10], [10, 0]],
    ]);
    expect(edges).toHaveLength(4);
    expect(edges.flat().some((p) => Math.abs(p[0] - 5) < 1e-9 && Math.abs(p[1] - 5) < 1e-9)).toBe(true);
  });

  test('corta en T (extremo sobre el interior de otro segmento)', () => {
    const edges = nodeLines([
      [[0, 0], [10, 0]],
      [[5, 0], [5, 10]],
    ]);
    expect(edges).toHaveLength(3);
  });

  test('elimina aristas duplicadas y superpuestas', () => {
    const edges = nodeLines([
      [[0, 0], [10, 0]],
      [[10, 0], [0, 0]],
      [[2, 0], [6, 0]],
    ]);
    // 0-2, 2-6, 6-10
    expect(edges).toHaveLength(3);
  });

  test('respeta el filtro de segmentos', () => {
    const edges = nodeLines([[[0, 0], [10, 0], [20, 0]]], (a) => a[0] < 5);
    expect(edges).toHaveLength(1);
  });
});

describe('polygonize', () => {
  // Grilla de 3x3 líneas de 0 a 200 → 4 caras de 100x100.
  const grid: XY[][] = [];
  for (const v of [0, 100, 200]) {
    grid.push([[v, -20], [v, 220]]); // se pasan del borde: quedan colgantes
    grid.push([[-20, v], [220, v]]);
  }

  test('encuentra las 4 manzanas de una grilla y poda las colgantes', () => {
    const faces = polygonize(nodeLines(grid));
    expect(faces).toHaveLength(4);
    for (const f of faces) expect(signedArea(f)).toBeCloseTo(10000, 6);
  });

  test('una calle sin salida dentro de la manzana no cambia nada', () => {
    const faces = polygonize(nodeLines([...grid, [[0, 50], [40, 50]]]));
    expect(faces).toHaveLength(4);
  });

  test('anillos antihorarios y cerrados', () => {
    const faces = polygonize(nodeLines(grid));
    for (const f of faces) {
      expect(f[0]).toEqual(f[f.length - 1]);
      expect(signedArea(f)).toBeGreaterThan(0);
    }
  });
});

describe('extendDangles', () => {
  test('prolonga una línea de corte que queda corta hasta cruzar la calle', () => {
    const street: XY[] = [[0, 0], [100, 0]];
    const cut: XY[] = [[50, 8], [50, 60]];
    const [ext] = extendDangles([cut], [street], 12);
    expect(ext[0][1]).toBeLessThan(0); // cruzó y(=0)
    expect(ext[ext.length - 1]).toEqual([50, 60]); // el otro extremo no tenía nada cerca
  });

  test('no la prolonga si está lejos', () => {
    const [ext] = extendDangles([[[50, 30], [50, 60]]], [[[0, 0], [100, 0]]], 12);
    expect(ext).toHaveLength(2);
  });
});
