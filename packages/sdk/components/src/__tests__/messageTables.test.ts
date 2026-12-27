import { describe, expect, it } from 'vitest';
import type { Text } from '@ap/contracts';
import { ACTION_OUTCOME_MESSAGES } from '../action-outcome/messages';
import { ACTIVITY_MESSAGES } from '../activity/messages';
import { CHART_MESSAGES } from '../chart/messages';
import { NEXT_ANALYSIS_MESSAGES } from '../chart/nextAnalysisMessages';
import { DOCK_MESSAGES } from '../dock/messages';
import { DRAWER_MESSAGES } from '../drawer/messages';
import { FILTER_MESSAGES } from '../filters/messages';
import { COMPONENTS_MESSAGES } from '../messages';
import { PEOPLE_MESSAGES } from '../people/messages';
import { STAT_CARD_MESSAGES } from '../state/statCardMessages';
import { STATUS_CHANGE_MESSAGES } from '../status-change/messages';
import { HELD_PANEL_MESSAGES } from '../workspace/panels/messages';

const TABLES: Record<string, Record<string, Text>> = {
  COMPONENTS_MESSAGES, ACTION_OUTCOME_MESSAGES, ACTIVITY_MESSAGES, CHART_MESSAGES, DOCK_MESSAGES, DRAWER_MESSAGES, FILTER_MESSAGES,
  HELD_PANEL_MESSAGES, NEXT_ANALYSIS_MESSAGES, PEOPLE_MESSAGES, STAT_CARD_MESSAGES, STATUS_CHANGE_MESSAGES,
};

/** The words load with the code that reads them (#4900), so each table has to be whole on its own. */
describe('component word tables (#4900)', () => {
  it.each(Object.entries(TABLES))('%s holds a word for every key in both languages', (_name, table) => {
    expect(Object.keys(table).length).toBeGreaterThan(0);
    const broken = Object.entries(table).filter(([key, text]) =>
      [text.ko, text.en].some(word => word.trim() === '' || word === key));
    expect(broken.map(([key]) => key)).toEqual([]);
  });

  it('keeps each word in one table', () => {
    const seen = new Map<string, string[]>();
    for (const [name, table] of Object.entries(TABLES)) for (const key of Object.keys(table)) seen.set(key, [...(seen.get(key) ?? []), name]);
    expect([...seen].filter(([, names]) => names.length > 1)).toEqual([]);
  });
});
