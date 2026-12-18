# Guía de estilo: apps de mapas

Cómo replicar el estilo del editor de territorios en otra app con mapa. Los
valores salen de `src/styles.css` y `src/map/mapView.ts`.

## 1. La idea

- **El mapa es el protagonista.** La interfaz es blanca, gris claro y un solo
  color de acento. Nada compite con el mapa.
- **Una sola fuente, tamaños chicos.** Fuente del sistema a 14 px, títulos a
  15–17 px. Sin tipografías decorativas.
- **Bordes finos en vez de sombras.** Las sombras se reservan para lo que flota
  sobre el mapa (avisos, buscador, diálogos).
- **Un solo azul para "activo / principal".** Rojo solo para borrar, naranja
  para advertencias y verde para "listo".
- **Teclado primero.** Cada herramienta tiene su tecla, y se muestra con `<kbd>`
  al lado del nombre.
- **Mensajes en castellano llano.** Dicen qué pasó y qué hacer: "No encontré una
  manzana cerrada. Trazá una línea de corte (L) donde falta la calle".

## 2. Colores (variables CSS)

```css
:root {
  --bg: #f8f9fa;          /* fondo general */
  --panel: #ffffff;       /* barras y paneles */
  --border: #dee2e6;      /* todos los bordes */
  --text: #212529;        /* texto principal */
  --muted: #6c757d;       /* texto secundario, ayudas */
  --accent: #1971c2;      /* azul: activo, principal, foco */
  --accent-soft: #e7f1fb; /* fondo de lo activo/seleccionado */
  --danger: #c92a2a;      /* borrar */
  --radius: 6px;
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  font-size: 14px;
  color: var(--text);
}
```

| Uso | Color |
| --- | --- |
| Hover de botón | `#f1f3f5` |
| Hover del botón principal | `#1864ab` |
| Borde de botón peligroso | `#ffc9c9` |
| Separador de listas | `#f1f3f5` |
| Aviso "listo" | `#2f9e44` |
| Aviso "atención" | `#f08c00` |
| Línea a mano / línea de corte en el mapa | `#e8590c` |
| Sin categoría (gris) | `#8a8f98` |

La paleta es la de [Open Color](https://yeun.github.io/open-color/) (la misma
que usa Mantine). Si necesitás más tonos, sacalos de ahí y queda coherente.

## 3. Estructura de pantalla

```
┌──────────────────────── barra de herramientas (blanca, borde abajo) ─────────┐
│ [▦ Proyecto ▾] [herr. activas]  [acciones]       ···      [Importar][Exportar]│
├──────────────────────────────────────────────────────┬──────────────────────┤
│ ┌ control flotante ┐     ( ● ocupado… )               │ Pestaña │ Pest. │ … │
│ └──────────────────┘                                  │──────────────────────│
│                       MAPA                            │  panel lateral       │
│                                                       │  340 px, borde izq.  │
│  [escala]        [ ayuda de la herramienta ]   [+/−]  │                      │
└──────────────────────────────────────────────────────┴──────────────────────┘
  avisos abajo a la izquierda
```

```css
.layout   { display: flex; flex-direction: column; height: 100%; }
.toolbar  { display: flex; align-items: center; gap: 10px; padding: 6px 10px;
            border-bottom: 1px solid var(--border); background: var(--panel); flex-wrap: wrap; }
.toolbar .group  { display: flex; gap: 4px; align-items: center; }
.toolbar .spacer { flex: 1; }
.main     { flex: 1; display: flex; min-height: 0; }
.map-wrap { position: relative; flex: 1; min-width: 0; }
.map      { position: absolute; inset: 0; }
.sidebar  { width: 340px; border-left: 1px solid var(--border); background: var(--panel);
            display: flex; flex-direction: column; min-height: 0; }
```

Para que el mapa ocupe todo, `html, body, #app { margin: 0; height: 100%; }`, y
`min-height: 0` / `min-width: 0` en los contenedores flex.

## 4. Componentes

### Botones

```css
button { cursor: pointer; border: 1px solid var(--border); background: var(--panel);
         border-radius: var(--radius); padding: 5px 10px; line-height: 1.2; white-space: nowrap; }
button:hover:not(:disabled) { background: #f1f3f5; }
button:disabled { opacity: .45; cursor: default; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }  /* uno solo por pantalla */
button.danger  { color: var(--danger); border-color: #ffc9c9; }
button.link    { border: none; background: none; color: var(--accent); padding: 2px 4px; }
```

**Herramienta activa:** se marca con el fondo suave, no con el azul lleno.

```css
.tool.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
```

```html
<button class="tool active"><span class="icon">▦</span>Manzana<kbd>M</kbd></button>
```

Íconos: caracteres Unicode simples (`➤ ▦ ⬠ ┄ ⤓ ↶ ↷`), sin librería de íconos.

### Teclas

```css
kbd { font-family: ui-monospace, monospace; font-size: 11px; border: 1px solid var(--border);
      border-bottom-width: 2px; border-radius: 4px; padding: 0 4px; background: #f8f9fa; color: var(--muted); }
```

### Campos

```css
input, select { border: 1px solid var(--border); border-radius: var(--radius);
                padding: 5px 8px; background: #fff; min-width: 0; }
input:focus, select:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
button, input, select { font: inherit; color: inherit; }
```

- Los campos guardan al salir o con Enter, y Esc vuelve atrás. Así no hay
  botones de "Guardar".
- Para clave/valor, la clave va en negrita sobre `#f8f9fa`.

### Pestañas del panel

```css
.tabs { display: flex; border-bottom: 1px solid var(--border); }
.tabs button { flex: 1; border: none; border-radius: 0; padding: 10px 6px; border-bottom: 2px solid transparent; }
.tabs button.active { border-bottom-color: var(--accent); color: var(--accent); font-weight: 600; }
.badge { margin-left: 6px; background: var(--accent); color: #fff; border-radius: 10px; font-size: 11px; padding: 0 6px; }
```

### Títulos de sección

Van en mayúsculas chicas y grises (no en negrita grande):

```css
.panel { padding: 12px; }
.panel h4 { margin: 16px 0 6px; font-size: 12px; text-transform: uppercase;
            letter-spacing: .04em; color: var(--muted); }
small { font-size: 12px; color: var(--muted); }  /* ayudas debajo de cada opción */
```

### Listas con muestra de color

```css
.swatch { width: 14px; height: 14px; border-radius: 3px; border: 1px solid rgba(0,0,0,.15); }
ul.items button { width: 100%; display: flex; align-items: center; gap: 10px; border: none;
                  border-radius: 0; border-bottom: 1px solid #f1f3f5; padding: 8px 4px; text-align: left; }
.count { color: var(--muted); font-variant-numeric: tabular-nums; }
```

### Selector segmentado y chips

```css
.seg { display: flex; }
.seg button { flex: 1; border-radius: 0; }
.seg button:first-child { border-radius: var(--radius) 0 0 var(--radius); }
.seg button:last-child  { border-radius: 0 var(--radius) var(--radius) 0; border-left: none; }
.seg button.active { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }

.chip    { display: flex; align-items: center; gap: 6px; border: 1px solid var(--border);
           border-radius: 16px; padding: 3px 10px; cursor: pointer; user-select: none; }
.chip.on { background: var(--accent-soft); border-color: var(--accent); }
```

### Diálogos

```css
.modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.35); display: grid; place-items: center; z-index: 40; }
.modal { background: #fff; border-radius: 10px; width: min(480px, calc(100vw - 32px));
         max-height: calc(100vh - 64px); display: flex; flex-direction: column; box-shadow: 0 10px 40px rgba(0,0,0,.3); }
.modal-head h2 { margin: 0; font-size: 17px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
```

- Esc cierra el diálogo.
- Borrar pide confirmación en el mismo renglón ("¿Borrar? Sí / No"), no con
  `confirm()` del navegador.

### Avisos

Van abajo a la izquierda, blancos, con una franja de color a la izquierda. Se
cierran solos: los de info a los 3,5 s, las advertencias a los 10 s y los
errores a los 15 s. Con un clic también se cierran.

```css
.toasts { position: fixed; bottom: 16px; left: 16px; display: flex; flex-direction: column;
          gap: 8px; z-index: 50; max-width: 440px; }
.toast  { background: #fff; border: 1px solid var(--border); border-left: 4px solid var(--accent);
          border-radius: var(--radius); padding: 10px 12px; box-shadow: 0 4px 16px rgba(0,0,0,.15); cursor: pointer; }
.toast.ok    { border-left-color: #2f9e44; }
.toast.warn  { border-left-color: #f08c00; }
.toast.error { border-left-color: var(--danger); }
```

## 5. Cosas que flotan sobre el mapa

| Elemento | Dónde | Estilo |
| --- | --- | --- |
| Control rápido (ej. "Nuevos en territorio") | arriba a la izquierda | blanco 96 %, borde, `box-shadow: 0 1px 4px rgba(0,0,0,.12)` |
| "Ocupado…" con spinner | arriba al centro | píldora oscura `#212529`, texto blanco, `border-radius: 20px` |
| Ayuda de la herramienta activa | abajo al centro | `rgba(33,37,41,.82)`, blanco, 12,5 px, `pointer-events: none` |
| Zoom + / − | abajo a la derecha | `NavigationControl` sin brújula |
| Escala | abajo a la izquierda | `ScaleControl` métrica |
| Atribución OSM | abajo a la derecha | siempre visible, 11 px, sin compactar |

```css
.busy { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); background: #212529; color: #fff;
        border-radius: 20px; padding: 6px 14px; display: flex; align-items: center; gap: 8px;
        box-shadow: 0 2px 8px rgba(0,0,0,.25); }
.hint { position: absolute; bottom: 34px; left: 50%; transform: translateX(-50%); background: rgba(33,37,41,.82);
        color: #fff; border-radius: var(--radius); padding: 5px 12px; font-size: 12.5px;
        max-width: calc(100% - 220px); text-align: center; pointer-events: none; }
.spinner { width: 14px; height: 14px; border: 2px solid rgba(255,255,255,.35); border-top-color: #fff;
           border-radius: 50%; display: inline-block; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
```

## 6. El mapa base: OpenFreeMap "Liberty"

- **Qué es:** [OpenFreeMap](https://openfreemap.org) sirve mapas vectoriales con
  datos de OpenStreetMap.
- **Costo:** gratis, sin API key, sin registrarse y sin límite de uso.
- **Estilos disponibles:** `liberty` (el de esta app: claro, con colores
  suaves, ideal para dibujar encima), `bright` y `positron` (casi gris, para
  cuando los datos propios tienen que resaltar todavía más).
- **Licencia:** hay que mostrar siempre la atribución de OpenStreetMap.
  MapLibre la pone sola con `attributionControl`. No la ocultes.

```bash
npm install maplibre-gl
```

```ts
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Con Vite: el worker de MapLibre 5+ se carga así (además: vite.config → worker: { format: 'es' })
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
maplibregl.setWorkerUrl(workerUrl);

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [-65.01, -31.72], // [lon, lat]
  zoom: 15,
  attributionControl: { compact: false },
});
map.dragRotate.disable();                 // mapa siempre con el norte arriba
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
```

**Fuentes para textos propios.** El estilo Liberty trae `Noto Sans Regular` y
`Noto Sans Bold`. Usá esas en `text-font`: otra fuente no carga y el texto no
aparece.

**Buscador de direcciones.** [Nominatim](https://nominatim.org) es gratis, pero
su política exige buscar solo al apretar Enter (sin autocompletar), hacer como
máximo 1 pedido por segundo y guardar en caché lo ya buscado.

## 7. Estilo de los datos propios sobre el mapa

- **Relleno:** 32 % de opacidad, que sube a 55 % cuando está seleccionado. El
  mapa se sigue leyendo debajo.
- **Borde:** del mismo color, 1,6 px.
- **Selección:** un contorno negro `#111` de 3 px encima, no otro color.
- **Etiquetas:** con halo blanco, para que se lean sobre cualquier fondo.

```ts
map.addLayer({ id: 'polys-fill', type: 'fill', source: 'polys',
  paint: { 'fill-color': ['get', '_color'], 'fill-opacity': ['case', ['get', '_sel'], 0.55, 0.32] } });
map.addLayer({ id: 'polys-line', type: 'line', source: 'polys',
  paint: { 'line-color': ['get', '_color'], 'line-width': 1.6 } });
map.addLayer({ id: 'polys-sel', type: 'line', source: 'polys', filter: ['get', '_sel'],
  paint: { 'line-color': '#111', 'line-width': 3 } });

// Líneas auxiliares: naranja, punteadas
map.addLayer({ id: 'cuts-line', type: 'line', source: 'cuts',
  paint: { 'line-color': '#e8590c', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
// Truco: una copia invisible y ancha (14 px) de la línea, para que sea fácil hacerle clic
map.addLayer({ id: 'cuts-hit', type: 'line', source: 'cuts',
  paint: { 'line-color': '#000', 'line-width': 14, 'line-opacity': 0.01 } });

// Capa de referencia (solo lectura): gris, casi transparente, borde punteado
map.addLayer({ id: 'ref-fill', type: 'fill', source: 'ref', paint: { 'fill-color': '#495057', 'fill-opacity': 0.06 } });
map.addLayer({ id: 'ref-line', type: 'line', source: 'ref',
  paint: { 'line-color': '#495057', 'line-width': 1, 'line-dasharray': [3, 2], 'line-opacity': 0.8 } });

// Etiqueta grande del grupo, del color del grupo, con halo blanco y tamaño según el zoom
map.addLayer({ id: 'labels', type: 'symbol', source: 'labels',
  layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'],
            'text-size': ['interpolate', ['linear'], ['zoom'], 12, 12, 16, 20], 'text-allow-overlap': true },
  paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#fff', 'text-halo-width': 2.2 } });
```

Las etiquetas van en el "polo de inaccesibilidad" del polígono (librería
`polylabel`) y no en el centroide: así quedan siempre adentro, aunque el
polígono tenga forma de L.

### Colores automáticos por categoría

Cada valor (territorio, zona, barrio…) recibe siempre el mismo color, y los
números consecutivos quedan con colores bien distintos:

```ts
export function categoryColor(value: string): string {
  const v = value.trim();
  if (!v) return '#8a8f98';                                   // sin categoría: gris
  const n = /^\d+$/.test(v) ? parseInt(v, 10) : hash(v);      // FNV-1a para textos
  const hue = (n * 137.508) % 360;                            // ángulo áureo
  return hslToHex(hue, 72, n % 2 === 0 ? 45 : 38);            // alterna luminosidad
}
```

La implementación completa está en `src/geo/colors.ts`.

### Dibujo con Terra Draw

Mientras se dibuja, los colores siguen la misma lógica:

- **Polígono:** azul de acento, relleno al 20 %.
- **Línea:** naranja `#e8590c`, 3 px.
- **Vértices editables:** puntos blancos con borde negro.
- **Puntos intermedios (para agregar un vértice):** azules chiquitos con borde
  blanco.

## 8. Interacción

- **Teclas:** una letra por herramienta (V, M, P, L…), Esc para cancelar o
  volver a seleccionar, Supr para borrar.
- **Atajos de siempre:** Ctrl+Z / Ctrl+Y para deshacer y rehacer, Ctrl+S para
  exportar, Ctrl+K para buscar.
- **Barra espaciadora + arrastrar:** mueve el mapa sin salir de la herramienta.
  El código está en `bindSpacePan`, en `src/map/mapView.ts`.
- **Selección:** Shift+clic suma a la selección. Por eso el `boxZoom` del mapa
  va desactivado.
- **Cursor:** cruz en las herramientas de clic sobre el mapa, manito sobre lo
  que se puede seleccionar.
- **Guardado:** automático en el navegador (IndexedDB), medio segundo después
  del último cambio. No hay botón "Guardar".
- **Tareas que tardan:** muestran la píldora "Ocupado…" con el progreso
  ("parte 2 de 4…") y bloquean solo lo necesario.

## 9. Impresión

Para imprimir algo (tarjetas, planos):

- Se arma en un `#print-root` aparte.
- `@media print` oculta la app y muestra solo eso.
- El tamaño de hoja se fija con `@page { size: A5 landscape; margin: 6mm }`.
- Las medidas van en `mm`.
- El mapa se captura como imagen con `map.getCanvas().toDataURL()`. Para eso,
  ese mapa necesita `preserveDrawingBuffer: true`.
