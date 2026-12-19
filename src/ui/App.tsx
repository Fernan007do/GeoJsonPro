import { useEffect, useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import { mountMap } from '../map/mapView';
import { mergeSelected, downloadVisibleStreets } from '../map/actions';
import { busy, deleteSelected, loaded, project, redo, selection, tool, undo } from '../state/store';
import { Toolbar } from './Toolbar';
import { Sidebar } from './Sidebar';
import { Toasts } from './Toasts';
import { ActiveTerritory } from './ActiveTerritory';
import { ExportDialog, PrintDialog, ProjectsDialog } from './Dialogs';
import { StreetsLegend } from './StreetsLegend';
import { showStreets } from '../streets/layer';

export type DialogName = 'export' | 'print' | 'projects' | null;
export const dialog = signal<DialogName>(null);
export const searchFocus = signal(0);

const HINTS: Record<string, string> = {
  select:
    'Clic: seleccionar · Shift+clic: sumar a la selección · Shift+arrastrar: seleccionar con un cuadro · Arrastrá el polígono o sus vértices · Clic en un punto intermedio: agrega vértice · Clic derecho en un vértice: lo borra',
  block: 'Hacé clic dentro de una manzana para crear su polígono · Barra espaciadora + arrastrar: mover el mapa · Esc o V para volver a seleccionar',
  polygon: 'Clic para agregar puntos · Clic en el primer punto o Enter para cerrar · Barra espaciadora + arrastrar: mover el mapa · Esc cancela',
  cutline:
    'Trazá la calle que falta cruzando las calles vecinas, o una entrada desde la calle hacia adentro de la manzana · Clic en el último punto o Enter para terminar · Barra espaciadora + arrastrar: mover el mapa · Esc cancela',
};

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

function onKey(e: KeyboardEvent) {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (ctrl && k === 'k') {
    e.preventDefault();
    searchFocus.value++;
    return;
  }
  if (ctrl && k === 's') {
    e.preventDefault();
    dialog.value = 'export';
    return;
  }
  if (dialog.value) {
    if (e.key === 'Escape') dialog.value = null;
    return;
  }
  if (isTyping(e)) return;
  if (ctrl && k === 'z' && !e.shiftKey) {
    e.preventDefault();
    undo();
  } else if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) {
    e.preventDefault();
    redo();
  } else if (ctrl && k === 'a') {
    e.preventDefault();
    selection.value = project.value.features.map((f) => f.id);
  } else if (ctrl || e.altKey) {
    return;
  } else if (k === 'v' || k === 's') tool.value = 'select';
  else if (k === 'm') tool.value = 'block';
  else if (k === 'p') tool.value = 'polygon';
  else if (k === 'l') tool.value = 'cutline';
  else if (k === 'u') mergeSelected();
  else if (k === 'd') downloadVisibleStreets();
  else if (k === 'c') showStreets.value = !showStreets.value;
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelected();
  } else if (e.key === 'Escape') {
    if (tool.value === 'block') tool.value = 'select';
    selection.value = [];
  }
}

export function App() {
  const mapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dispose = mountMap(mapRef.current!);
    window.addEventListener('keydown', onKey);
    return () => {
      dispose();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <div class="layout">
      <Toolbar />
      <main class="main">
        <div class="map-wrap">
          <div ref={mapRef} class="map" />
          <ActiveTerritory />
          {showStreets.value && <StreetsLegend />}
          {busy.value && (
            <div class="busy">
              <span class="spinner" /> {busy.value}
            </div>
          )}
          <div class="hint">{HINTS[tool.value]}</div>
          {!loaded.value && <div class="loading">Cargando…</div>}
        </div>
        <Sidebar />
      </main>
      <Toasts />
      {dialog.value === 'export' && <ExportDialog />}
      {dialog.value === 'print' && <PrintDialog />}
      {dialog.value === 'projects' && <ProjectsDialog />}
    </div>
  );
}
