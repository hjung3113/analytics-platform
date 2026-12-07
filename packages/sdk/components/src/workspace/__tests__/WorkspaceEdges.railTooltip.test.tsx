import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceEdges, type WorkspaceEdgeItem } from '../WorkspaceEdges';

const item = (id: string): WorkspaceEdgeItem => ({ id, title: id, summary: '' });
const rail = (items: WorkspaceEdgeItem[]) => <WorkspaceEdges edge="left" items={items} label="rail" peekId={null} onPeek={() => {}} onTooltipEscape={() => {}} />;
const offsetOf = async () => {
  const popper = (await screen.findByRole('tooltip')).closest<HTMLElement>('[data-radix-popper-content-wrapper]');
  return () => popper?.style.transform ?? '';
};

describe('left rail tooltip offset (#3705)', () => {
  afterEach(() => { cleanup(); document.documentElement.style.fontSize = ''; });
  it.each([
    { id: 'a', offset: 43 },
    { id: 'b', offset: 4 },
  ])('measures the $id item top in rem: $offset px under a 20px root, the 36px header fixed', async ({ id, offset }) => {
    document.documentElement.style.fontSize = '20px';
    render(rail([item('a'), item('b')]));
    await userEvent.hover(screen.getByRole('button', { name: id }));
    const transform = await offsetOf();
    await waitFor(() => expect(transform()).toMatch(new RegExp(`, ${offset}px\\)$`)));
  });
  it('follows the trigger when items are added in front of it while its tooltip is open', async () => {
    const { rerender } = render(rail([item('a')]));
    await userEvent.hover(screen.getByRole('button', { name: 'a' }));
    const transform = await offsetOf();
    await waitFor(() => expect(transform()).toMatch(/, 44px\)$/));
    rerender(rail([item('b'), item('c'), item('a')]));
    expect(screen.getByRole('tooltip')).toHaveTextContent('a');
    await waitFor(() => expect((screen.getByRole('tooltip').closest<HTMLElement>('[data-radix-popper-content-wrapper]'))?.style.transform).toMatch(/, 4px\)$/));
  });
});
