export const NO_TERRITORY_COLOR = '#8a8f98';

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(f(0))}${to(f(8))}${to(f(4))}`;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Color estable por valor de territorio. Si es un número, el tono avanza por
 * el ángulo áureo (137,5°), así territorios consecutivos —que suelen ser
 * vecinos— quedan con colores bien distintos.
 */
export function territoryColor(value: string | undefined | null): string {
  const v = String(value ?? '').trim();
  if (!v) return NO_TERRITORY_COLOR;
  const num = /^\d+$/.test(v) ? parseInt(v, 10) : NaN;
  const seed = Number.isFinite(num) ? num : hashString(v);
  const hue = (seed * 137.508) % 360;
  // Alternar luminosidad para separar más los tonos parecidos.
  const light = seed % 2 === 0 ? 45 : 38;
  return hslToHex(hue, 72, light);
}
