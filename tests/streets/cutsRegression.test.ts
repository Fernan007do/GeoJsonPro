import { describe, expect, test } from 'vitest';
import type { Position } from 'geojson';
import { labelPoint } from '../../src/geo/labels';
import fixture from '../fixtures/cortes-mina-clavero.json';
import type { BBox } from '../../src/geo/blockFromLines';
import { applyCuts, blockFromFaces, buildFaceSet, buildLineSet, computeFaces, findFace, ringAreaM2 } from '../../src/streets/faces';

/**
 * Regresión: proyecto real de Mina Clavero con líneas de corte que cierran
 * manzanas junto con calles sin salida, en lugares donde las calles solas no
 * forman ninguna cara. El recálculo incremental descartaba esas caras nuevas
 * («No encontré una manzana cerrada»).
 */
const { bbox, calles, cortes } = fixture as unknown as { bbox: BBox; calles: Position[][]; cortes: Position[][] };
const opts = { shrinkMeters: 2, cutShrinkMeters: 1, simplifyMeters: 0.5 };

describe('líneas de corte que cierran caras nuevas (Mina Clavero, proyecto real)', () => {
  const base = computeFaces(calles, bbox);
  const baseSet = buildFaceSet(base.faces);
  const partial = buildFaceSet(base.partial);
  const inc = applyCuts(baseSet, buildLineSet(calles), cortes, { zoneBBox: bbox });
  const full = computeFaces(calles, bbox, cortes);

  test('clics que antes daban «no encontré una manzana cerrada»', () => {
    const clicks: [number, number][] = [
      [-65.028472, -31.695729], // ~1,1 ha
      [-65.005703, -31.709311], // ~2,9 ha
      [-65.006024, -31.706448], // ~9,6 ha
    ];
    for (const click of clicks) {
      // Sin las líneas de corte no hay cara: es el lugar que cierran ellas.
      expect(findFace(baseSet, click), `clic ${click}`).toBeNull();
      const r = blockFromFaces(inc, partial, { click, ...opts });
      expect(r.ok, `clic ${click}`).toBe(true);
    }
  });

  test('el recálculo por sectores da las mismas caras que la zona completa', () => {
    const fullSet = buildFaceSet(full.faces);
    let checked = 0;
    for (const ring of full.faces) {
      if (ringAreaM2(ring) < 100) continue; // astillas del sobrepaso de las puntas
      // Un punto bien adentro; si cae en una isla, las dos versiones tienen que elegir la misma.
      const p = labelPoint({ type: 'Polygon', coordinates: [ring] });
      const want = ringAreaM2(full.faces[findFace(fullSet, p)!]);
      const i = findFace(inc.set, p);
      expect(i, `cara en ${p}`).not.toBeNull();
      expect(Math.abs(ringAreaM2(inc.set.faces[i!]) - want) / want, `cara en ${p}`).toBeLessThan(0.01);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  });
});
