// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MenuQuery } from '@ap/contracts';
import { useQueryDraft } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { fixtureHierarchy } from '../hierarchy.fixtures';
import { answer, renderOverview } from '../test-support';
import { drawn } from '../../../shared/test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(cleanup);

const types = () => screen.queryAllByRole('treeitem').filter(node => node.getAttribute('aria-level') === '1').map(node => node.getAttribute('data-id'));

it('changes the step-one legend and hierarchy together when the applied equipment group changes', async () => {
  function ChangeGroup() {
    const draft = useQueryDraft();
    return <>
      <button onClick={() => draft.setDraftGlobal({ roomNames: ['CVD'] })}>Choose CVD group</button>
      <button onClick={() => draft.apply()}>Apply group</button>
    </>;
  }
  const respond = (request: MenuQuery) => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.hierarchy') return response;
    return { ...response, data: fixtureHierarchy.filter(type =>
      type.id === 'PM' || (request.context.roomNames?.includes('CVD') && type.id === 'LK')) };
  };
  const legend = () => within(screen.getByRole('region', { name: 'hw-current' }));
  await renderOverview('', respond, { children: <ChangeGroup />, realChart: 'hw-current' });
  expect(types()).toEqual(['PM']);
  expect(legend().getByRole('checkbox', { name: /^PM\b/ })).toBeTruthy();
  expect(legend().queryByRole('checkbox', { name: /^LK\b/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Choose CVD group' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply group' }));
  await drawn(() => {
    expect(types()).toEqual(['PM', 'LK']);
    expect(legend().getByRole('checkbox', { name: /^PM\b/ })).toBeTruthy();
    expect(legend().getByRole('checkbox', { name: /^LK\b/ })).toBeTruthy();
  });
});
