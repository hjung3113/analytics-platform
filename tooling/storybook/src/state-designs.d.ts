// Built by .storybook/state-designs.ts directly from workspace *.design.ts sources (never dist).
declare module 'virtual:state-designs' {
  import type { ComponentType } from 'react';
  import type { HeatmapSpec } from '@ap/components';
  import type { ComboboxOption, ComboboxProps, MultiComboboxOption, MultiComboboxProps } from '@ap/ui';
  import type { ThemeColorToken } from '@ap/ui/theme';

  export type SharedMeanings = Readonly<{
    selection: string;
    focus: string;
    valuePreservation: string;
  }>;

  export type HeatmapPreviewAction =
    | 'open-table'
    | 'toggle-brush'
    | 'narrow-ramp'
    | 'compact-box'
    | 'scroll-box'
    | 'bind-mark-selection';

  export type HeatmapSample = {
    title: string;
    unit: string;
    spec: HeatmapSpec;
    height?: number;
    previewAction?: HeatmapPreviewAction;
  };

  export type HeatmapStateDesign = {
    label: string;
    expected: string;
    interaction?: string;
    marks: readonly string[];
    tokens: readonly ThemeColorToken[];
  } & ({ check: string; sample: HeatmapSample } | { reason: string });

  export type SearchPopupSample = {
    surface: 'combobox' | 'multi-combobox';
    combobox?: Partial<Omit<ComboboxProps, 'onChange'>>;
    multi?: Partial<Omit<MultiComboboxProps, 'onValuesChange'>>;
    query?: string;
    openByDefault?: boolean;
    highlightFirst?: boolean;
    openSelectedView?: boolean;
  };

  export type SearchPopupStateDesign = {
    label: string;
    expected: string;
    interaction?: string;
    tokens: readonly ThemeColorToken[];
  } & ({ check: string; sample: SearchPopupSample } | { reason: string });

  export type CommandPaletteSample = {
    open: boolean;
    query?: string;
    moveDownSteps?: number;
    includePlanned?: boolean;
    blockLeave?: boolean;
  };

  export type CommandPaletteStateDesign = {
    label: string;
    expected: string;
    interaction?: string;
    tokens: readonly ThemeColorToken[];
  } & ({ check: string; sample: CommandPaletteSample } | { reason: string });

  export const CHART_MARKS: Readonly<Record<string, number | string>>;
  export const heatmapSharedMeanings: SharedMeanings;
  export const heatmapStates: Record<string, HeatmapStateDesign>;

  export const SEARCH_POPUP_SAMPLE_OPTIONS: readonly (ComboboxOption & MultiComboboxOption)[];
  export const SEARCH_POPUP_MULTI_COPY: {
    readonly label: string;
    readonly listboxLabel: string;
    readonly emptyText: string;
    readonly placeholder: string;
    readonly searchPlaceholder: string;
    readonly selectedSummaryLabel: (count: number) => string;
    readonly moreLabel: string;
    readonly clearAllLabel: string;
    readonly removeLabel: (itemLabel: string) => string;
    readonly loadingText: string;
    readonly retryLabel: string;
  };
  export const searchPopupSharedMeanings: SharedMeanings;
  export const searchPopupStates: Record<string, SearchPopupStateDesign>;

  export const commandPaletteSharedMeanings: SharedMeanings;
  export const commandPaletteStates: Record<string, CommandPaletteStateDesign>;
  export const CommandPalette: ComponentType;
}
