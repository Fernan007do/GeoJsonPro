import type { Feature, FeatureCollection, LineString, MultiPolygon, Polygon, Position } from 'geojson';
import { territoryColor } from '../geo/colors';
import { compareTerritory } from '../geo/ops';
import { BLOCK_KEY, TERRITORY_KEY } from '../state/types';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** #rrggbb → aabbggrr (formato de color de KML). */
function kmlColor(hex: string, alpha: number): string {
  const a = Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0');
  return `${a}${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`;
}

function coords(ring: Position[]): string {
  return ring.map((p) => `${p[0]},${p[1]}`).join(' ');
}

function polygonXml(rings: Position[][]): string {
  const [outer, ...holes] = rings;
  return (
    `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(outer)}</coordinates></LinearRing></outerBoundaryIs>` +
    holes.map((h) => `<innerBoundaryIs><LinearRing><coordinates>${coords(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('') +
    `</Polygon>`
  );
}

function geometryXml(g: Polygon | MultiPolygon | LineString): string {
  if (g.type === 'Polygon') return polygonXml(g.coordinates);
  if (g.type === 'MultiPolygon') return `<MultiGeometry>${g.coordinates.map(polygonXml).join('')}</MultiGeometry>`;
  return `<LineString><tessellate>1</tessellate><coordinates>${coords(g.coordinates)}</coordinates></LineString>`;
}

function placemarkName(p: Record<string, string>): string {
  if (p.tipo === 'linea_de_corte') return 'Línea de corte';
  const t = p[TERRITORY_KEY];
  const m = p[BLOCK_KEY];
  if (p.tipo === 'territorio') return `Territorio ${t}`;
  if (t && m) return `Territorio ${t} – Manzana ${m}`;
  if (t) return `Territorio ${t}`;
  if (m) return `Manzana ${m}`;
  return p.name || 'Polígono';
}

/**
 * KML para Google My Maps / Google Earth: una carpeta por territorio, un
 * estilo de color por territorio y todas las propiedades como ExtendedData.
 */
export function toKML(fc: FeatureCollection<Polygon | MultiPolygon | LineString>, docName: string): string {
  const folders = new Map<string, Feature<Polygon | MultiPolygon | LineString>[]>();
  const styles = new Set<string>();
  for (const f of fc.features) {
    const p = (f.properties ?? {}) as Record<string, string>;
    const key = p.tipo === 'linea_de_corte' ? '\u0000corte' : (p[TERRITORY_KEY] ?? '').trim();
    if (!folders.has(key)) folders.set(key, []);
    folders.get(key)!.push(f);
  }

  const styleId = (t: string) => `t-${t.replace(/[^\w-]/g, '_') || 'sin'}`;
  let stylesXml = '';
  const addStyle = (id: string, color: string, fillAlpha: number) => {
    if (styles.has(id)) return;
    styles.add(id);
    stylesXml +=
      `<Style id="${id}"><LineStyle><color>${kmlColor(color, 1)}</color><width>2</width></LineStyle>` +
      `<PolyStyle><color>${kmlColor(color, fillAlpha)}</color></PolyStyle></Style>`;
  };

  const keys = [...folders.keys()].sort((a, b) => {
    if (a === '') return 1;
    if (b === '') return -1;
    return compareTerritory(a, b);
  });

  let body = '';
  for (const key of keys) {
    const isCut = key === '\u0000corte';
    const folderName = isCut ? 'Líneas de corte' : key ? `Territorio ${key}` : 'Sin territorio';
    let marks = '';
    for (const f of folders.get(key)!) {
      const p = (f.properties ?? {}) as Record<string, string>;
      const sid = isCut ? 'corte' : styleId(key);
      if (isCut) addStyle('corte', '#e8590c', 0);
      else addStyle(sid, territoryColor(key), p.tipo === 'territorio' ? 0.15 : 0.4);
      const data = Object.entries(p)
        .filter(([k]) => !['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity'].includes(k))
        .map(([k, v]) => `<Data name="${esc(k)}"><value>${esc(v)}</value></Data>`)
        .join('');
      marks +=
        `<Placemark><name>${esc(placemarkName(p))}</name><styleUrl>#${sid}</styleUrl>` +
        `<ExtendedData>${data}</ExtendedData>${geometryXml(f.geometry)}</Placemark>`;
    }
    body += `<Folder><name>${esc(folderName)}</name>${marks}</Folder>`;
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(docName)}</name>` +
    stylesXml +
    body +
    `</Document></kml>\n`
  );
}
