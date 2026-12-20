/**
 * Herramienta Manzana con calles locales: caras precalculadas por zona
 * (guardadas en IndexedDB, se recalculan si cambian las calles o los tipos de
 * calle elegidos) + líneas de corte aplicadas encima (en memoria, solo cuando
 * cambian).
 */
import type { Position } from 'geojson';
import type { BBox, BlockResult, FinishOptions } from '../geo/blockFromLines';
import { cutDiagnostics, type CutDiagnostics } from '../geo/snap';
import { kv } from '../persistence/kv';
import { usesLine } from '../services/overpassParse';
import {
  applyCuts,
  blockFromFaces,
  buildFaceSet,
  buildLineSet,
  computeFaces,
  type ComputedFaces,
  type FaceSet,
  type FacesWithCuts,
  type LineSet,
} from './faces';
import { facesKey, zoneLines, zonesAt, zonesTouching, type Zone } from './zones';

interface Base {
  version: string;
  hw: string;
  faces: FaceSet;
  partial: FaceSet;
  streets: LineSet;
}

interface StoredFaces extends ComputedFaces {
  version: string;
  hw: string;
}

const baseMem = new Map<string, Base>();
const pending = new Map<string, Promise<Base>>();
const cutsMem = new Map<string, { base: Base; cutKey: string; data: FacesWithCuts }>();

const hwKey = (highways: string[]) => [...highways].sort().join(',');

function computeInWorker(lines: Position[][], bbox: BBox, cuts: Position[][] = [], snapMeters?: number): Promise<ComputedFaces> {
  const here = () => computeFaces(lines, bbox, cuts, snapMeters);
  if (typeof Worker === 'undefined') return Promise.resolve(here());
  return new Promise((resolve) => {
    let worker: Worker;
    const fallback = () => {
      worker?.terminate();
      resolve(here());
    };
    try {
      worker = new Worker(new URL('./facesWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      fallback();
      return;
    }
    worker.onmessage = (e: MessageEvent<{ ok: boolean; result?: ComputedFaces }>) => {
      worker.terminate();
      if (e.data.ok && e.data.result) resolve(e.data.result);
      else resolve(here());
    };
    worker.onerror = fallback;
    worker.postMessage({ lines, bbox, cuts, snapMeters });
  });
}

async function loadBase(z: Zone, highways: string[], onStatus?: (msg: string) => void): Promise<Base> {
  const hw = hwKey(highways);
  const all = await zoneLines(z);
  const allowed = new Set(highways);
  const used = all.filter((l) => usesLine(l.tipo, allowed)).map((l) => l.coords);

  let stored: StoredFaces | undefined;
  try {
    stored = await kv.get<StoredFaces>(facesKey(z));
  } catch {
    /* sin IndexedDB */
  }
  let computed: ComputedFaces;
  if (stored && stored.version === z.version && stored.hw === hw) computed = stored;
  else {
    onStatus?.(`Preparando las manzanas de ${z.nombre} (solo la primera vez)…`);
    computed = await computeInWorker(used, z.bbox);
    kv.set(facesKey(z), { version: z.version, hw, faces: computed.faces, partial: computed.partial }).catch(() => {});
  }
  return {
    version: z.version,
    hw,
    faces: buildFaceSet(computed.faces),
    partial: buildFaceSet(computed.partial),
    streets: buildLineSet(used),
  };
}

/** Caras de la zona sin líneas de corte (memoria → IndexedDB → cálculo). */
export async function zoneBase(z: Zone, highways: string[], onStatus?: (msg: string) => void): Promise<Base> {
  const hw = hwKey(highways);
  const mem = baseMem.get(z.key);
  if (mem && mem.version === z.version && mem.hw === hw) return mem;
  const id = `${z.key}|${z.version}|${hw}`;
  let p = pending.get(id);
  if (!p) {
    p = loadBase(z, highways, onStatus).finally(() => pending.delete(id));
    pending.set(id, p);
  }
  const base = await p;
  baseMem.set(z.key, base);
  return base;
}

const touches = (a: BBox, b: BBox) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

function lineBBox(l: Position[]): BBox {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of l) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return [w, s, e, n];
}

const cutsInZone = (z: Zone, cutLines: Position[][]) => cutLines.filter((c) => touches(lineBBox(c), z.bbox));

function withCuts(z: Zone, base: Base, cutLines: Position[][], snapMeters: number): FacesWithCuts {
  const inZone = cutsInZone(z, cutLines);
  const cutKey = `${snapMeters}|${JSON.stringify(inZone)}`;
  const mem = cutsMem.get(z.key);
  if (mem && mem.base === base && mem.cutKey === cutKey) return mem.data;
  const data = applyCuts(base.faces, base.streets, inZone, { snapMeters, zoneBBox: z.bbox });
  cutsMem.set(z.key, { base, cutKey, data });
  return data;
}

const fullMem = new Map<string, { base: Base; cutKey: string; data: FacesWithCuts; partial: FaceSet }>();

/** Respaldo: toda la zona recalculada con todas sus líneas de corte (en un Worker). */
async function fullWithCuts(
  z: Zone,
  base: Base,
  cutLines: Position[][],
  snapMeters: number,
): Promise<{ data: FacesWithCuts; partial: FaceSet }> {
  const inZone = cutsInZone(z, cutLines);
  const cutKey = `${snapMeters}|${JSON.stringify(inZone)}`;
  const mem = fullMem.get(z.key);
  if (mem && mem.base === base && mem.cutKey === cutKey) return mem;
  const c = await computeInWorker(base.streets.lines, z.bbox, inZone, snapMeters);
  const entry = { base, cutKey, data: { set: buildFaceSet(c.faces), cuts: c.cuts ?? inZone }, partial: buildFaceSet(c.partial) };
  fullMem.set(z.key, entry);
  return entry;
}

/**
 * Manzana del clic con las calles locales. Devuelve null si ninguna zona
 * local cubre el clic (o solo lo cubren por el borde, con datos incompletos):
 * entonces corresponde el último recurso, Overpass.
 */
export async function blockFromZones(
  cutLines: Position[][],
  highways: string[],
  opts: FinishOptions,
  snapMeters: number,
  onStatus?: (msg: string) => void,
): Promise<(BlockResult & { zone: Zone }) | null> {
  for (const z of zonesAt(opts.click)) {
    const base = await zoneBase(z, highways, onStatus);
    let r = blockFromFaces(withCuts(z, base, cutLines, snapMeters), base.partial, opts);
    // Si el recálculo por sectores no encontró la cara, probar con la zona completa.
    if (!r.ok && r.reason === 'no-face' && cutsInZone(z, cutLines).length > 0) {
      onStatus?.('Recalculando la zona completa con las líneas de corte…');
      const full = await fullWithCuts(z, base, cutLines, snapMeters);
      r = blockFromFaces(full.data, full.partial, opts);
    }
    if (r.ok || r.reason !== 'incomplete') return { ...r, zone: z };
  }
  return null;
}

/**
 * Calles ya cargadas en memoria que tocan el recuadro (sin esperar a nada):
 * para pegar las puntas de una línea de corte mientras se dibuja.
 */
export function loadedStreetsNear(b: BBox): Position[][] {
  const out: Position[][] = [];
  for (const z of zonesTouching(b)) {
    const base = baseMem.get(z.key);
    if (!base?.streets.index) continue;
    for (const i of base.streets.index.search(b[0], b[1], b[2], b[3])) out.push(base.streets.lines[i]);
  }
  return out;
}

export interface ZoneDiagnostics {
  /** Caras calculadas (con las líneas de corte) que se ven. */
  faces: Position[][];
  diag: CutDiagnostics;
}

/** Para el modo diagnóstico: caras, cruces y puntas sueltas de lo que se ve. */
export async function zoneDiagnostics(
  view: BBox,
  cutLines: Position[][],
  highways: string[],
  snapMeters: number,
): Promise<ZoneDiagnostics> {
  const faces: Position[][] = [];
  for (const z of zonesTouching(view)) {
    const base = await zoneBase(z, highways);
    const data = withCuts(z, base, cutLines, snapMeters);
    if (data.set.index) for (const i of data.set.index.search(view[0], view[1], view[2], view[3])) faces.push(data.set.faces[i]);
  }
  const visibleCuts = cutLines.filter((c) => touches(lineBBox(c), view));
  const near = visibleCuts.length ? loadedStreetsNear(visibleCuts.map(lineBBox).reduce(union)) : [];
  return { faces, diag: cutDiagnostics(visibleCuts, near, snapMeters) };
}

const union = (a: BBox, b: BBox): BBox => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** Deja listas en segundo plano las manzanas de las zonas que se ven. */
export function prewarm(view: BBox, highways: string[]) {
  for (const z of zonesTouching(view)) zoneBase(z, highways).catch(() => {});
}
