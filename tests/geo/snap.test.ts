import { describe, expect, test } from 'vitest';
import type { Position } from 'geojson';
import { makeLocalProjection } from '../../src/geo/localProjection';
import { cutDiagnostics, snapCutEnds } from '../../src/geo/snap';

const proj = makeLocalProjection(-65, -31.7);
const ll = (x: number, y: number): Position => proj.toLonLat(x, y);
const xy = (p: Position) => proj.toXY(p[0], p[1]);

// Dos calles horizontales, a y=0 y y=100.
const streets = [
  [ll(-50, 0), ll(150, 0)],
  [ll(-50, 100), ll(150, 100)],
];

describe('pegar puntas de líneas de corte', () => {
  test('a menos de la tolerancia se pegan sobre la calle; más lejos quedan sueltas', () => {
    const { line, ends } = snapCutEnds([ll(50, 5), ll(50, 88)], streets, 8);
    expect(ends).toEqual(['pegada', 'suelta']);
    expect(xy(line[0])[1]).toBeCloseTo(0, 1);
    expect(xy(line[1])[1]).toBeCloseTo(88, 1);
  });

  test('también se pegan a otra línea de corte', () => {
    const other = [ll(0, 50), ll(100, 50)];
    const { line, ends } = snapCutEnds([ll(50, 3), ll(50, 46)], [...streets, other], 8);
    expect(ends).toEqual(['pegada', 'pegada']);
    expect(xy(line[1])[1]).toBeCloseTo(50, 1);
  });
});

describe('diagnóstico de líneas de corte', () => {
  test('marca puntas pegadas, sueltas y los cruces con calles y otras líneas', () => {
    const cruza = [ll(50, -5), ll(50, 105)]; // cruza las dos calles
    const suelta = [ll(20, 60), ll(80, 60)]; // cruza `cruza`, puntas lejos de todo
    const d = cutDiagnostics([cruza, suelta], streets, 8);
    expect(d.pegadas).toHaveLength(2);
    expect(d.sueltas).toHaveLength(2);
    // cruza×2 calles + cruza×suelta (desde cada línea)
    expect(d.nodos.length).toBe(4);
  });
});
