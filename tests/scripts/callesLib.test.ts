import { describe, expect, test } from 'vitest';
import {
  candidatos,
  nombreBase,
  nombreValido,
  normalizar,
  problemasDeZona,
  slug,
  zonasCercanas,
  type BBox,
  type ResultadoNominatim,
} from '../../scripts/callesLib';

const r = (o: Partial<ResultadoNominatim> & { geojson: ResultadoNominatim['geojson'] }): ResultadoNominatim => ({
  osm_type: 'relation',
  osm_id: Math.floor(Math.random() * 1e9),
  name: 'Salsacate',
  display_name: 'Salsacate, Departamento Pocho, Córdoba, Argentina',
  category: 'boundary',
  addresstype: 'village',
  boundingbox: ['-31.33', '-31.30', '-65.10', '-65.07'],
  ...o,
});
const poly = { type: 'Polygon' };

describe('nombres', () => {
  test('normalizar ignora tildes, mayúsculas y espacios de más', () => {
    expect(normalizar('  Villa  Cura BROCHERO ')).toBe('villa cura brochero');
    expect(normalizar('Córdoba')).toBe(normalizar('cordoba'));
  });
  test('slug', () => {
    expect(slug('Villa Cura Brochero')).toBe('villa-cura-brochero');
    expect(slug('San José de la Dormida')).toBe('san-jose-de-la-dormida');
  });
});

describe('candidatos', () => {
  test('mismo nombre, con límite, en la provincia pedida', () => {
    const lista = [
      r({ geojson: poly }),
      r({ geojson: poly, display_name: 'Salsacate, Entre Ríos, Argentina' }),
      r({ geojson: poly, name: 'Salsacate Viejo' }),
    ];
    expect(candidatos(lista, 'salsacate', 'Cordoba')).toHaveLength(1);
    expect(candidatos(lista, 'Salsacate')).toHaveLength(2);
  });

  test('descarta barrios, calles y zonas residenciales con el mismo nombre', () => {
    const lista = [
      r({ geojson: poly, addresstype: 'suburb' }),
      r({ geojson: { type: 'LineString' }, category: 'highway', addresstype: 'road' }),
      r({ geojson: poly, category: 'landuse', addresstype: 'residential' }),
    ];
    expect(candidatos(lista, 'Salsacate')).toHaveLength(0);
  });

  test('un pueblo que es solo un punto vale; si cae dentro de un límite, es el mismo lugar', () => {
    const punto = r({ osm_type: 'node', category: 'place', type: 'village', geojson: { type: 'Point', coordinates: [-65.08, -31.32] } });
    expect(candidatos([punto], 'Salsacate')).toEqual([punto]);
    const limite = r({ geojson: poly });
    expect(candidatos([punto, limite], 'Salsacate')).toEqual([limite]);
  });

  test('acepta «Municipio de X» como X (Pampa del Indio en OSM)', () => {
    const muni = r({ geojson: poly, name: 'Municipio de Pampa del Indio', display_name: 'Municipio de Pampa del Indio, Departamento Libertador General San Martín, Chaco, Argentina' });
    const barrio = r({ geojson: poly, name: 'Pampa del Indio', addresstype: 'city_district', display_name: 'Pampa del Indio, Municipio de Pampa del Indio, Chaco, Argentina' });
    expect(candidatos([muni, barrio], 'Pampa del Indio', 'Chaco')).toEqual([muni]);
    expect(nombreBase('Comuna de Las Rabonas')).toBe('las rabonas');
    expect(nombreBase('Pueblo Italiano')).toBe('pueblo italiano');
  });
});

describe('zonas', () => {
  const zonas: { id: string; bbox: BBox }[] = [{ id: 'traslasierra', bbox: [-65.045, -31.78, -64.98, -31.678] }];
  test('se suma a una zona a menos de 1 km', () => {
    // ~500 m al este del borde de la zona.
    expect(zonasCercanas(zonas, [-64.975, -31.75, -64.96, -31.74])).toHaveLength(1);
  });
  test('no se suma si está más lejos', () => {
    // Salsacate, ~40 km al norte.
    expect(zonasCercanas(zonas, [-65.1, -31.34, -65.06, -31.29])).toHaveLength(0);
  });
  test('validación: sin calles o más de 15 MB no se publica', () => {
    expect(problemasDeZona('x', 10, 1024)).toEqual([]);
    expect(problemasDeZona('x', 0, 1024)).toHaveLength(1);
    expect(problemasDeZona('x', 10, 16 * 1024 * 1024)).toHaveLength(1);
  });
});

describe('nombreValido', () => {
  test('acepta letras con tildes, espacios y guiones', () => {
    expect(nombreValido('Villa Cura Brochero')).toBe(true);
    expect(nombreValido('San José de la Dormida')).toBe(true);
    expect(nombreValido('Villa Ciudad Parque Los Reartes - 1a Sección'.replace(/[0-9]/g, ''))).toBe(true);
  });
  test('rechaza números, símbolos y nombres largos', () => {
    expect(nombreValido('')).toBe(false);
    expect(nombreValido('Salsacate; rm -rf')).toBe(false);
    expect(nombreValido('a'.repeat(61))).toBe(false);
    expect(nombreValido('Barrio 25')).toBe(false);
  });
});
