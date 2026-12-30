import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayout } from '../DockLayout';
import type { DockNode } from '../schema';
import { installResizeObserver } from './harness';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); });

function SingleGroupWithHeaderButton({ initialMode = 'disable' }: { initialMode?: 'disable' | 'fieldset' }) {
  const [disabled, setDisabled] = useState(false);
  const [layout, setLayout] = useState<DockNode>({ type: 'group', panels: ['trend'], active: 'trend' });
  const button = (
    <button
      type="button"
      disabled={initialMode === 'disable' ? disabled : false}
      onClick={() => { setDisabled(true); }}
    >
      Pan left
    </button>
  );
  return (
    <I18nProvider>
      <button type="button">Outside</button>
      <div className="h-[600px] w-[900px]">
        <DockLayout
          label="테스트 배치"
          separatorLabel={() => '경계'}
          panels={[{ id: 'trend', title: '추세', render: () => <div>plot</div> }]}
          layout={layout}
          onLayoutChange={setLayout}
          renderTab={(id, state) => <span>{id}:{state.groupFocused ? 'focus' : 'blur'}</span>}
          renderGroupActions={() => (
            <div data-dock-group-actions>
              {initialMode === 'fieldset' ? <fieldset disabled={disabled}>{button}</fieldset> : button}
            </div>
          )}
        />
      </div>
    </I18nProvider>
  );
}

/** Chromium takes the focus from a disabled control; jsdom leaves it there. Moving the node clears it without another event. */
function dropFocus(control: HTMLElement) {
  const place = control.nextSibling;
  const parent = control.parentElement!;
  control.remove();
  parent.insertBefore(control, place);
  expect(document.body).toHaveFocus();
}

describe('DockLayout group focus', () => {
  it('keeps dv-active-group without mutating class when a focused header button disables itself', async () => {
    render(<SingleGroupWithHeaderButton initialMode="disable" />);
    const button = await screen.findByRole('button', { name: 'Pan left' });
    const group = document.querySelector<HTMLElement>('[data-dock-group]')!;

    act(() => { button.focus(); });
    expect(group).toHaveClass('dv-active-group');
    expect(screen.getByText('trend:focus')).toBeInTheDocument();

    fireEvent.click(button);
    expect(button).toBeDisabled();

    const classMutations: MutationRecord[] = [];
    const mo = new MutationObserver(records => { classMutations.push(...records); });
    mo.observe(group, { attributes: true, attributeFilter: ['class'] });

    // Chromium asynchronously dispatches focusout with relatedTarget=null after disabling the focused button.
    act(() => {
      button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });
    await Promise.resolve();
    mo.disconnect();

    expect(classMutations).toHaveLength(0);
    expect(group).toHaveClass('dv-active-group');
    expect(screen.getByText('trend:focus')).toBeInTheDocument();

    // Once focus actually lands on another control outside the dock, the group releases focus.
    // Only the document focusin listener sees this: the disabled button is no longer focused, so the dock gets no blur.
    const outside = screen.getByRole('button', { name: 'Outside' });
    dropFocus(button);
    act(() => { outside.focus(); });
    expect(group).not.toHaveClass('dv-active-group');
    expect(screen.getByText('trend:blur')).toBeInTheDocument();
  });

  it.each([
    { name: 'a disabled outer header button', outer: 'disabled' },
    { name: 'an enabled outer header button', outer: 'enabled' },
  ])('keeps only the nearest dock active when focus moves from $name to a tab in a nested dock', async ({ outer }) => {
    function Nested() {
      const [disabled, setDisabled] = useState(false);
      const innerLayout: DockNode = { type: 'group', panels: ['inner'], active: 'inner' };
      return (
        <I18nProvider>
          <div className="h-[600px] w-[900px]">
            <DockLayout
              label="바깥 배치"
              separatorLabel={() => '경계'}
              panels={[{
                id: 'outer', title: '바깥', render: () => (
                  <div className="h-[300px] w-[600px]">
                    <DockLayout label="안쪽 배치" separatorLabel={() => '경계'} layout={innerLayout} onLayoutChange={() => {}}
                      panels={[{ id: 'inner', title: '안쪽', render: () => <div>inner plot</div> }]}
                      renderTab={(id, state) => <span>{id}:{state.groupFocused ? 'focus' : 'blur'}</span>} />
                  </div>
                ),
              }]}
              layout={{ type: 'group', panels: ['outer'], active: 'outer' }} onLayoutChange={() => {}}
              renderTab={(id, state) => <span>{id}:{state.groupFocused ? 'focus' : 'blur'}</span>}
              renderGroupActions={() => (
                <div data-dock-group-actions>
                  <button type="button" disabled={outer === 'disabled' ? disabled : false} onClick={() => { setDisabled(true); }}>Pan left</button>
                </div>
              )}
            />
          </div>
        </I18nProvider>
      );
    }
    render(<Nested />);
    const button = await screen.findByRole('button', { name: 'Pan left' });
    const innerTab = await screen.findByText('inner:blur');
    const innerGroup = innerTab.closest<HTMLElement>('[data-dock-group]')!;
    const outerGroup = innerGroup.closest<HTMLElement>('[data-dock-layout]')!.closest<HTMLElement>('[data-dock-group]')!;

    act(() => { button.focus(); });
    expect(outerGroup).toHaveClass('dv-active-group');
    expect(screen.getByText('outer:focus')).toBeInTheDocument();

    if (outer === 'disabled') {
      fireEvent.click(button);
      act(() => { button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })); });
      expect(outerGroup).toHaveClass('dv-active-group');

      // The disabled button is no longer focused, so the dock gets no blur: only the document focusin can release the outer group.
      dropFocus(button);
      act(() => { innerTab.closest<HTMLElement>('[data-tab-panel-id]')?.focus(); });
    } else {
      // Before any focusin reaches the inner tab, only the outer dock's blur can release the outer group.
      act(() => { button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: innerTab })); });
      expect(outerGroup).not.toHaveClass('dv-active-group');
      expect(screen.getByText('outer:blur')).toBeInTheDocument();
    }

    if (outer === 'enabled') {
      act(() => { innerTab.closest<HTMLElement>('[data-tab-panel-id]')?.focus(); });
    }

    expect(innerGroup).toHaveClass('dv-active-group');
    expect(screen.getByText('inner:focus')).toBeInTheDocument();
    expect(outerGroup).not.toHaveClass('dv-active-group');
    expect(screen.getByText('outer:blur')).toBeInTheDocument();
  });

  it('keeps dv-active-group without mutating class when a focused header button is disabled by a fieldset', async () => {
    render(<SingleGroupWithHeaderButton initialMode="fieldset" />);
    const button = await screen.findByRole('button', { name: 'Pan left' });
    const group = document.querySelector<HTMLElement>('[data-dock-group]')!;

    act(() => { button.focus(); });
    expect(group).toHaveClass('dv-active-group');

    fireEvent.click(button);
    expect(button).toBeDisabled();

    const classMutations: MutationRecord[] = [];
    const mo = new MutationObserver(records => { classMutations.push(...records); });
    mo.observe(group, { attributes: true, attributeFilter: ['class'] });

    act(() => {
      button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });
    await Promise.resolve();
    mo.disconnect();

    expect(classMutations).toHaveLength(0);
    expect(group).toHaveClass('dv-active-group');
  });

  it('clears dv-active-group when focus moves directly outside the dock or an enabled button blurs', async () => {
    render(<SingleGroupWithHeaderButton initialMode="disable" />);
    const button = await screen.findByRole('button', { name: 'Pan left' });
    const outside = screen.getByRole('button', { name: 'Outside' });
    const group = document.querySelector<HTMLElement>('[data-dock-group]')!;

    act(() => { button.focus(); });
    expect(group).toHaveClass('dv-active-group');

    act(() => { button.blur(); });
    expect(group).not.toHaveClass('dv-active-group');

    act(() => { button.focus(); });
    expect(group).toHaveClass('dv-active-group');

    act(() => { outside.focus(); });
    expect(group).not.toHaveClass('dv-active-group');
  });
});
