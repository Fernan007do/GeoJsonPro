import { STREET_COLORS } from '../streets/layer';
import { zones } from '../streets/zones';

/** Leyenda de la capa «Ver calles». */
export function StreetsLegend() {
  const n = zones.value.length;
  return (
    <div class="streets-legend">
      <div class="title">Calles por fuente</div>
      <div><span class="swatch-line" style={{ background: STREET_COLORS.osm }} /> OpenStreetMap</div>
      <div><span class="swatch-line thick" style={{ background: STREET_COLORS.overture }} /> Overture/TomTom (no está en OSM)</div>
      <div><span class="swatch-line thick" style={{ background: STREET_COLORS.sinTipo }} /> Overture/TomTom sin tipo: revisar</div>
      <div class="muted small">Tenues: tipos que no se usan para las manzanas (Ajustes).</div>
      {n === 0 && <div class="muted small">No hay calles locales en esta zona: usá «Descargar calles» (D).</div>}
    </div>
  );
}
