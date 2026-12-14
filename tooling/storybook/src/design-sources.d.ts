// Built by .storybook/design-sources.ts from the design files.
declare module 'virtual:design-sources' {
  export const colors: { name: string; hex: string }[];
  export const vars: { name: string; value: string; note: string }[];
  export const roles: { name: string; css: string }[];
  /** Each quoted document as its § files in index row order, each with its text. */
  export const sources: Record<import('../.storybook/design-sources').Doc, import('../.storybook/design-sources').Part[]>;
  export const rules: Partial<Record<string, import('../.storybook/design-sources').DesignRule>>;
}
