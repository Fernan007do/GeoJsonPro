import { useRef } from 'preact/hooks';
import { downloadVisibleStreets, mergeSelected } from '../map/actions';
import { fitProject } from '../map/mapView';
import { ImportError, parseImport } from '../io/geojson';
import {
  busy,
  canRedo,
  canUndo,
  commit,
  deleteSelected,
  project,
  redo,
  selectedFeatures,
  selection,
  toast,
  tool,
  undo,
  type Tool,
} from '../state/store';
import { dialog } from './App';
import { Search } from './Search';
import { showStreets } from '../streets/layer';

const TOOLS: { id: Tool; label: string; key: string; icon: string; title: string }[] = [
  { id: 'select', label: 'Seleccionar', key: 'V', icon: '➤', title: 'Seleccionar y editar (V)' },
  { id: 'block', label: 'Manzana', key: 'M', icon: '▦', title: 'Clic dentro de una manzana para crear su polígono (M)' },
  { id: 'polygon', label: 'Polígono', key: 'P', icon: '⬠', title: 'Dibujar un polígono libre punto a punto (P)' },
  { id: 'cutline', label: 'Línea de corte', key: 'L', icon: '┄', title: 'Trazar una calle o límite que falta en el mapa (L)' },
];

export function Toolbar() {
  const fileRef = useRef<HTMLInputElement>(null);
  const nSel = selection.value.length;

  const onImport = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const p = project.value;
      const ids = new Set([...p.features.map((f) => f.id), ...p.cutLines.map((c) => c.id)]);
      const r = parseImport(await file.text(), ids);
      if (r.polygons.length + r.cutLines.length === 0) {
        toast('El archivo no tiene polígonos ni líneas para importar.', 'warn');
        return;
      }
      commit(
        { features: [...p.features, ...r.polygons], cutLines: [...p.cutLines, ...r.cutLines] },
        r.polygons.map((f) => f.id),
      );
      const extra = [
        r.cutLines.length ? `${r.cutLines.length} líneas de corte` : '',
        r.skippedTerritories ? `${r.skippedTerritories} territorios unidos omitidos` : '',
        r.skipped ? `${r.skipped} elementos no soportados omitidos` : '',
      ].filter(Boolean);
      toast(`Importados ${r.polygons.length} polígonos${extra.length ? ` (${extra.join(', ')})` : ''}.`, 'ok');
      fitProject();
    } catch (err) {
      toast(err instanceof ImportError ? err.message : `No se pudo importar: ${(err as Error).message}`, 'error');
    }
  };

  return (
    <header class="toolbar">
      <button class="project-btn" onClick={() => (dialog.value = 'projects')} title="Proyectos guardados">
        <span class="brand">▦</span>
        <span class="project-name">{project.value.name}</span>
        <span class="caret">▾</span>
      </button>

      <div class="group">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            class={`tool ${tool.value === t.id ? 'active' : ''}`}
            onClick={() => (tool.value = t.id)}
            title={t.title}
          >
            <span class="icon">{t.icon}</span>
            {t.label}
            <kbd>{t.key}</kbd>
          </button>
        ))}
      </div>

      <div class="group">
        <button onClick={mergeSelected} disabled={selectedFeatures.value.length < 2} title="Unir los polígonos seleccionados (U)">
          Unir <kbd>U</kbd>
        </button>
        <button onClick={deleteSelected} disabled={nSel === 0} title="Borrar lo seleccionado (Supr)">
          Borrar
        </button>
        <button onClick={undo} disabled={!canUndo.value} title="Deshacer (Ctrl+Z)">
          ↶
        </button>
        <button onClick={redo} disabled={!canRedo.value} title="Rehacer (Ctrl+Y)">
          ↷
        </button>
      </div>

      <div class="group">
        <button
          onClick={downloadVisibleStreets}
          disabled={!!busy.value}
          title="Descargar de una vez las calles de todo lo que se ve en el mapa, para que las manzanas salgan al instante (D)"
        >
          ⤓ Descargar calles <kbd>D</kbd>
        </button>
        <button
          class={`tool ${showStreets.value ? 'active' : ''}`}
          onClick={() => (showStreets.value = !showStreets.value)}
          title="Mostrar las calles locales coloreadas por fuente, para ver dónde falta cargar calles en OpenStreetMap (C)"
        >
          Ver calles <kbd>C</kbd>
        </button>
      </div>

      <div class="spacer" />

      <div class="group">
        <button onClick={() => fileRef.current?.click()} title="Importar un archivo GeoJSON (se agrega al proyecto)">
          Importar
        </button>
        <button class="primary" onClick={() => (dialog.value = 'export')} title="Exportar GeoJSON o KML (Ctrl+S)">
          Exportar
        </button>
        <button onClick={() => (dialog.value = 'print')} title="Imprimir tarjetas de territorio">
          Tarjetas
        </button>
        <input ref={fileRef} type="file" accept=".geojson,.json,application/geo+json,application/json" hidden onChange={onImport} />
      </div>
      <Search />
    </header>
  );
}
