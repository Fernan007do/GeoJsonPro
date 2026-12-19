import { describe, expect, it } from 'vitest';
import { clipLineToBBox, lengthMeters, midpoint, overlapsReference, roundLine } from '../../src/geo/dedupeLines';

// ~1e-5° ≈ 1 m en latitud cerca de Mina Clavero.
const lat = -31.72;
const lon = -65.0;
const line = (dy: number, x0 = 0, x1 = 0.001): number[][] => [
  [lon + x0, lat + dy],
  [lon + x1, lat + dy],
];

describe('overlapsReference', () => {
  const ref = [line(0)];

  it('descarta una línea casi superpuesta (a 3 m)', () => {
    expect(overlapsReference([line(0.00003)], ref)).toEqual([true]);
  });

  it('conserva una línea paralela a 30 m', () => {
    expect(overlapsReference([line(0.0003)], ref)).toEqual([false]);
  });

  it('conserva una línea que solo comparte una parte con la referencia', () => {
    // Referencia de ~95 m; candidata de ~380 m que la contiene.
    expect(overlapsReference([line(0, 0, 0.004)], ref)).toEqual([false]);
  });

  it('sin referencias no descarta nada', () => {
    expect(overlapsReference([line(0)], [])).toEqual([false]);
  });
});

describe('clipLineToBBox', () => {
  it('recorta y conserva un vértice de afuera en cada borde', () => {
    const l = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]];
    expect(clipLineToBBox(l, [1.5, -1, 2.5, 1])).toEqual([[[1, 0], [2, 0], [3, 0]]]);
  });

  it('conserva un segmento que cruza el recuadro sin vértices adentro', () => {
    expect(clipLineToBBox([[0, 0], [10, 0]], [4, -1, 5, 1])).toEqual([[[0, 0], [10, 0]]]);
  });

  it('parte la línea si sale y vuelve a entrar', () => {
    const l = [[0, 0], [1, 0], [2, 5], [2.5, 5], [3, 5], [4, 0], [5, 0]];
    expect(clipLineToBBox(l, [-1, -1, 6, 1])).toHaveLength(2);
  });
});

describe('roundLine / lengthMeters / midpoint', () => {
  it('redondea a 6 decimales y quita repetidos', () => {
    expect(roundLine([[1.00000001, 2], [1.00000004, 2], [1.0000021, 2]])).toEqual([[1, 2], [1.000002, 2]]);
  });

  it('mide y encuentra la mitad', () => {
    const l = [[lon, lat], [lon, lat + 0.001]];
    expect(lengthMeters(l)).toBeCloseTo(111.32, 1);
    expect(midpoint(l)[1]).toBeCloseTo(lat + 0.0005, 9);
  });
});
