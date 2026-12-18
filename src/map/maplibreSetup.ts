import { setWorkerUrl } from 'maplibre-gl';
// MapLibre 6 carga su worker por URL relativa al módulo, que se rompe cuando
// Vite empaqueta la librería. Empaquetamos el worker aparte y le pasamos la URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);
