import { describe, expect, test } from 'vitest';
import { streetTooltip } from '../../src/streets/layer';

describe('cartel de la capa «Ver calles»', () => {
  test('Overture sin tipo pide revisar', () => {
    expect(streetTooltip({ clase: 'sinTipo', tipo: 'highway=unknown', uso: false, zona: 'x' })).toBe(
      'Overture/TomTom sin tipo: revisar · no se usa para las manzanas',
    );
  });
  test('OSM usada para manzanas', () => {
    expect(streetTooltip({ clase: 'osm', tipo: 'highway=residential', uso: true, zona: 'x' })).toBe('OpenStreetMap: highway = residential');
  });
});
