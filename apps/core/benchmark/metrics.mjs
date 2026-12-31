import { vi } from 'vitest';

export const now = () => performance.now();
export const report = (stage, data) => process.stdout.write(stage + ' ' + JSON.stringify(data) + '\n');

export function percentiles(values, precision = 0) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(precision));
  return { p50: at(0.5), p95: at(0.95) };
}

export function trackTime(object, method, totals, key = method, include = () => true) {
  const original = object[method].bind(object);
  return vi.spyOn(object, method).mockImplementation(async (...args) => {
    if (!include(...args)) return original(...args);
    const start = now();
    try {
      return await original(...args);
    } finally {
      totals[key] += now() - start;
    }
  });
}
