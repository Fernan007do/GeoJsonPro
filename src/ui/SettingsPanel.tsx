import { useRef } from 'preact/hooks';
import { ImportError, parseReference } from '../io/geojson';
import { reapplyBlocks } from '../map/actions';
import { fitBBox } from '../map/mapView';
import { ALL_HIGHWAYS, DEFAULT_HIGHWAYS } from '../services/overpassParse';
import { busy, project, toast, updateSettings } from '../state/store';
import { snapMetersOf } from '../state/types';
import { bbox as turfBbox } from '@turf/turf';
import { EditableInput } from './EditableInput';
import { PublishLocality } from './PublishLocality';

const HIGHWAY_LABELS: Record<string, string> = {
  motorway: 'autopista',
  trunk: 'autovía / ruta troncal',
  primary: 'ruta primaria',
  secondary: 'ruta secundaria',
  tertiary: 'terciaria',
  motorway_link: 'enlace de autopista',
  trunk_link: 'enlace troncal',
  primary_link: 'enlace primaria',
  secondary_link: 'enlace secundaria',
  tertiary_link: 'enlace terciaria',
  unclassified: 'sin clasificar',
  residential: 'residencial',
  living_street: 'calle de convivencia',
  pedestrian: 'peatonal',
  track: 'camino de tierra (track)',
  service: 'de servicio / acceso',
  road: 'desconocida (road)',
  footway: 'senda peatonal',
  path: 'sendero',
  steps: 'escaleras',
  cycleway: 'ciclovía',
};

function num(e: Event, min: number, max: number): number | null {
  const v = parseFloat((e.currentTarget as HTMLInputElement).value.replace(',', '.'));
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null;
}

export function SettingsPanel() {
  const p = project.value;
  const s = p.settings;
  const refInput = useRef<HTMLInputElement>(null);

  const importRef = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const fc = parseReference(await file.text());
      project.value = { ...project.value, reference: fc, updatedAt: Date.now() };
      toast(`Capa de referencia cargada: ${fc.features.length} polígonos. Es solo visual: las manzanas se siguen dibujando en tu capa.`, 'ok', 6000);
      fitBBox(turfBbox(fc));
    } catch (err) {
      toast(err instanceof ImportError ? err.message : `No se pudo leer: ${(err as Error).message}`, 'error');
    }
  };

  const toggleHighway = (h: string, on: boolean) => {
    const set = new Set(s.highways);
    if (on) set.add(h);
    else set.delete(h);
    updateSettings({ highways: ALL_HIGHWAYS.filter((x) => set.has(x)) });
  };

  return (
    <div class="panel settings">
      <h4>Polígonos nuevos</h4>
      <label class="field">
        Claves predeterminadas
        <EditableInput
          value={s.defaultKeys.join(', ')}
          onCommit={(v) =>
            updateSettings({
              defaultKeys: v
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean),
            })
          }
        />
        <small>Separadas por coma. Se crean vacías en cada polígono nuevo.</small>
      </label>
      <label class="check">
        <input type="checkbox" checked={s.noOverlap} onChange={(e) => updateSettings({ noOverlap: (e.currentTarget as HTMLInputElement).checked })} />
        No superponer: recortar los polígonos nuevos contra los existentes
      </label>

      <h4>Herramienta Manzana</h4>
      <label class="field inline">
        Encoger desde el eje de la calle
        <input
          type="number"
          min="0"
          max="30"
          step="0.5"
          value={s.shrinkMeters}
          onChange={(e) => {
            const v = num(e, 0, 30);
            if (v !== null) updateSettings({ shrinkMeters: v });
          }}
        />
        m
      </label>
      <label class="field inline">
        Encoger desde las líneas de corte
        <input
          type="number"
          min="0"
          max="30"
          step="0.5"
          value={s.cutShrinkMeters}
          onChange={(e) => {
            const v = num(e, 0, 30);
            if (v !== null) updateSettings({ cutShrinkMeters: v });
          }}
        />
        m
      </label>
      <label class="field inline">
        Pegar puntas de líneas de corte a menos de
        <input
          type="number"
          min="0"
          max="50"
          step="1"
          value={snapMetersOf(s)}
          onChange={(e) => {
            const v = num(e, 0, 50);
            if (v !== null) updateSettings({ cutSnapMeters: v });
          }}
        />
        m
      </label>
      <small>Al dibujar, la punta se pega a la calle u otra línea de corte más cercana; al calcular, se prolonga hasta tocarla.</small>
      <button class="reapply" onClick={reapplyBlocks} disabled={!!busy.value}>
        Aplicar a todas las manzanas dibujadas
      </button>
      <small>
        Recalcula con estos valores las manzanas hechas con la herramienta Manzana (también toma las líneas de corte
        nuevas). Las dibujadas o editadas a mano no se tocan. Se deshace con Ctrl+Z.
      </small>
      <label class="field inline">
        Simplificar
        <input
          type="number"
          min="0"
          max="5"
          step="0.1"
          value={s.simplifyMeters}
          onChange={(e) => {
            const v = num(e, 0, 5);
            if (v !== null) updateSettings({ simplifyMeters: v });
          }}
        />
        m
      </label>
      <details>
        <summary>Tipos de calle que forman bordes ({s.highways.length})</summary>
        <div class="highways">
          {ALL_HIGHWAYS.map((h) => (
            <label key={h} class="check">
              <input type="checkbox" checked={s.highways.includes(h)} onChange={(e) => toggleHighway(h, (e.currentTarget as HTMLInputElement).checked)} />
              {HIGHWAY_LABELS[h] ?? h}
            </label>
          ))}
          <button class="link" onClick={() => updateSettings({ highways: [...DEFAULT_HIGHWAYS] })}>
            Restablecer
          </button>
        </div>
        <small>Ríos, arroyos, canales y vías del tren siempre cuentan como borde.</small>
      </details>

      <h4>Mapa</h4>
      <label class="check">
        <input
          type="checkbox"
          checked={s.showBlockLabels}
          onChange={(e) => updateSettings({ showBlockLabels: (e.currentTarget as HTMLInputElement).checked })}
        />
        Mostrar números de manzana
      </label>
      <label class="check">
        <input
          type="checkbox"
          checked={!!s.diagnostics}
          onChange={(e) => updateSettings({ diagnostics: (e.currentTarget as HTMLInputElement).checked })}
        />
        Modo diagnóstico
      </label>
      <small>
        Dibuja las caras que calcula la herramienta Manzana (violeta), los cruces de las líneas de corte (azul) y sus
        puntas: verde si se pegan, roja si quedan sueltas. Sirve para ver por qué una manzana no cierra.
      </small>

      <h4>Capa de referencia</h4>
      {p.reference ? (
        <>
        <label class="check">
          <input
            type="checkbox"
            checked={s.showReference !== false}
            onChange={(e) => updateSettings({ showReference: (e.currentTarget as HTMLInputElement).checked })}
          />
          Mostrar capa de referencia
        </label>
        <div class="row">
          <span>{p.reference.features.length} polígonos cargados</span>
          <button class="link" onClick={() => fitBBox(turfBbox(p.reference!))}>
            Ver
          </button>
          <button
            class="link danger"
            onClick={() => {
              project.value = { ...project.value, reference: null, updatedAt: Date.now() };
            }}
          >
            Quitar
          </button>
        </div>
        </>
      ) : (
        <>
          <button onClick={() => refInput.current?.click()}>Importar capa de manzanas (GeoJSON)…</button>
          <small>Por ejemplo, el catastro municipal. Es solo una guía visual: no se edita ni interviene al dibujar manzanas.</small>
        </>
      )}
      <input ref={refInput} type="file" accept=".geojson,.json" hidden onChange={importRef} />

      <h4>Tarjetas</h4>
      <label class="field">
        Localidad
        <EditableInput value={s.locality} placeholder="Ej.: Mina Clavero" onCommit={(v) => updateSettings({ locality: v })} />
      </label>

      <h4>Calles publicadas</h4>
      <PublishLocality />
    </div>
  );
}
