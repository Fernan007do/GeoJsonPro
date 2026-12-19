import { describe, expect, test } from 'vitest';
import type { Position } from 'geojson';
import fixture from '../fixtures/overpass-mina-clavero.json';
import { blockFromLines, type BBox } from '../../src/geo/blockFromLines';
import { makeLocalProjection } from '../../src/geo/localProjection';
import { DEFAULT_HIGHWAYS, parseOverpass } from '../../src/services/overpassParse';
import { applyCuts, blockFromFaces, buildFaceSet, buildLineSet, computeFaces } from '../../src/streets/faces';

const opts = { shrinkMeters: 2, cutShrinkMeters: 1, simplifyMeters: 0.5 };

function prepare(lines: Position[][], bbox: BBox, cuts: Position[][] = []) {
  const c = computeFaces(lines, bbox);
  const data = applyCuts(buildFaceSet(c.faces), buildLineSet(lines), cuts);
  const partial = buildFaceSet(c.partial);
  return (click: [number, number]) => blockFromFaces(data, partial, { click, ...opts });
}

describe('manzanas precalculadas = cálculo por clic (Mina Clavero, datos reales)', () => {
  const lines = parseOverpass(fixture as never, DEFAULT_HIGHWAYS);
  const bbox: BBox = [-65.012, -31.732, -64.998, -31.718];
  const old = (click: [number, number], cutLines: Position[][] = []) =>
    blockFromLines({ click, lines, cutLines, dataBBox: bbox, ...opts });

  const clicks: [number, number][] = [];
  for (let lon = -65.0105; lon <= -64.9995; lon += 0.0005)
    for (let lat = -31.7305; lat <= -31.7195; lat += 0.0005) clicks.push([lon, lat]);

  const compare = (fresh: ReturnType<typeof prepare>, cutLines: Position[][] = []) => {
    let ok = 0;
    for (const click of clicks) {
      const a = old(click, cutLines);
      const b = fresh(click);
      expect(b.ok, `clic ${click}`).toBe(a.ok);
      if (!a.ok || !b.ok) {
        if (!a.ok && !b.ok) expect(b.reason, `clic ${click}`).toBe(a.reason);
        continue;
      }
      ok++;
      expect(Math.abs(b.faceAreaM2 - a.faceAreaM2) / a.faceAreaM2, `clic ${click}`).toBeLessThan(1e-3);
      expect(Math.abs(b.areaM2 - a.areaM2) / a.areaM2, `clic ${click}`).toBeLessThan(5e-3);
    }
    return ok;
  };

  test('sin líneas de corte: mismas manzanas en cientos de clics', () => {
    expect(compare(prepare(lines, bbox))).toBeGreaterThan(200);
  }, 60_000);

  test('con líneas de corte (una que cruza y una entrada): mismas manzanas', () => {
    const cuts: Position[][] = [
      // Cruza la manzana del centro de norte a sur (sin llegar del todo a las calles).
      [[-65.00755, -31.72395], [-65.00752, -31.72475]],
      // Entrada desde una calle, que termina adentro.
      [[-65.00845, -31.72400], [-65.00848, -31.72430]],
    ];
    expect(compare(prepare(lines, bbox, cuts), cuts)).toBeGreaterThan(200);
  }, 60_000);
});

describe('líneas de corte sobre caras precalculadas (grilla sintética)', () => {
  const proj = makeLocalProjection(-65, -31.7);
  const ll = (x: number, y: number): Position => proj.toLonLat(x, y);
  const grid: Position[][] = [];
  for (const v of [-100, 0, 100, 200]) {
    grid.push([ll(v, -150), ll(v, 250)]);
    grid.push([ll(-150, v), ll(250, v)]);
  }
  const bbox = [...ll(-160, -160), ...ll(260, 260)] as BBox;

  test('una línea que parte de una calle sin salida divide la manzana', () => {
    const deadEnd = [ll(50, 0), ll(50, 40)]; // calle sin salida desde la calle sur
    const cut = [ll(50, 42), ll(50, 99)]; // del final de esa calle hasta la calle norte
    const block = prepare([...grid, deadEnd], bbox, [cut]);
    const r = block(ll(25, 50) as [number, number]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.faceAreaM2).toBeCloseTo(5000, -1);
    // Las demás manzanas no cambian.
    const other = block(ll(150, 150) as [number, number]);
    expect(other.ok && other.faceAreaM2).toBeCloseTo(10000, -1);
  });

  test('clic en una cara cortada por el borde de la zona → incomplete', () => {
    // Triángulo cuyas tres calles tocan la zona, pero con dos vértices afuera.
    const tri = [[ll(0, 0), ll(100, 0)], [ll(100, 0), ll(0, 100)], [ll(0, 100), ll(0, 0)]];
    const small = [...ll(-5, -5), ...ll(60, 60)] as BBox;
    const r = prepare(tri, small)(ll(20, 20) as [number, number]);
    expect(r).toEqual({ ok: false, reason: 'incomplete' });
  });

  test('fuera de las calles → no-face', () => {
    const r = prepare(grid, bbox)(ll(240, 240) as [number, number]);
    expect(r).toEqual({ ok: false, reason: 'no-face' });
  });
});
