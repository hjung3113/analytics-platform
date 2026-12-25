// @vitest-environment jsdom
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePlatform, type MenuPlatform } from '@ap/kernel';
import { renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

let platform: MenuPlatform;
function Probe() { platform = usePlatform(); return null; }
/** Two fixed roles and a pinned catalog panel: what stays open through another period. */
const slots = ['tree', 'current', 'donut'];
const section = (slot: string) => screen.getByRole('region', { name: `panel ${slot}` });

/** The body itself, inside the frame that turns a panel the Registry knows. */
const body = (panel: HTMLElement) => { const last = panel.lastElementChild; return last?.getAttribute('tabindex') === '-1' ? last.firstElementChild : last; };

/** What a body keeps for itself, such as a table view or a zoom, belongs to the period it was set in (#4493). A period read before answers at once, so the workspace stays. */
it('starts the body of every panel that stays open afresh on a period read before, and not on a page condition', async () => {
  await renderOverview('&pins=donut', undefined, { children: <Probe /> });
  const { from } = platform.global;
  const period = async (next: string | null) => { act(() => platform.setGlobal({ from: next })); await settle(); };
  await period('2026-09-25T09:00:00');
  const sections = slots.map(section), bodies = sections.map(body);
  const kept = () => slots.filter((_, index) => body(sections[index]!) === bodies[index]);
  act(() => platform.setPage({ verdict: 'over' }));
  await settle();
  expect(kept()).toEqual(slots);
  await period(from);
  expect(slots.filter((slot, index) => section(slot) === sections[index])).toEqual(slots);
  expect(kept()).toEqual([]);
});
