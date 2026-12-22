import { vi } from 'vitest';

type ObservedPage = { __platformObserve?: boolean };
export type ObservedMark = { name: string; detail: unknown; startTime?: number };

/** Opts the page in the way the benchmark probe does and collects the marks. `stop` opts out again. */
export function collectMarks() {
  const marks: ObservedMark[] = [];
  (globalThis as ObservedPage).__platformObserve = true;
  const spy = vi.spyOn(performance, 'mark').mockImplementation((name, options) => {
    marks.push({ name, detail: options?.detail as unknown, ...(options?.startTime !== undefined && { startTime: options.startTime }) });
    return {} as PerformanceMark;
  });
  return {
    of: (name: string) => marks.filter(mark => mark.name === `platform:${name}`).map(mark => mark.detail),
    marks,
    stop() { spy.mockRestore(); delete (globalThis as ObservedPage).__platformObserve; },
  };
}
