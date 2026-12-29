import { describe, expect, it } from 'vitest';
import { emptyGlobal, packColumnarRows } from '@ap/contracts';
import {
  MCC_WAFER_LINKS_DICTIONARY, MCC_WAFER_LINKS_MAX_ROWS, MCC_WAFER_VISITS_DICTIONARY, MCC_WAFER_VISITS_MAX_ROWS,
  splitMccChunks, type MccBarRow, type MccWaferLinkRow, type MccWaferLinkState,
} from '../../endpoints';
import { generateMccBars, generateMccWaferLinks, generateMccWaferVisits, MCC_MEASURING_EQUIPMENT, mccMock, mccWaferSource } from '../index';
import { baseChunkVersion } from '../version';

const at = (text: string) => Date.parse(`${text}Z`);
const DAY = 24 * 3_600_000;
const ORDINARY = 'PHOTO0103';
const linksOf = (equipment: string, from: number, to: number) => generateMccWaferLinks(equipment, from, to, mccWaferSource);

describe('synthetic wafer story', () => {
  const group = (rows: readonly MccWaferLinkRow[]) => {
    const byBar = new Map<string, MccWaferLinkRow[]>();
    for (const row of rows) byBar.set(row.barId, [...(byBar.get(row.barId) ?? []), row]);
    return byBar;
  };
  const byBarThenVisit = (a: MccWaferLinkRow, b: MccWaferLinkRow) => (a.barId < b.barId ? -1 : a.barId > b.barId ? 1 : (a.visitId ?? '') < (b.visitId ?? '') ? -1 : (a.visitId ?? '') > (b.visitId ?? '') ? 1 : 0);

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('reads a chunk of links alone with the links it has inside a longer period (%s)', equipment => {
    const from = at('2026-09-25T00:00:00'), to = at('2026-09-25T04:00:00');
    const inside = group(linksOf(equipment, from, to));
    for (const chunk of splitMccChunks(from, to)) {
      const bars = generateMccBars(equipment, chunk.fromMs, chunk.toMs).filter(row => row.type === 'bar').map(row => row.id!);
      const expected = bars.flatMap(id => inside.get(id) ?? []).sort(byBarThenVisit);
      expect(linksOf(equipment, chunk.fromMs, chunk.toMs)).toEqual(expected);
    }
  }, 30_000);

  it.each([ORDINARY, MCC_MEASURING_EQUIPMENT])('gives every bar of every chunk a link and every linked visit a row in the period list, within the declared limits (%s)', equipment => {
    const from = at('2026-09-24T09:00:00'), to = at('2026-09-26T09:00:00');
    const visits = generateMccWaferVisits(equipment, from, to, mccWaferSource);
    expect(visits.length).toBeGreaterThan(0);
    expect(visits.length).toBeLessThanOrEqual(MCC_WAFER_VISITS_MAX_ROWS);
    expect(packColumnarRows(visits, { dictionary: MCC_WAFER_VISITS_DICTIONARY })).not.toBeNull();
    const visitIds = new Set(visits.map(row => row.visitId));
    expect(visitIds.size).toBe(visits.length);

    const seen = new Set<MccWaferLinkState>();
    for (const chunk of splitMccChunks(from, to)) {
      const barIds = new Set(generateMccBars(equipment, chunk.fromMs, chunk.toMs).filter(row => row.type === 'bar').map(row => row.id!));
      const rows = linksOf(equipment, chunk.fromMs, chunk.toMs);
      expect(rows.length).toBeLessThanOrEqual(MCC_WAFER_LINKS_MAX_ROWS);
      expect(packColumnarRows(rows, { dictionary: MCC_WAFER_LINKS_DICTIONARY })).not.toBeNull();
      const linkedBars = new Set<string>();
      for (const row of rows) {
        expect(barIds.has(row.barId)).toBe(true);
        linkedBars.add(row.barId);
        seen.add(row.state);
        if (row.state === 'wafer') expect(visitIds.has(row.visitId!)).toBe(true);
        else expect(row.visitId).toBeNull();
      }
      expect(linkedBars.size).toBe(barIds.size);
    }
    expect(seen.has('wafer')).toBe(true);
    expect(seen.has('unknown')).toBe(true);
    if (equipment !== MCC_MEASURING_EQUIPMENT) expect(seen.has('none')).toBe(true);
  }, 60_000);

  it('has every required case in an ordinary day, and keeps one wafer in one place at a time', () => {
    const from = at('2026-09-25T09:00:00');
    const visits = generateMccWaferVisits(ORDINARY, from, from + DAY, mccWaferSource);
    const links = group(linksOf(ORDINARY, from, from + DAY));
    const bars = new Map<string, MccBarRow>();
    for (const chunk of splitMccChunks(from, from + DAY)) {
      for (const row of generateMccBars(ORDINARY, chunk.fromMs, chunk.toMs)) if (row.type === 'bar') bars.set(row.id!, row);
    }
    expect([...links.values()].some(rows => rows.filter(row => row.state === 'wafer').length >= 2)).toBe(true);
    expect([...links.values()].flat().some(row => row.state === 'none')).toBe(true);
    expect([...links.values()].flat().some(row => row.state === 'unknown')).toBe(true);
    expect(new Set(visits.map(row => row.enteredState))).toEqual(new Set(['known', 'outside', 'unknown']));
    expect(new Set(visits.map(row => row.leftState))).toEqual(new Set(['known', 'outside', 'unknown']));
    expect(visits.some(row => row.waferName === null && row.lotId !== null)).toBe(true);
    expect(visits.some(row => row.lotId === null && row.waferName !== null)).toBe(true);
    const named = new Map<string, string[]>();
    for (const row of visits) {
      if (row.waferName !== null && row.lotId !== null) named.set(`${row.lotId}|${row.waferName}`, [...(named.get(`${row.lotId}|${row.waferName}`) ?? []), row.visitId]);
    }
    const comebacks = [...named.values()].filter(ids => ids.length >= 2);
    expect(comebacks.length).toBeGreaterThan(0);
    expect(new Set(comebacks.flat()).size).toBe(comebacks.flat().length);

    // One wafer in one place at a time: the bars of a visit never overlap in time.
    const barsOfVisit = new Map<string, MccBarRow[]>();
    for (const [barId, rows] of links) {
      for (const row of rows) {
        if (row.state === 'wafer') barsOfVisit.set(row.visitId!, [...(barsOfVisit.get(row.visitId!) ?? []), bars.get(barId)!]);
      }
    }
    const visitIds = new Set(visits.map(row => row.visitId));
    expect(barsOfVisit.size).toBeGreaterThan(0);
    for (const [visitId, rows] of barsOfVisit) {
      expect(visitIds.has(visitId)).toBe(true);
      const sorted = [...rows].sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.start, `${sorted[i]!.id} overlaps ${sorted[i - 1]!.id}`).toBeGreaterThanOrEqual(sorted[i - 1]!.end);
    }
  });

  it('answers a stale version with chunk_version_changed as the bars do', () => {
    const endpoint = mccMock.find(entry => entry.spec.id === 'mcc.waferLinks');
    if (!endpoint) throw new Error('missing mcc.waferLinks mock');
    const params = { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1-stale' };
    expect(() => endpoint.handle({ equipment: [{ equipmentId: ORDINARY } as never], context: emptyGlobal, params, actor: 'engineer' } as never))
      .toThrow('chunk_version_changed');
    const fresh = endpoint.handle({
      equipment: [{ equipmentId: ORDINARY } as never], context: emptyGlobal,
      params: { ...params, version: baseChunkVersion(ORDINARY, params.from, params.to) }, actor: 'engineer',
    } as never);
    expect(fresh.length).toBeGreaterThan(0);
  });
});
