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
| `D` | **Descargar calles** de todo lo que se ve en el mapa (para zonas sin calles publicadas) |
| `C` | **Ver calles**: muestra las calles locales coloreadas por fuente |
| `Supr` | Borrar · `Ctrl+Z` / `Ctrl+Y` deshacer / rehacer · `Ctrl+S` exportar · `Ctrl+K` buscar |

Arriba a la izquierda del mapa, «Nuevos en territorio» asigna ese territorio a cada polígono
nuevo y numera las manzanas solas.

## Cómo funciona la herramienta Manzana

1. **Calles locales.** Busca una zona con calles guardadas que cubra el clic:
   - las **publicadas** con la app (`public/data/calles/`, generadas con `npm run calles`);
   - las bajadas en este navegador con **Descargar calles** (`D`), que pide a Overpass
     una sola vez todo lo que se ve en el mapa.
2. **Manzanas precalculadas.** La primera vez que se usa una zona, nodifica todas sus calles,
   vías del tren, ríos y arroyos, y arma todas las caras cerradas (en un Web Worker). El
   resultado se guarda en el navegador (IndexedDB) y se recalcula solo si cambian las calles
   (la fecha del `index.json` o una descarga nueva) o los tipos de calle elegidos en Ajustes.
3. **Líneas de corte.** Se aplican encima: se recalculan solo las caras que toca cada línea,
   con las calles reales de ese sector.
4. **Clic.** Con un índice espacial (flatbush) toma la cara más chica que contiene el clic,
   la encoge (2 m por defecto desde las calles y 1 m desde las líneas de corte; los dos se
   ajustan en Ajustes) y la simplifica. Si cambiás esos valores, «Aplicar a todas las manzanas
   dibujadas» recalcula las que ya hiciste (las dibujadas o editadas a mano no se tocan).
5. **Último recurso.** Si no hay calles locales para esa zona, pide a Overpass las calles
   alrededor del clic (más lento; avisa que conviene usar «Descargar calles»).

Si hay una capa de referencia importada (Ajustes → Capa de referencia), el clic copia el
polígono de esa capa en lugar de calcularlo.

La lógica geométrica está en `src/geo/` y `src/streets/faces.ts` como funciones puras, con
tests en `tests/` que usan una respuesta real de Overpass de Mina Clavero (`tests/fixtures/`).

## Calles publicadas

`npm run calles -- <zona> --bbox=oeste,sur,este,norte --localidades="Localidad A;Localidad B"`
baja una vez las vías de la zona y las guarda en `public/data/calles/<zona>.geojson`, con su
entrada en `public/data/calles/index.json` (bbox, localidades y fecha). Combina:

- **OpenStreetMap** (Overpass): calles, vías del tren, ríos, arroyos y espejos de agua.
- **Overture Maps** (tema transportation, última versión del catálogo STAC, leída con
  DuckDB): solo se agregan los tramos que no salen de OSM (en Traslasierra, de TomTom) y que
  no repiten una calle de OSM.

Cada línea guarda su tipo (`highway=residential`, `railway=rail`, …), su fuente (`osm` u
`overture`) y el id de origen. El script muestra cuántas calles aportó cada fuente en cada
localidad. Los tramos de Overture sin tipo (`highway=unknown`) y los de servicio no se usan
para las manzanas, pero se ven en la capa **Ver calles** (`C`) para revisarlos a ojo.

### Actualizar calles

1. Cargá las calles que faltan en OpenStreetMap y esperá unos minutos a que lleguen a
   Overpass.
2. Corré `npm run calles -- traslasierra` (para una zona que ya está en `index.json` no hace
   falta repetir el bbox ni las localidades).
3. Revisá los conteos que muestra el script: las calles nuevas tienen que sumar en la
   localidad donde las cargaste.
4. Hacé commit de `public/data/calles/traslasierra.geojson` y `index.json` para que se
   publiquen. Al abrir la app, ve que cambió la fecha del `index.json`, descarta las manzanas
   precalculadas viejas y las vuelve a calcular con las calles nuevas.

## Datos

- El trabajo se guarda solo en este navegador (IndexedDB). Para respaldo o para pasarlo a
  otra computadora, exportá el GeoJSON y volvé a importarlo.
- Mapa: © colaboradores de OpenStreetMap, teselas de OpenFreeMap. Búsqueda: Nominatim.
- Calles: © colaboradores de OpenStreetMap y Overture Maps Foundation (ODbL).
