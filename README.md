# Territorios · editor de manzanas

Aplicación web para dibujar territorios de predicación sobre un mapa y exportarlos como
GeoJSON o KML. Funciona toda en el navegador, sin cuentas. Lo único que corre en un servidor
es la función opcional para publicar localidades nuevas (ver más abajo).

## Uso

```bash
npm install
npm run dev     # http://localhost:5173
npm test        # tests de geometría, importación/exportación y Overpass
npm run build   # genera dist/ para publicar
```

La app está en **Netlify**, conectada al repo: cada push a `main` se publica solo.
`netlify.toml` dice cómo: corre `npm test && npm run build`, publica `dist/` y arma las
funciones de `netlify/functions/`. Para probar la función de publicar en tu máquina hace falta
`netlify dev` (con `npm run dev` solo, el botón «Publicar» avisa que no está disponible).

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
3. **Líneas de corte.** Se aplican encima, por sectores: el recuadro de cada línea más un
   margen proporcional a su largo, con las calles reales de ese sector. Parten caras
   existentes y también cierran caras nuevas donde las calles solas no cerraban (calles sin
   salida unidas con líneas de corte). Las puntas a menos de la tolerancia de enganche
   (Ajustes; 8 m en proyectos nuevos, 12 m en los anteriores) se pegan al dibujar y se
   prolongan hasta la calle al calcular. Si el clic no cae en ninguna cara, se recalcula la
   zona completa antes de dar el error. El modo diagnóstico (Ajustes) dibuja las caras,
   los cruces y las puntas sueltas.
4. **Clic.** Con un índice espacial (flatbush) toma la cara más chica que contiene el clic,
   la encoge (2 m por defecto desde las calles y 1 m desde las líneas de corte; los dos se
   ajustan en Ajustes) y la simplifica. Si cambiás esos valores, «Aplicar a todas las manzanas
   dibujadas» recalcula las que ya hiciste (las dibujadas o editadas a mano no se tocan).
5. **Último recurso.** Si no hay calles locales para esa zona, pide a Overpass las calles
   alrededor del clic (más lento; avisa que conviene usar «Descargar calles»).

La capa de referencia (Ajustes → Capa de referencia) es solo visual: se puede mostrar u
ocultar, pero no interviene al dibujar manzanas.

La lógica geométrica está en `src/geo/` y `src/streets/faces.ts` como funciones puras, con
tests en `tests/` que usan una respuesta real de Overpass de Mina Clavero (`tests/fixtures/`).

## Calles publicadas

Las calles publicadas están en `public/data/calles/`: un archivo por zona
(`<zona>.geojson`) y un índice (`index.json`) con el recuadro, las localidades y la fecha de
cada zona. Una zona puede tener varias localidades: una localidad nueva que se solapa o queda a
menos de 1 km de una zona existente se suma a esa zona (así las manzanas del límite cierran).

Cada zona combina:

- **OpenStreetMap** (Overpass): calles, vías del tren, ríos, arroyos y espejos de agua.
- **Overture Maps** (tema transportation, última versión del catálogo STAC, leída con
  DuckDB): solo se agregan los tramos que no salen de OSM (en Traslasierra, de TomTom) y que
  no repiten una calle de OSM.

Cada línea guarda su tipo (`highway=residential`, `railway=rail`, …), su fuente (`osm` u
`overture`) y el id de origen. Los tramos de Overture sin tipo (`highway=unknown`) y los de
servicio no se usan para las manzanas, pero se ven en la capa **Ver calles** (`C`) para
revisarlos a ojo.

Hay tres formas de publicar o actualizar calles. Las tres terminan en un commit a `main`, y
Netlify publica solo.

### 1. Desde la app (administradores)

Ajustes → **Publicar una localidad nueva**: localidad, provincia (Córdoba por defecto) y
contraseña de administrador → **Publicar**. Dispara el workflow (2) y muestra el enlace al
run en GitHub. Tarda unos 2 minutos, más 1 o 2 minutos de Netlify; «Ver si ya está» vuelve a
leer el `index.json`. Hace falta configurar una vez el token y la contraseña (ver
«Configurar la publicación desde la app»).

Para el resto de los usuarios no cambia nada: «Descargar calles» (`D`) baja las calles de lo
que se ve solo para su navegador.

### 2. Workflow de GitHub Actions («Publicar calles»)

En GitHub: pestaña **Actions** → **Publicar calles** → **Run workflow**, y elegí:

- **modo `localidad`**: escribí la localidad y la provincia;
- **modo `actualizar-todas`**: vuelve a bajar todas las zonas del `index.json` (por ejemplo,
  después de cargar muchas calles en OSM).

El workflow corre el script, valida que cada zona tenga calles y que ningún archivo pase de
15 MB, y hace commit a `main`. Si algo falla (localidad que no existe o con nombre repetido,
servidores caídos, archivo muy grande) termina en error con el motivo arriba del run y **no
commitea nada**. El informe con los conteos por fuente queda en el resumen del run.

### 3. A mano, con el script

```bash
npm run calles -- --localidad "Salsacate" --provincia "Córdoba"   # localidad nueva (o suma a una zona cercana)
npm run calles -- --todas                                         # vuelve a bajar todas las zonas
npm run calles -- traslasierra                                    # vuelve a bajar una zona
```

El script busca la localidad en OpenStreetMap (Nominatim, con User-Agent propio y un pedido
por segundo como máximo). Si hay varias con ese nombre, muestra las opciones y corta: indicá
la provincia. Si el pueblo no tiene el límite dibujado en OSM (es solo un punto, como
Salsacate), usa el recuadro que estima Nominatim alrededor del punto y lo avisa. Al terminar
muestra cuántas calles aportó cada fuente en cada localidad. Después hacé commit de
`public/data/calles/` y push.

### Actualizar calles

1. Cargá las calles que faltan en OpenStreetMap y esperá unos minutos a que lleguen a
   Overpass.
2. Corré `npm run calles -- traslasierra` (o el workflow, con la localidad o en modo
   `actualizar-todas`).
3. Revisá los conteos que muestra el script: las calles nuevas tienen que sumar en la
   localidad donde las cargaste.
4. Hacé commit de `public/data/calles/traslasierra.geojson` y `index.json` para que se
   publiquen (el workflow lo hace solo). Al abrir la app, ve que cambió la fecha del
   `index.json`, descarta las manzanas precalculadas viejas y las vuelve a calcular con las
   calles nuevas.

### Configurar la publicación desde la app

El botón de Ajustes llama a la función de Netlify `/api/publicar-localidad`
(`netlify/functions/publicar-localidad.mts`), que pide la contraseña, valida el nombre
(solo letras, espacios y guiones, hasta 60 caracteres) y dispara el workflow con la API de
GitHub. El token y la contraseña viven solo en Netlify: nunca en el código ni en el navegador.

**Crear el token de GitHub** (una vez):

1. En GitHub, tu foto → **Settings** → **Developer settings** → **Personal access tokens** →
   **Fine-grained tokens** → **Generate new token**.
2. **Token name**: por ejemplo `netlify-publicar-calles`. **Expiration**: la que prefieras
   (anotá la fecha: cuando venza, el botón va a avisar que el token no es válido).
3. **Resource owner**: tu usuario. **Repository access**: **Only select repositories** →
   `GeoJsonPro`.
4. **Permissions** → **Repository permissions** → **Actions**: **Read and write**. Nada más
   (GitHub agrega solo «Metadata: Read-only», que es obligatorio).
5. **Generate token** y copialo: GitHub lo muestra una sola vez.

**Cargar las variables en Netlify**:

1. En Netlify, el sitio → **Site configuration** → **Environment variables** → **Add a
   variable** → **Add a single variable**.
2. `GITHUB_TOKEN_ACTIONS` = el token. Marcá **Contains secret values** y que esté disponible
   al menos para **Functions**.
3. `ADMIN_PASSWORD` = la contraseña de administrador (larga; compartila solo con quien publique
   localidades). También **Contains secret values**.
4. **Deploys** → **Trigger deploy** → **Deploy site**, para que la función tome las variables.

Opcional: `GITHUB_REPO` (`dueño/repo`) si el repo cambia de nombre o de dueño.

El workflow hace el commit con el token propio de Actions (`permissions: contents: write`).
Si algún día protegés `main` para que no acepte pushes directos, hay que permitirle el push a
GitHub Actions o el workflow va a fallar en el último paso.

## Datos

- El trabajo se guarda solo en este navegador (IndexedDB). Para respaldo o para pasarlo a
  otra computadora, exportá el GeoJSON y volvé a importarlo.
- Mapa: © colaboradores de OpenStreetMap, teselas de OpenFreeMap. Búsqueda: Nominatim.
- Calles: © colaboradores de OpenStreetMap y Overture Maps Foundation (ODbL).
