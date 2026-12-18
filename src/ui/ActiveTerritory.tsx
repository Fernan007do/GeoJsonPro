import { territoryColor } from '../geo/colors';
import { project, updateSettings } from '../state/store';

/**
 * Para dibujar rápido: cada polígono nuevo recibe este territorio y,
 * si está activado, el número de manzana siguiente.
 */
export function ActiveTerritory() {
  const s = project.value.settings;
  const t = s.activeTerritory.trim();
  return (
    <div class="active-territory" title="Cada polígono nuevo recibe este territorio">
      <span class="swatch" style={{ background: territoryColor(t) }} />
      <label>
        Nuevos en territorio
        <input
          value={s.activeTerritory}
          placeholder="—"
          size={5}
          onInput={(e) => updateSettings({ activeTerritory: (e.currentTarget as HTMLInputElement).value })}
        />
      </label>
      <label class="check" title="Completar 'manzana' con el número siguiente del territorio">
        <input
          type="checkbox"
          checked={s.autoNumber}
          disabled={!t}
          onChange={(e) => updateSettings({ autoNumber: (e.currentTarget as HTMLInputElement).checked })}
        />
        numerar manzanas
      </label>
    </div>
  );
}
