import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FormLayout } from '../../index';

afterEach(() => vi.unstubAllGlobals());

describe('FormLayout', () => {
  it('centers the standard card and separates the trailing, right-aligned actions', () => {
    const { container } = render(
      <FormLayout actions={<button type="submit">Send</button>}>
        <input aria-label="Reason" />
      </FormLayout>,
    );

    const card = container.firstElementChild;
    const field = screen.getByRole('textbox', { name: 'Reason' });
    const actions = screen.getByRole('button', { name: 'Send' }).parentElement;
    expect(card).toHaveClass('mx-auto', 'max-w-4xl', 'elevation-panel', 'bg-surface-card', 'p-4');
    expect(actions).toHaveClass('justify-end', 'border-t', 'border-border-subtle', 'pt-4');
    expect(card?.lastElementChild).toBe(actions);
    expect(field.compareDocumentPosition(actions!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('puts the summary and its actions after the main column in the sticky 2:1 layout', () => {
    const { container } = render(
      <FormLayout
        header={<input aria-label="Target" />}
        summary={<input aria-label="Reason" />}
        actions={<button type="submit">Send</button>}
      >
        <input aria-label="Options" />
      </FormLayout>,
    );

    const summary = container.querySelector<HTMLElement>('[data-form-layout-summary]')!;
    const main = screen.getByRole('textbox', { name: 'Options' });
    const header = screen.getByRole('textbox', { name: 'Target' });
    expect(container.firstElementChild).not.toHaveClass('max-w-4xl');
    expect(summary).toHaveClass('lg:sticky', 'lg:top-[calc(var(--page-sticky-offset,0px)+1rem)]');
    expect(summary.parentElement).toHaveClass('lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]');
    expect(summary.parentElement).not.toContainElement(header);
    expect(header.compareDocumentPosition(main)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(main.compareDocumentPosition(summary)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(summary).getByRole('textbox', { name: 'Reason' })).toBeInTheDocument();
    expect(within(summary).getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });

  it('omits the summary column when the slot is absent', () => {
    const { container } = render(
      <FormLayout actions={<button type="submit">Send</button>}>
        <input aria-label="Reason" />
      </FormLayout>,
    );

    expect(container.querySelector('[data-form-layout-summary]')).not.toBeInTheDocument();
  });

  it('bounds the sticky summary to the visible viewport below the page chrome', () => {
    const { container } = render(
      <FormLayout summary={<p>Summary</p>} actions={<button type="submit">Send</button>}>
        <input aria-label="Options" />
      </FormLayout>,
    );

    expect(container.querySelector('[data-form-layout-summary]')).toHaveClass(
      'lg:max-h-[calc(100dvh-var(--page-sticky-offset,0px)-1rem)]', 'lg:overflow-y-auto',
    );
  });

  it('fits the sticky summary to the nearest scroll area as that area changes height', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('innerHeight', 900);
    const observe = vi.fn();
    let resize!: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe = observe;
      disconnect() {}
    });
    const scrollArea = document.createElement('div');
    scrollArea.style.overflowY = 'auto';
    let height = 856;
    Object.defineProperty(scrollArea, 'clientHeight', { get: () => height });
    const outer = document.createElement('div');
    outer.style.overflowY = 'auto';
    Object.defineProperty(outer, 'clientHeight', { value: 900 });
    outer.append(scrollArea);
    document.body.append(outer);
    try {
      render(
        <div data-platform-page="" style={{ '--page-sticky-offset': '50px' } as React.CSSProperties}>
          <FormLayout summary={<p>Summary</p>} actions={<button type="submit">Send</button>}>
            <input aria-label="Options" />
          </FormLayout>
        </div>,
        { container: scrollArea },
      );
      const summary = scrollArea.querySelector<HTMLElement>('[data-form-layout-summary]')!;
      expect(summary.style.maxHeight).toBe('790px');
      expect(observe).toHaveBeenCalledWith(scrollArea);
      height = 900;
      resize();
      expect(summary.style.maxHeight).toBe('834px');
    } finally {
      outer.remove();
    }
  });

  it('uses the window height when the document scrolls and drops the cap below lg', () => {
    const desktop = { matches: true };
    vi.stubGlobal('matchMedia', () => desktop);
    vi.stubGlobal('innerHeight', 900);
    const { container } = render(
      <FormLayout summary={<p>Summary</p>} actions={<button type="submit">Send</button>}>
        <input aria-label="Options" />
      </FormLayout>,
    );
    const summary = container.querySelector<HTMLElement>('[data-form-layout-summary]')!;
    expect(summary).toHaveClass('lg:max-h-[calc(100dvh-var(--page-sticky-offset,0px)-1rem)]');
    expect(summary.style.maxHeight).toBe('884px');
    vi.stubGlobal('innerHeight', 720);
    fireEvent.resize(window);
    expect(summary.style.maxHeight).toBe('704px');
    desktop.matches = false;
    fireEvent.resize(window);
    expect(summary.style.maxHeight).toBe('');
  });
});
