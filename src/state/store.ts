import { computed, effect, signal } from '@preact/signals';
import { LEGACY_SNAP_METERS } from '../geo/noding';
import { kv } from '../persistence/kv';
import {
  BLOCK_KEY,
  TERRITORY_KEY,
  defaultSettings,
  newProject,
  type CutLine,
  type PolyFeature,
  type Project,
  type ProjectSettings,
  type Props,
} from './types';

export type Tool = 'select' | 'block' | 'polygon' | 'cutline';

export const project = signal<Project>(newProject('Mi proyecto'));
export const selection = signal<string[]>([]);
export const tool = signal<Tool>('select');
/** Mensaje de "trabajando…" (null = libre). */
export const busy = signal<string | null>(null);
export const projectList = signal<{ id: string; name: string; updatedAt: number }[]>([]);
export const loaded = signal(false);

// ---------- Avisos ----------
export type ToastKind = 'info' | 'ok' | 'warn' | 'error';
export const toasts = signal<{ id: number; kind: ToastKind; text: string }[]>([]);
let toastSeq = 0;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();
export function toast(text: string, kind: ToastKind = 'info', ms = kind === 'error' ? 15000 : kind === 'warn' ? 10000 : 3500) {
  // Si el mismo aviso ya está a la vista, no apilar otro: reiniciar su tiempo.
  const same = toasts.value.find((t) => t.text === text && t.kind === kind);
  const id = same?.id ?? ++toastSeq;
  if (same) clearTimeout(toastTimers.get(id));
  else toasts.value = [...toasts.value, { id, kind, text }];
  toastTimers.set(id, setTimeout(() => dismissToast(id), ms));
}
export function dismissToast(id: number) {
  clearTimeout(toastTimers.get(id));
  toastTimers.delete(id);
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

// ---------- Historial (deshacer / rehacer) ----------
interface Snapshot {
  features: PolyFeature[];
  cutLines: CutLine[];
  selection: string[];
}
const MAX_HISTORY = 200;
const past = signal<Snapshot[]>([]);
const future = signal<Snapshot[]>([]);
export const canUndo = computed(() => past.value.length > 0);
export const canRedo = computed(() => future.value.length > 0);

function snapshot(): Snapshot {
  const p = project.value;
  return { features: p.features, cutLines: p.cutLines, selection: selection.value };
}

/** Aplica un cambio a manzanas/líneas guardando el estado anterior para deshacer. */
export function commit(change: Partial<Pick<Project, 'features' | 'cutLines'>>, newSelection?: string[]) {
  past.value = [...past.value.slice(-MAX_HISTORY + 1), snapshot()];
  future.value = [];
  project.value = { ...project.value, ...change, updatedAt: Date.now() };
  if (newSelection) selection.value = newSelection;
  else pruneSelection();
}

function restore(s: Snapshot) {
  project.value = { ...project.value, features: s.features, cutLines: s.cutLines, updatedAt: Date.now() };
  selection.value = s.selection;
  pruneSelection();
}

export function undo() {
  const prev = past.value.at(-1);
  if (!prev) return;
  future.value = [...future.value, snapshot()];
  past.value = past.value.slice(0, -1);
  restore(prev);
}

export function redo() {
  const next = future.value.at(-1);
  if (!next) return;
  past.value = [...past.value, snapshot()];
  future.value = future.value.slice(0, -1);
  restore(next);
}

function clearHistory() {
  past.value = [];
  future.value = [];
}

function pruneSelection() {
  const ids = allIds();
  const s = selection.value.filter((id) => ids.has(id));
  if (s.length !== selection.value.length) selection.value = s;
}

function allIds(): Set<string> {
  const p = project.value;
  return new Set([...p.features.map((f) => f.id), ...p.cutLines.map((c) => c.id)]);
}

// ---------- Consultas ----------
export const selectedFeatures = computed(() => {
  const s = new Set(selection.value);
  return project.value.features.filter((f) => s.has(f.id));
});
export const selectedCutLines = computed(() => {
  const s = new Set(selection.value);
  return project.value.cutLines.filter((c) => s.has(c.id));
});

/** Todas las claves usadas en el proyecto (para autocompletar). */
export const usedKeys = computed(() => {
  const keys = new Set<string>(project.value.settings.defaultKeys);
  for (const f of project.value.features) for (const k of Object.keys(f.properties)) keys.add(k);
  return [...keys];
});

// ---------- Modificaciones ----------
export function updateSettings(change: Partial<ProjectSettings>) {
  project.value = {
    ...project.value,
    settings: { ...project.value.settings, ...change },
    updatedAt: Date.now(),
  };
}

/** Propiedades para un polígono nuevo: claves por defecto + territorio activo + número. */
export function newFeatureProps(): Props {
  const s = project.value.settings;
  const props: Props = {};
  for (const k of s.defaultKeys) props[k] = '';
  const t = s.activeTerritory.trim();
  if (t) {
    props[TERRITORY_KEY] = t;
    if (s.autoNumber) {
      let max = 0;
      for (const f of project.value.features) {
        if ((f.properties[TERRITORY_KEY] ?? '').trim() !== t) continue;
        const n = parseInt(f.properties[BLOCK_KEY] ?? '', 10);
        if (Number.isFinite(n) && n > max) max = n;
      }
      props[BLOCK_KEY] = String(max + 1);
    }
  }
  return props;
}

export function addFeature(f: PolyFeature) {
  commit({ features: [...project.value.features, f] }, [f.id]);
}

export function addCutLine(c: CutLine) {
  commit({ cutLines: [...project.value.cutLines, c] }, [c.id]);
}

export function replaceGeometry(id: string, geometry: PolyFeature['geometry'] | CutLine['geometry']) {
  const p = project.value;
  if (geometry.type === 'LineString') {
    commit({ cutLines: p.cutLines.map((c) => (c.id === id ? { ...c, geometry } : c)) }, selection.value);
  } else {
    // Editado a mano: ya no se recalcula con la herramienta Manzana.
    commit(
      { features: p.features.map((f) => (f.id === id ? { ...f, geometry, origin: 'manual' as const, click: undefined } : f)) },
      selection.value,
    );
  }
}

export function deleteSelected() {
  const s = new Set(selection.value);
  if (s.size === 0) return;
  const p = project.value;
  commit(
    { features: p.features.filter((f) => !s.has(f.id)), cutLines: p.cutLines.filter((c) => !s.has(c.id)) },
    [],
  );
}

/** Cambia propiedades en los polígonos (o líneas) indicados. `null` borra la clave. */
export function setProps(ids: string[], change: Record<string, string | null>) {
  const s = new Set(ids);
  const apply = <T extends { id: string; properties: Props }>(f: T): T => {
    if (!s.has(f.id)) return f;
    const props = { ...f.properties };
    for (const [k, v] of Object.entries(change)) {
      if (v === null) delete props[k];
      else props[k] = v;
    }
    return { ...f, properties: props };
  };
  const p = project.value;
  commit({ features: p.features.map(apply), cutLines: p.cutLines.map(apply) }, selection.value);
}

export function renameKey(ids: string[], from: string, to: string) {
  if (!to || from === to) return;
  const s = new Set(ids);
  const apply = <T extends { id: string; properties: Props }>(f: T): T => {
    if (!s.has(f.id) || !(from in f.properties)) return f;
    // Mantener el orden de las claves.
    const props: Props = {};
    for (const [k, v] of Object.entries(f.properties)) props[k === from ? to : k] = v;
    return { ...f, properties: props };
  };
  const p = project.value;
  commit({ features: p.features.map(apply), cutLines: p.cutLines.map(apply) }, selection.value);
}

// ---------- Proyectos y guardado automático ----------
const CURRENT_KEY = 'geojsonpro:current';

function withDefaults(p: Project): Project {
  const settings = { ...defaultSettings(), ...p.settings };
  if (!p.settings?.v) {
    // Los proyectos viejos tenían 5 m por defecto, que quedaba lejos de la calle.
    if (settings.shrinkMeters === 5) settings.shrinkMeters = 2;
    settings.v = 2;
  }
  // Proyectos de antes del ajuste: mantener los 12 m con que se engancharon sus líneas de corte.
  if (p.settings && p.settings.cutSnapMeters === undefined) settings.cutSnapMeters = LEGACY_SNAP_METERS;
  return { ...p, cutLines: p.cutLines ?? [], reference: p.reference ?? null, settings };
}

async function refreshList() {
  const keys = (await kv.keys()).filter((k): k is string => typeof k === 'string' && k.startsWith('project:'));
  const items: { id: string; name: string; updatedAt: number }[] = [];
  for (const k of keys) {
    const p = await kv.get<Project>(k);
    if (p) items.push({ id: p.id, name: p.name, updatedAt: p.updatedAt });
  }
  items.sort((a, b) => b.updatedAt - a.updatedAt);
  projectList.value = items;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingSave: Project | null = null;
async function flushSave() {
  const p = pendingSave;
  pendingSave = null;
  if (!p) return;
  try {
    await kv.set(`project:${p.id}`, p);
    localStorage.setItem(CURRENT_KEY, p.id);
    const i = projectList.value.findIndex((x) => x.id === p.id);
    const entry = { id: p.id, name: p.name, updatedAt: p.updatedAt };
    projectList.value = i >= 0 ? projectList.value.map((x) => (x.id === p.id ? entry : x)) : [entry, ...projectList.value];
  } catch (e) {
    toast(`No se pudo guardar en el navegador: ${(e as Error).message}`, 'error');
  }
}

export async function initStore() {
  try {
    await refreshList();
    const currentId = localStorage.getItem(CURRENT_KEY);
    const id = currentId && projectList.value.some((p) => p.id === currentId) ? currentId : projectList.value[0]?.id;
    const p = id ? await kv.get<Project>(`project:${id}`) : undefined;
    if (p) project.value = withDefaults(p);
    else {
      pendingSave = project.value;
      await flushSave();
    }
  } catch {
    toast('El navegador no permite guardar datos: el trabajo no se guardará automáticamente.', 'warn');
  }
  loaded.value = true;

  effect(() => {
    const p = project.value;
    if (!loaded.value) return;
    pendingSave = p;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 400);
  });
  window.addEventListener('beforeunload', () => {
    if (pendingSave) void flushSave();
  });
}

async function switchTo(p: Project) {
  clearTimeout(saveTimer);
  await flushSave();
  clearHistory();
  selection.value = [];
  project.value = withDefaults(p);
  pendingSave = project.value;
  await flushSave();
}

export async function createProject(name: string) {
  const p = newProject(name);
  // Heredar ajustes útiles (claves, calles, localidad) del proyecto actual.
  const s = project.value.settings;
  p.settings = { ...p.settings, defaultKeys: s.defaultKeys, highways: s.highways, locality: s.locality, shrinkMeters: s.shrinkMeters };
  await switchTo(p);
}

export async function openProject(id: string) {
  if (id === project.value.id) return;
  const p = await kv.get<Project>(`project:${id}`);
  if (p) await switchTo(p);
}

export function renameProject(name: string) {
  project.value = { ...project.value, name: name.trim() || project.value.name, updatedAt: Date.now() };
}

export async function duplicateProject() {
  const src = project.value;
  const now = Date.now();
  await switchTo({ ...structuredClone(src), id: crypto.randomUUID(), name: `${src.name} (copia)`, createdAt: now, updatedAt: now });
}

export async function deleteProject(id: string) {
  await kv.del(`project:${id}`);
  projectList.value = projectList.value.filter((p) => p.id !== id);
  if (id === project.value.id) {
    const next = projectList.value[0];
    const p = next ? await kv.get<Project>(`project:${next.id}`) : undefined;
    clearTimeout(saveTimer);
    pendingSave = null;
    clearHistory();
    selection.value = [];
    project.value = withDefaults(p ?? newProject('Mi proyecto'));
    pendingSave = project.value;
    await flushSave();
  }
}
