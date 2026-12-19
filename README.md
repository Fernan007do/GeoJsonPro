# Territorios · editor de manzanas

Aplicación web para dibujar territorios de predicación sobre un mapa y exportarlos como
GeoJSON o KML. Funciona toda en el navegador, sin servidor ni cuentas.

## Uso

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # tests de geometría, importación/exportación y Overpass
npm run build   # genera dist/ para publicar
```

Al hacer push a `main`, el workflow `.github/workflows/deploy.yml` publica en GitHub Pages
(en el repo: Settings → Pages → Source: GitHub Actions).

## Herramientas

| Tecla | Herramienta |
|---|---|
| `M` | **Manzana**: clic dentro de una manzana → polígono que la contornea |
| `P` | **Polígono libre**, punto a punto |
| `L` | **Línea de corte**: calle o límite que falta en OpenStreetMap. Si cruza la manzana, la divide; si entra y termina adentro (una entrada, un pasillo), se recorta de la manzana |
| `V` | **Seleccionar / editar**: mover vértices y polígonos; `Shift`+clic para selección múltiple; `Shift`+arrastrar para seleccionar con un cuadro |
| `U` | **Unir** los seleccionados |
| `Espacio` | Mantenerla apretada y arrastrar: mover el mapa con cualquier herramienta, sin cortar lo que estás dibujando |
| `D` | **Descargar calles** de todo lo que se ve en el mapa |
| `Supr` | Borrar · `Ctrl+Z` / `Ctrl+Y` deshacer / rehacer · `Ctrl+S` exportar · `Ctrl+K` buscar |

Arriba a la izquierda del mapa, «Nuevos en territorio» asigna ese territorio a cada polígono
nuevo y numera las manzanas solas.

## Cómo funciona la herramienta Manzana

1. Pide a Overpass API las calles, vías del tren, ríos y arroyos de una celda de ~500 m
   alrededor del clic (con caché de 7 días en el navegador, varios servidores y reintentos).
2. Nodifica las líneas (incluidas las líneas de corte), arma las caras cerradas y toma la
   más chica que contiene el clic.
3. La encoge (2 m por defecto desde las calles y 1 m desde las líneas de corte; los dos se ajustan en Ajustes), y la simplifica. Si cambiás esos valores, «Aplicar a todas las manzanas dibujadas» recalcula las que ya hiciste (las dibujadas o editadas a mano no se tocan).
4. Si no encuentra una cara cerrada, amplía la búsqueda una vez; si tampoco, avisa.

Si hay una capa de referencia importada (Ajustes → Capa de referencia), el clic copia el
polígono de esa capa en lugar de calcularlo.

La lógica geométrica está en `src/geo/` como funciones puras, con tests en `tests/geo/`
que usan una respuesta real de Overpass de Mina Clavero (`tests/fixtures/`).

## Datos

- El trabajo se guarda solo en este navegador (IndexedDB). Para respaldo o para pasarlo a
  otra computadora, exportá el GeoJSON y volvé a importarlo.
- Mapa: © colaboradores de OpenStreetMap, teselas de OpenFreeMap. Búsqueda: Nominatim.
