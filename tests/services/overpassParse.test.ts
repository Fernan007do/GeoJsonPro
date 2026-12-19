import { describe, expect, test } from 'vitest';
import fixture from '../fixtures/overpass-mina-clavero.json';
import { buildOverpassQuery, cellQuery, DEFAULT_HIGHWAYS, parseOverpass, parseOverpassTyped, usesLine } from '../../src/services/overpassParse';

describe('Overpass', () => {
  test('la consulta incluye calles, ríos y vías y usa (sur,oeste,norte,este)', () => {
    const q = buildOverpassQuery([-65.01, -31.73, -65.0, -31.72], ['residential', 'track']);
    expect(q).toContain('way["highway"~"^(residential|track)$"](-31.73,-65.01,-31.72,-65)');
    expect(q).toContain('waterway');
    expect(q).toContain('railway');
    expect(q).toContain('out geom');
  });

  test('parsea el fixture real y filtra por tipo de calle', () => {
    const all = parseOverpass(fixture as never);
    const filtered = parseOverpass(fixture as never, DEFAULT_HIGHWAYS);
    expect(all.length).toBeGreaterThan(250);
    expect(filtered.length).toBeLessThan(all.length); // saca service/footway
    expect(filtered.every((l) => l.length >= 2)).toBe(true);
  });

  test('parte las geometrías con huecos (null)', () => {
    const lines = parseOverpass({
      elements: [{ type: 'way', geometry: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }, null, { lat: 3, lon: 3 }, { lat: 4, lon: 4 }] }],
    });
    expect(lines).toHaveLength(2);
  });

  test('clics cercanos comparten celda; el recuadro cubre el margen', () => {
    const a = cellQuery(-65.0071, -31.7241, 0.003);
    const b = cellQuery(-65.0079, -31.7249, 0.003);
    expect(a.key).toBe(b.key);
    const [w, s, e, n] = a.bbox;
    expect(-65.0071 - w).toBeGreaterThanOrEqual(0.003);
    expect(e - -65.0071).toBeGreaterThanOrEqual(0.003);
    expect(-31.7241 - s).toBeGreaterThanOrEqual(0.003);
    expect(n - -31.7241).toBeGreaterThanOrEqual(0.003);
  });
});

describe('mosaicos de «Descargar calles»', () => {
  test('guarda el tipo de cada vía', () => {
    const typed = parseOverpassTyped(fixture as never);
    expect(typed.length).toBe(parseOverpass(fixture as never).length);
    expect(typed.some((l) => l.tipo === 'highway=residential')).toBe(true);
    expect(typed.some((l) => l.tipo.startsWith('waterway='))).toBe(true);
  });

  test('usesLine: calles según la lista; tren y agua siempre; Overture sin tipo nunca', () => {
    const hw = new Set(DEFAULT_HIGHWAYS);
    expect(usesLine('highway=residential', hw)).toBe(true);
    expect(usesLine('highway=service', hw)).toBe(false);
    expect(usesLine('highway=unknown', hw)).toBe(false);
    expect(usesLine('railway=rail', hw)).toBe(true);
    expect(usesLine('waterway=river', hw)).toBe(true);
  });
});
