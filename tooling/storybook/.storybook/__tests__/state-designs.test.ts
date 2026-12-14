import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CHART_MARKS,
  commandPaletteSharedMeanings,
  commandPaletteStates,
  heatmapSharedMeanings,
  heatmapStates,
  searchPopupSharedMeanings,
  searchPopupStates,
} from 'virtual:state-designs';
import { STATE_DESIGN_SOURCES, stateDesigns } from '../state-designs';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

describe('Storybook state designs virtual module (#4132)', () => {
  it('reads workspace source files directly and never dist', () => {
    for (const [key, rel] of Object.entries(STATE_DESIGN_SOURCES)) {
      expect(rel, key).toMatch(/^packages\/sdk\/.+\/src\//);
      expect(rel, key).not.toContain('/dist/');
    }
  });

  it('watches every state definition source file', () => {
    const watched: string[] = [];
    const load = stateDesigns().load as unknown as (this: { addWatchFile(file: string): void }, id: string) => string | null;
    load.call({ addWatchFile: file => watched.push(file) }, '\0virtual:state-designs');
    for (const rel of Object.values(STATE_DESIGN_SOURCES)) {
      expect(watched, rel).toContain(path.join(ROOT, rel));
    }
  });

  it('exposes heatmap, search.popup and CommandPalette state records with shared meanings and valid entries', () => {
    for (const meanings of [heatmapSharedMeanings, searchPopupSharedMeanings, commandPaletteSharedMeanings]) {
      expect(meanings.selection.trim().length).toBeGreaterThan(0);
      expect(meanings.focus.trim().length).toBeGreaterThan(0);
      expect(meanings.valuePreservation.trim().length).toBeGreaterThan(0);
    }

    expect(Object.keys(heatmapStates).length).toBeGreaterThanOrEqual(25);
    expect(Object.keys(searchPopupStates).length).toBeGreaterThanOrEqual(15);
    expect(Object.keys(commandPaletteStates).length).toBeGreaterThan(Object.keys(searchPopupStates).length);

    // CommandPalette extends the entire searchPopupStates key union.
    for (const key of Object.keys(searchPopupStates)) {
      expect(commandPaletteStates, `CommandPalette missing shared state ${key}`).toHaveProperty(key);
    }

    for (const [id, entry] of Object.entries(heatmapStates)) {
      expect(entry.label.trim().length, id).toBeGreaterThan(0);
      expect(entry.expected.trim().length, id).toBeGreaterThan(0);
      for (const mark of entry.marks) expect(CHART_MARKS, `${id}:${mark}`).toHaveProperty(mark);
      if ('reason' in entry) expect(entry.reason.trim().length, id).toBeGreaterThan(0);
    }
  });
});
