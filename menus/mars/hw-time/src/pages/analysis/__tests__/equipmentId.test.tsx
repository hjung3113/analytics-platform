// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { answer, fixtureMatrix, renderOverview, requests } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const CASES: readonly [string, boolean][] = [
  ['PM01', true],
  ['pm01Ab', true],
  ['A', true],
  ['ABCDEFGHIJ', true],
  ['ABCDEFGHIJK', false],
  ['', false],
  ['PHOTO.0103', false],
  ['MEM-PHOTO', false],
  ['EQ_1', false],
  [' PM01', false],
  ['설비1', false],
];

const WORKSPACE = '&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=moduleMotions&pins=table';

beforeEach(() => { requests.length = 0; vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

function respondWithEquipment(equipmentId: string) {
  return (request: Parameters<typeof answer>[0]) => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.matrix' || !response.data) return response;
    const base = fixtureMatrix((request.params as { moduleType: string }).moduleType);
    const sampleCell = base.cells[0]!;
    return {
      ...response,
      data: {
        ...base,
        equipment: [equipmentId],
        cells: base.modules.map(moduleId => ({ ...sampleCell, equipmentId, moduleId })),
      },
    };
  };
}

describe('HW Time URL selection and row equipment ID validation (#3448)', () => {
  it.each(CASES)('motionEquipment=%j -> accepted=%s', async (value, accepted) => {
    await renderOverview(`${WORKSPACE}&motionEquipment=${encodeURIComponent(value)}`, respondWithEquipment(value), { waitForData: false });
    if (accepted) {
      expect(await screen.findByTestId('workspace', {}, { timeout: 2000 })).toBeTruthy();
      await waitFor(() => {
        expect(requests.some(req => req.endpoint === 'hwTime.tableRows' && (req.params as { motionEquipment?: string[] }).motionEquipment?.includes(value))).toBe(true);
      }, { timeout: 2000 });
    } else {
      expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toBeTruthy();
      expect(screen.queryByTestId('workspace')).toBeNull();
      expect(requests.some(req => req.endpoint === 'hwTime.tableRows')).toBe(false);
    }
  });

  it.each(CASES)('row=%j -> accepted=%s', async (value, accepted) => {
    await renderOverview(`${WORKSPACE}&row=${encodeURIComponent(value)}`, respondWithEquipment(value), { waitForData: false });
    if (accepted) {
      expect(await screen.findByTestId('workspace', {}, { timeout: 2000 })).toBeTruthy();
    } else {
      expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toBeTruthy();
      expect(screen.queryByTestId('workspace')).toBeNull();
    }
  });
});
