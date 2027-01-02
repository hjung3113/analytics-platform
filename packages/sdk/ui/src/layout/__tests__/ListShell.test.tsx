import { render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { describe, expect, it, vi } from 'vitest';
import { SearchInput } from '../../forms/SearchInput';
import { ListShell } from '../ListShell';
import { ShellHeader } from '../ShellHeader';

/** Actions that render elsewhere (a host-owned primary action portals into the page header). */
function PortaledAction() {
  return createPortal(<button type="button">Create</button>, document.body);
}

const header = (container: HTMLElement) => container.querySelector('[data-shell-header="toolbar"]');

// #2455: a host that owns the page title leaves the toolbar with portaled actions only, which drew an empty 50px row.
describe('ListShell toolbar', () => {
  it('defaults the toolbar action search to toolbar size', () => {
    render(<ListShell toolbar={{ actions: <SearchInput aria-label="List search" onValueChange={vi.fn()} /> }} list={<p>rows</p>} />);

    expect(screen.getByRole('searchbox', { name: 'List search' })).toHaveAttribute('data-size', 'toolbar');
  });

  it('collapses an actions-only toolbar whose actions render nothing in place', () => {
    const { container } = render(<ListShell toolbar={{ actions: <PortaledAction /> }} list={<p>rows</p>} />);
    expect(header(container)).toHaveClass('has-[[data-shell-header-actions]:empty]:hidden');
    expect(container.querySelector('[data-shell-header-actions]')).toBeEmptyDOMElement();
  });

  it('draws no toolbar row when the toolbar has no title, subtitle or actions', () => {
    const { container } = render(<ListShell toolbar={{}} list={<p>rows</p>} />);
    expect(header(container)).toBeNull();
  });

  it('keeps a toolbar with a title or visible actions as it was', () => {
    const { container } = render(<ListShell toolbar={{ title: 'Inbox', actions: <button type="button">Sort</button> }} list={<p>rows</p>} />);
    expect(header(container)).not.toHaveClass('has-[[data-shell-header-actions]:empty]:hidden');
    expect(header(container)).toHaveTextContent('Inbox');
  });
});

it('draws the notice between the toolbar rows and the box that scrolls the list', () => {
  const shell = (notice?: string) => <ListShell toolbar={{ title: 'Inbox' }} tabs={<p>tabs</p>} notice={notice && <p>{notice}</p>} list={<p>rows</p>} />;
  const { rerender } = render(shell('failed'));
  const rows = screen.getByText('rows').parentElement as HTMLElement;
  const notice = screen.getByText('failed');
  expect(rows).toHaveClass('overflow-y-auto');
  expect(rows).not.toContainElement(notice);
  expect(notice.previousElementSibling).toContainElement(screen.getByText('tabs'));
  expect(notice.nextElementSibling).toBe(rows);
  // The box keeps its element and with it the row at the top of the view.
  rows.scrollTop = 120;
  rerender(shell());
  expect(screen.getByText('rows').parentElement).toBe(rows);
  expect(rows.scrollTop).toBe(120);
});

// #2482: toolbars and shell heads are canvas bands their owner marks; the detail-panel header is not.
describe('canvas band marker', () => {
  it('marks the toolbar and the tab row, not a drawer header', () => {
    const { container } = render(<ListShell toolbar={{ title: 'Inbox' }} tabs={<span>tabs</span>} list={<p>rows</p>} />);
    expect(header(container)).toHaveAttribute('data-canvas-band');
    expect(container.querySelector('[data-list-shell-tabs]')).toHaveAttribute('data-canvas-band');
    const drawer = render(<ShellHeader variant="drawer" title="Detail" />).container.querySelector('[data-shell-header="drawer"]');
    expect(drawer).not.toHaveAttribute('data-canvas-band');
  });
});
