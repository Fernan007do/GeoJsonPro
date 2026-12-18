import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { compareTerritory } from '../geo/ops';
import { territoryColor } from '../geo/colors';
import { buildExport, DEFAULT_EXPORT, downloadText, safeFilename, type ExportMode, type ExportOptions } from '../io/geojson';
import { toKML } from '../io/kml';
import { CARD_SIZES, printCards } from '../print/cards';
import {
  createProject,
  deleteProject,
  duplicateProject,
  openProject,
  project,
  projectList,
  renameProject,
  toast,
  updateSettings,
} from '../state/store';
import { TERRITORY_KEY, type CardSize } from '../state/types';
import { dialog } from './App';
import { EditableInput } from './EditableInput';

function Modal({ title, children, wide }: { title: string; children: ComponentChildren; wide?: boolean }) {
  return (
    <div class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && (dialog.value = null)}>
      <div class={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div class="modal-head">
          <h2>{title}</h2>
          <button class="icon-btn" onClick={() => (dialog.value = null)} title="Cerrar (Esc)">
            ×
          </button>
        </div>
        <div class="modal-body">{children}</div>
      </div>
    </div>
  );
}

// ---------------- Exportar ----------------

let lastExport: ExportOptions & { format: 'geojson' | 'kml' } = { ...DEFAULT_EXPORT, format: 'geojson' };

export function ExportDialog() {
  const [o, setO] = useState(lastExport);
  const set = (c: Partial<typeof o>) => {
    const n = { ...o, ...c };
    lastExport = n;
    setO(n);
  };
  const p = project.value;
  const nTerr = new Set(p.features.map((f) => (f.properties[TERRITORY_KEY] ?? '').trim()).filter(Boolean)).size;
  const fc = () => buildExport(p.features, p.cutLines, o);

  const download = () => {
    const data = fc();
    if (data.features.length === 0) {
      toast(o.mode === 'territories' ? 'No hay polígonos con territorio asignado.' : 'No hay nada para exportar.', 'warn');
      return;
    }
    const base = safeFilename(p.name);
    if (o.format === 'kml') downloadText(`${base}.kml`, toKML(data, p.name), 'application/vnd.google-earth.kml+xml');
    else downloadText(`${base}.geojson`, JSON.stringify(data, null, 1), 'application/geo+json');
    toast(`Exportados ${data.features.length} elementos.`, 'ok');
    dialog.value = null;
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(fc()));
      toast('GeoJSON copiado: podés pegarlo en geojson.io.', 'ok');
    } catch {
      toast('El navegador no permitió copiar al portapapeles.', 'error');
    }
  };

  const modes: { id: ExportMode; label: string; desc: string }[] = [
    { id: 'blocks', label: 'Manzanas individuales', desc: `${p.features.length} polígonos con todas sus propiedades` },
    { id: 'territories', label: 'Territorios unidos', desc: `${nTerr} polígonos, uno por territorio` },
    { id: 'both', label: 'Ambos', desc: 'Manzanas y territorios, con la propiedad "tipo" para distinguirlos' },
  ];

  return (
    <Modal title="Exportar">
      <div class="seg">
        <button class={o.format === 'geojson' ? 'active' : ''} onClick={() => set({ format: 'geojson' })}>
          GeoJSON
        </button>
        <button class={o.format === 'kml' ? 'active' : ''} onClick={() => set({ format: 'kml' })}>
          KML (Google My Maps / Earth)
        </button>
      </div>
      <fieldset>
        <legend>Qué exportar</legend>
        {modes.map((m) => (
          <label key={m.id} class="radio">
            <input type="radio" name="mode" checked={o.mode === m.id} onChange={() => set({ mode: m.id })} />
            <span>
              <b>{m.label}</b>
              <small>{m.desc}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {o.mode !== 'blocks' && (
        <label class="check">
          <input
            type="checkbox"
            checked={o.territoryCloseGap > 0}
            onChange={(e) => set({ territoryCloseGap: e.currentTarget.checked ? 12 : 0 })}
          />
          Territorios con contorno continuo (incluye las calles entre manzanas)
        </label>
      )}
      <label class="check">
        <input type="checkbox" checked={o.includeCutLines} onChange={(e) => set({ includeCutLines: e.currentTarget.checked })} />
        Incluir líneas de corte ({p.cutLines.length})
      </label>
      {o.format === 'geojson' && (
        <label class="check">
          <input type="checkbox" checked={o.includeStyle} onChange={(e) => set({ includeStyle: e.currentTarget.checked })} />
          Incluir colores (propiedades fill/stroke que muestra geojson.io)
        </label>
      )}
      <div class="modal-actions">
        {o.format === 'geojson' && <button onClick={copy}>Copiar al portapapeles</button>}
        <button class="primary" onClick={download}>
          Descargar .{o.format === 'kml' ? 'kml' : 'geojson'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------- Tarjetas ----------------

export function PrintDialog() {
  const p = project.value;
  const territories = [...new Set(p.features.map((f) => (f.properties[TERRITORY_KEY] ?? '').trim()).filter(Boolean))].sort(
    compareTerritory,
  );
  const [chosen, setChosen] = useState<Set<string>>(new Set(territories));
  const [progress, setProgress] = useState('');
  const s = p.settings;

  if (territories.length === 0) {
    return (
      <Modal title="Tarjetas de territorio">
        <p>Primero asigná la propiedad «territorio» a tus polígonos.</p>
      </Modal>
    );
  }

  const toggle = (t: string) => {
    const n = new Set(chosen);
    if (n.has(t)) n.delete(t);
    else n.add(t);
    setChosen(n);
  };

  const go = async () => {
    const list = territories.filter((t) => chosen.has(t));
    if (list.length === 0) return;
    try {
      await printCards(list, setProgress);
      dialog.value = null;
    } catch (e) {
      toast(`No se pudieron generar las tarjetas: ${(e as Error).message}`, 'error');
      setProgress('');
    }
  };

  return (
    <Modal title="Tarjetas de territorio" wide>
      <div class="row">
        <label class="field inline">
          Tamaño
          <select value={s.cardSize} onChange={(e) => updateSettings({ cardSize: e.currentTarget.value as CardSize })}>
            {Object.entries(CARD_SIZES).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label class="field inline">
          Localidad
          <EditableInput value={s.locality} placeholder={p.name} onCommit={(v) => updateSettings({ locality: v })} />
        </label>
      </div>
      <div class="row">
        <b>Territorios</b>
        <button class="link" onClick={() => setChosen(new Set(territories))}>
          todos
        </button>
        <button class="link" onClick={() => setChosen(new Set())}>
          ninguno
        </button>
        <span class="muted">{chosen.size} elegidos</span>
      </div>
      <div class="chips">
        {territories.map((t) => (
          <label key={t} class={`chip ${chosen.has(t) ? 'on' : ''}`}>
            <input type="checkbox" checked={chosen.has(t)} onChange={() => toggle(t)} />
            <span class="swatch" style={{ background: territoryColor(t) }} />
            {t}
          </label>
        ))}
      </div>
      <p class="muted small">
        Se abre el diálogo de impresión del navegador: elegí la impresora o «Guardar como PDF». Revisá que la escala esté al 100 %
        y sin márgenes.
      </p>
      <div class="modal-actions">
        {progress && (
          <span class="muted">
            <span class="spinner small" /> {progress}
          </span>
        )}
        <button class="primary" disabled={!!progress || chosen.size === 0} onClick={go}>
          Generar {chosen.size} tarjeta{chosen.size === 1 ? '' : 's'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------- Proyectos ----------------

export function ProjectsDialog() {
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const current = project.value;
  const fmt = (t: number) => new Date(t).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });

  return (
    <Modal title="Proyectos">
      <p class="muted small">
        Se guardan automáticamente en este navegador. Para tener una copia de seguridad o pasarlos a otra computadora, exportá el
        GeoJSON.
      </p>
      <label class="field">
        Nombre del proyecto actual
        <EditableInput value={current.name} onCommit={renameProject} />
      </label>
      <ul class="projects">
        {projectList.value.map((p) => (
          <li key={p.id} class={p.id === current.id ? 'current' : ''}>
            <button
              class="p-open"
              onClick={async () => {
                await openProject(p.id);
                dialog.value = null;
              }}
            >
              <b>{p.name}</b>
              <small>{p.id === current.id ? 'abierto' : fmt(p.updatedAt)}</small>
            </button>
            {confirmDel === p.id ? (
              <span class="confirm">
                ¿Borrar?{' '}
                <button
                  class="danger"
                  onClick={async () => {
                    await deleteProject(p.id);
                    setConfirmDel(null);
                  }}
                >
                  Sí, borrar
                </button>
                <button onClick={() => setConfirmDel(null)}>No</button>
              </span>
            ) : (
              <button class="link danger" onClick={() => setConfirmDel(p.id)}>
                Borrar
              </button>
            )}
          </li>
        ))}
      </ul>
      <div class="row">
        <input
          value={newName}
          placeholder="Nombre del proyecto nuevo"
          onInput={(e) => setNewName(e.currentTarget.value)}
          onKeyDown={async (e) => {
            if (e.key === 'Enter' && newName.trim()) {
              await createProject(newName.trim());
              dialog.value = null;
            }
          }}
        />
        <button
          class="primary"
          disabled={!newName.trim()}
          onClick={async () => {
            await createProject(newName.trim());
            dialog.value = null;
          }}
        >
          Crear
        </button>
        <button
          onClick={async () => {
            await duplicateProject();
            dialog.value = null;
            toast('Proyecto duplicado.', 'ok');
          }}
        >
          Duplicar actual
        </button>
      </div>
    </Modal>
  );
}
