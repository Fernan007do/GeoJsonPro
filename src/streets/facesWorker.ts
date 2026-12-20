/// <reference lib="webworker" />
import { computeFaces } from './faces';

interface Msg {
  lines: number[][][];
  bbox: [number, number, number, number];
  cuts?: number[][][];
  snapMeters?: number;
}

/** Calcula las caras de una zona fuera del hilo principal, para no trabar el mapa. */
self.onmessage = (e: MessageEvent<Msg>) => {
  try {
    const { lines, bbox, cuts, snapMeters } = e.data;
    self.postMessage({ ok: true, result: computeFaces(lines, bbox, cuts, snapMeters) });
  } catch (err) {
    self.postMessage({ ok: false, error: (err as Error).message });
  }
};
