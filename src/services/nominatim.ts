/**
 * Buscador de direcciones con Nominatim, respetando su política de uso:
 * como máximo 1 pedido por segundo, sin autocompletado mientras se escribe
 * (se busca al apretar Enter) y con caché de resultados.
 */
export interface Place {
  name: string;
  lon: number;
  lat: number;
  bbox?: [number, number, number, number];
}

const cache = new Map<string, Place[]>();
let lastRequest = 0;

export async function searchPlaces(q: string, viewbox?: [number, number, number, number]): Promise<Place[]> {
  const query = q.trim();
  if (query.length < 3) return [];
  const ck = query.toLowerCase();
  if (cache.has(ck)) return cache.get(ck)!;

  const wait = lastRequest + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();

  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    limit: '6',
    'accept-language': 'es',
  });
  if (viewbox) params.set('viewbox', viewbox.join(','));
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
  if (!res.ok) throw new Error(res.status === 429 ? 'Demasiadas búsquedas seguidas; esperá unos segundos.' : 'El buscador no respondió.');
  const data = (await res.json()) as {
    display_name: string;
    lat: string;
    lon: string;
    boundingbox?: [string, string, string, string];
  }[];
  const places = data.map((d) => ({
    name: d.display_name,
    lat: parseFloat(d.lat),
    lon: parseFloat(d.lon),
    bbox: d.boundingbox
      ? ([+d.boundingbox[2], +d.boundingbox[0], +d.boundingbox[3], +d.boundingbox[1]] as [number, number, number, number])
      : undefined,
  }));
  cache.set(ck, places);
  return places;
}
