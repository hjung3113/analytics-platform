// Built by .storybook/design-sources.ts from the design files.
declare module 'virtual:design-sources' {
  export const colors: { name: string; hex: string }[];
  export const vars: { name: string; value: string; note: string }[];
  export const roles: { name: string; css: string }[];
  export const docs: Record<'DESIGN.md' | 'docs/contract/components.md' | 'docs/contract/chart.md' | 'docs/contract/cross-menu-links.md' | 'docs/contract/kernel.md' | 'docs/contract/layout.md' | 'docs/adr/0058-analysis-chart-spec-union.md'
    | 'docs/adr/0064-topn-bar-and-lane-timeline.md' | 'docs/adr/0121-ordered-interval-track-sdk-piece.md'
    | 'docs/adr/0175-chart-selection-feeds-next-analysis.md', string>;
  /** Per quoted document, the files that hold it in reading order and each file's line count in `docs`. */
  export const sourceFiles: Record<keyof typeof docs, string[]>;
  export const sourceLines: Record<keyof typeof docs, number[]>;
}
