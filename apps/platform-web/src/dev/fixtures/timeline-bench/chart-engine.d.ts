/** The parts of the chart engine the page reads; `vite.config.ts` points it at the copy the SDK bundles. */
declare module 'chart-engine' {
  /** `_doPaintList` draws what it can in one frame and says whether that was all; if not, the painter goes on in the next one. */
  type Painter = { _doPaintList(...list: unknown[]): boolean };
  type Instance = { on(event: 'rendered' | 'finished', heard: () => void): void; getZr(): { painter: Painter; refresh(): void } };
  export function getInstanceByDom(dom: HTMLElement): Instance | undefined;
}
