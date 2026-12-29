// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LayoutDocument } from '@eqv/core';
import { Connections, type ConnectionActions } from '../Connections';

afterEach(cleanup);

function makeLayout(): LayoutDocument {
  return {
    schemaVersion: '1.0',
    id: 'layout-1',
    name: 'Test',
    components: [
      { id: 'c1', role: 'module', label: 'C1', geometry: { x: 0, y: 0, w: 10, h: 10 }, ports: [], holdingSites: [] },
      { id: 'c2', role: 'module', label: 'C2', geometry: { x: 20, y: 0, w: 10, h: 10 }, ports: [], holdingSites: [] },
    ],
    physicalInterfaces: [
      { id: 'pi-1', a: { componentId: 'c1', portId: 'p1' }, b: { componentId: 'c2', portId: 'p1' }, kind: 'slit_valve' },
      { id: 'pi-2', a: { componentId: 'c1', portId: 'p2' }, b: { componentId: 'c2', portId: 'p2' }, kind: 'slit_valve' },
      { id: 'pi-3', a: { componentId: 'c1', portId: 'p3' }, b: { componentId: 'c2', portId: 'p3' }, kind: 'slit_valve' },
    ],
    transferCapabilities: [],
  } as unknown as LayoutDocument;
}

function Harness() {
  const [layout, setLayout] = useState(makeLayout);
  const actions: ConnectionActions = {
    addPhysicalInterface: vi.fn(),
    removePhysicalInterface: id => setLayout(cur => ({ ...cur, physicalInterfaces: cur.physicalInterfaces.filter(e => e.id !== id) })),
    removePort: vi.fn(),
    addHoldingSite: vi.fn(),
    removeHoldingSite: vi.fn(),
    addTransferCapability: vi.fn(),
    removeTransferCapability: vi.fn(),
  };
  return <Connections layout={layout} selected={undefined} actions={actions} />;
}

describe('Connections row focus (#5063)', () => {
  it('moves focus to the next row, previous row, and empty text when removing interfaces', async () => {
    render(<Harness />);
    const section = screen.getByRole('region', { name: 'Physical Interface' });
    const mid = within(section).getByRole('button', { name: 'pi-2 삭제' });
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(within(section).getByRole('button', { name: 'pi-3 삭제' }));

    const last = within(section).getByRole('button', { name: 'pi-3 삭제' });
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(within(section).getByRole('button', { name: 'pi-1 삭제' }));

    const only = within(section).getByRole('button', { name: 'pi-1 삭제' });
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement).toBe(within(section).getByText('선언된 항목 없음'));
  });
});
