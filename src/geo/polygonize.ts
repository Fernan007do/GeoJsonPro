import type { XY } from './localProjection';
import { nodeKey, type Edge } from './noding';

interface HalfEdge {
  from: string;
  to: string;
  angle: number;
  twin: HalfEdge;
  visited: boolean;
}

/** Área con signo (positiva si el anillo es antihorario). */
export function signedArea(ring: XY[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  }
  return a / 2;
}

export function pointInRing(p: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Arma las caras cerradas de un grafo plano de aristas ya nodificadas.
 * Devuelve los anillos (antihorarios, cerrados) de las caras acotadas.
 * Las aristas colgantes (calles sin salida) se podan antes.
 */
export function polygonize(edges: Edge[]): XY[][] {
  const coords = new Map<string, XY>();
  const adj = new Map<string, Set<string>>();
  for (const [a, b] of edges) {
    const ka = nodeKey(a);
    const kb = nodeKey(b);
    if (ka === kb) continue;
    coords.set(ka, a);
    coords.set(kb, b);
    if (!adj.has(ka)) adj.set(ka, new Set());
    if (!adj.has(kb)) adj.set(kb, new Set());
    adj.get(ka)!.add(kb);
    adj.get(kb)!.add(ka);
  }

  // Podar colgantes (grado 1) iterativamente.
  const stack = [...adj.keys()].filter((k) => adj.get(k)!.size <= 1);
  while (stack.length) {
    const k = stack.pop()!;
    const nb = adj.get(k);
    if (!nb) continue;
    for (const o of nb) {
      const on = adj.get(o)!;
      on.delete(k);
      if (on.size === 1) stack.push(o);
    }
    adj.delete(k);
  }

  // Semiaristas ordenadas por ángulo en cada nodo.
  const out = new Map<string, HalfEdge[]>();
  const made = new Map<string, HalfEdge>();
  for (const [k, nb] of adj) {
    for (const o of nb) {
      if (made.has(`${k}>${o}`)) continue;
      const pa = coords.get(k)!;
      const pb = coords.get(o)!;
      const h1 = { from: k, to: o, angle: Math.atan2(pb[1] - pa[1], pb[0] - pa[0]), visited: false } as HalfEdge;
      const h2 = { from: o, to: k, angle: Math.atan2(pa[1] - pb[1], pa[0] - pb[0]), visited: false } as HalfEdge;
      h1.twin = h2;
      h2.twin = h1;
      made.set(`${k}>${o}`, h1);
      made.set(`${o}>${k}`, h2);
      if (!out.has(k)) out.set(k, []);
      if (!out.has(o)) out.set(o, []);
      out.get(k)!.push(h1);
      out.get(o)!.push(h2);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.angle - b.angle);

  const rings: XY[][] = [];
  for (const start of made.values()) {
    if (start.visited) continue;
    const ring: XY[] = [];
    let h = start;
    let guard = 0;
    while (!h.visited && guard++ < 1e6) {
      h.visited = true;
      ring.push(coords.get(h.from)!);
      // En el nodo destino, tomar la semiarista inmediatamente horaria respecto
      // de la gemela: así la cara queda siempre a la izquierda.
      const list = out.get(h.to)!;
      const idx = list.indexOf(h.twin);
      h = list[(idx - 1 + list.length) % list.length];
    }
    if (ring.length < 3) continue;
    ring.push(ring[0]);
    if (signedArea(ring) > 1e-6) rings.push(ring);
  }
  return rings;
}
