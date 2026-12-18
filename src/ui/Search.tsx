import { useEffect, useRef, useState } from 'preact/hooks';
import * as maplibregl from 'maplibre-gl';
import { fitBBox, getMap } from '../map/mapView';
import { searchPlaces, type Place } from '../services/nominatim';
import { searchFocus } from './App';

let marker: maplibregl.Marker | null = null;

/** Buscador de direcciones (Nominatim). Busca al apretar Enter, como pide su política de uso. */
export function Search() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Place[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const lastQuery = useRef('');

  useEffect(() => {
    if (searchFocus.value > 0) inputRef.current?.focus();
  }, [searchFocus.value]);

  const run = async () => {
    const query = q.trim();
    // Ignorar Enter repetidos con la misma búsqueda (evita pedidos de más).
    if (query.length < 3 || loading || (query === lastQuery.current && results)) return;
    lastQuery.current = query;
    setLoading(true);
    setError('');
    try {
      const b = getMap()?.getBounds();
      const r = await searchPlaces(query, b ? [b.getWest(), b.getNorth(), b.getEast(), b.getSouth()] : undefined);
      setResults(r);
      if (r.length === 1) go(r[0]);
    } catch (e) {
      setError((e as Error).message);
      setResults(null);
    } finally {
      setLoading(false);
    }
  };

  const go = (p: Place) => {
    const map = getMap();
    if (!map) return;
    if (p.bbox && p.bbox[2] - p.bbox[0] > 0.002) fitBBox(p.bbox, 17);
    else map.flyTo({ center: [p.lon, p.lat], zoom: 17 });
    marker?.remove();
    marker = new maplibregl.Marker({ color: '#e03131' }).setLngLat([p.lon, p.lat]).addTo(map);
    setResults(null);
  };

  return (
    <div class="search">
      <input
        ref={inputRef}
        value={q}
        placeholder="Buscar dirección… (Enter)"
        title="Buscar dirección o lugar (Ctrl+K)"
        onInput={(e) => {
          setQ((e.currentTarget as HTMLInputElement).value);
          lastQuery.current = '';
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void run();
          if (e.key === 'Escape') {
            setResults(null);
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      {loading && <span class="spinner small" />}
      {(results || error) && (
        <ul class="search-results">
          {error && <li class="muted">{error}</li>}
          {results?.length === 0 && <li class="muted">Sin resultados.</li>}
          {results?.map((p) => (
            <li key={`${p.lat},${p.lon}`}>
              <button onClick={() => go(p)}>{p.name}</button>
            </li>
          ))}
          <li class="attr-small">Búsqueda: © OpenStreetMap · Nominatim</li>
        </ul>
      )}
    </div>
  );
}
