/// <reference lib="webworker" />
import { computeFaces } from './faces';

/** Calcula las caras de una zona fuera del hilo principal, para no trabar el mapa. */
self.onmessage = (e: MessageEvent<{ lines: number[][][]; bbox: [number, number, number, number] }>) => {
  try {
    self.postMessage({ ok: true, result: computeFaces(e.data.lines, e.data.bbox) });
  } catch (err) {
    self.postMessage({ ok: false, error: (err as Error).message });
  }
};
