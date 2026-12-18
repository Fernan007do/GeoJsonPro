import { describe, expect, test } from 'vitest';
import fixture from '../fixtures/overpass-mina-clavero.json';
import { buildOverpassQuery, cellQuery, DEFAULT_HIGHWAYS, linesInBBox, parseOverpass, TILE_DEG, tilesForBBox } from '../../src/services/overpassParse';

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
  test('tilesForBBox cubre el bbox con mosaicos alineados', () => {
    const tiles = tilesForBBox([-65.02, -31.735, -64.995, -31.705]);
    // lon: -65.02..-64.995 cruza el borde -65.01 → 2 columnas; lat cruza -31.71 → 2 filas
    expect(tiles.length).toBe(4);
    for (const t of tiles) expect(t.bbox[2] - t.bbox[0]).toBeCloseTo(TILE_DEG, 6);
    const union = [
      Math.min(...tiles.map((t) => t.bbox[0])),
      Math.min(...tiles.map((t) => t.bbox[1])),
      Math.max(...tiles.map((t) => t.bbox[2])),
      Math.max(...tiles.map((t) => t.bbox[3])),
    ];
    expect(union[0]).toBeLessThanOrEqual(-65.02);
    expect(union[1]).toBeLessThanOrEqual(-31.735);
    expect(union[2]).toBeGreaterThanOrEqual(-64.995);
    expect(union[3]).toBeGreaterThanOrEqual(-31.705);
  });

  test('linesInBBox filtra por bbox y quita duplicados entre mosaicos', () => {
    const a = [[0, 0], [1, 0]];
    const b = [[5, 5], [6, 5]];
    const r = linesInBBox([[a, b], [a.map((p) => [...p])]], [-0.5, -0.5, 2, 2]);
    expect(r).toEqual([a]);
  });

  test('el fixture real partido en dos mosaicos no pierde ni repite calles', () => {
    const lines = parseOverpass(fixture as never);
    const mid = -65.005;
    const left = lines.filter((l) => l.some((p) => p[0] <= mid));
    const right = lines.filter((l) => l.some((p) => p[0] >= mid));
    const merged = linesInBBox([left, right], [-65.012, -31.732, -64.998, -31.718]);
    expect(merged.length).toBe(lines.length);
  });
});
