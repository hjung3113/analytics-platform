// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useDetachFocusFallback } from '../useDetachFocusFallback';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useDetachFocusFallback', () => {
  it('jsdom document.hasFocus() becomes true once a control is focused so inactive-window tests can stub it cleanly', () => {
    const { container } = render(<button type="button">Probe</button>);
    const btn = container.querySelector('button')!;
    btn.focus();
    expect(document.hasFocus()).toBe(true);
  });

  describe('detach mode (existing behaviour)', () => {
    it('calls onFallback when a focused watched control unmounts', () => {
      const onFallback = vi.fn();
      function Harness() {
        const [show, setShow] = useState(true);
        const watch = useDetachFocusFallback(onFallback);
        return (
          <div>
            {show && <button ref={watch} type="button" onClick={() => setShow(false)}>Go</button>}
          </div>
        );
      }
      render(<Harness />);
      const btn = screen.getByRole('button', { name: 'Go' });
      btn.focus();
      fireEvent.click(btn);
      expect(onFallback).toHaveBeenCalledTimes(1);
    });
  });

  describe('region mode', () => {
    function Descendant({
      mode,
      handoffTarget,
    }: {
      mode: 'remove' | 'disable' | 'handoff';
      handoffTarget?: React.RefObject<HTMLButtonElement | null>;
    }) {
      const [gone, setGone] = useState(false);
      useLayoutEffect(() => {
        if (gone && mode === 'handoff') {
          handoffTarget?.current?.focus();
        }
      }, [gone, mode, handoffTarget]);
      if (gone && mode !== 'disable') return null;
      return (
        <button
          type="button"
          disabled={gone && mode === 'disable'}
          onClick={() => setGone(true)}
        >
          Action
        </button>
      );
    }

    it('recovers focus to the region when only a descendant re-renders and removes the focused control', async () => {
      const onFallback = vi.fn();
      function Harness() {
        const regionRef = useRef<HTMLDivElement>(null);
        const watch = useDetachFocusFallback(() => {
          onFallback();
          regionRef.current?.focus({ preventScroll: true });
        }, { mode: 'region' });
        return (
          <div
            ref={node => {
              regionRef.current = node;
              watch(node);
            }}
            role="region"
            aria-label="Test region"
            tabIndex={-1}
          >
            <Descendant mode="remove" />
          </div>
        );
      }
      render(<Harness />);
      const btn = screen.getByRole('button', { name: 'Action' });
      btn.focus();
      fireEvent.click(btn);
      await flushMicrotasks();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Test region' }));
    });

    it('recovers focus when the browser reports focusout while it removes the control, as Chrome does (#4819)', async () => {
      const onFallback = vi.fn();
      function Harness() {
        const watch = useDetachFocusFallback(onFallback, { mode: 'region' });
        return <div ref={watch} data-testid="region" tabIndex={-1} />;
      }
      render(<Harness />);
      const button = document.createElement('button');
      screen.getByTestId('region').append(button);
      button.focus();
      // jsdom sends no event for a removed control. Chrome sends focusout first, while the control is still connected.
      button.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
      button.remove();
      await flushMicrotasks();
      expect(onFallback).toHaveBeenCalledTimes(1);
    });

    it('recovers focus when a focused control inside the region becomes natively disabled', async () => {
      const onFallback = vi.fn();
      function Harness() {
        const regionRef = useRef<HTMLDivElement>(null);
        const watch = useDetachFocusFallback(() => {
          onFallback();
          regionRef.current?.focus({ preventScroll: true });
        }, { mode: 'region' });
        return (
          <div
            ref={node => {
              regionRef.current = node;
              watch(node);
            }}
            role="region"
            aria-label="Disable region"
            tabIndex={-1}
          >
            <Descendant mode="disable" />
          </div>
        );
      }
      render(<Harness />);
      const btn = screen.getByRole('button', { name: 'Action' });
      btn.focus();
      fireEvent.click(btn);
      await flushMicrotasks();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Disable region' }));
    });

    it('lets a more specific hand-off of the same commit win', async () => {
      const onFallback = vi.fn();
      function Harness() {
        const regionRef = useRef<HTMLDivElement>(null);
        const betterRef = useRef<HTMLButtonElement>(null);
        const watch = useDetachFocusFallback(() => {
          onFallback();
          regionRef.current?.focus({ preventScroll: true });
        }, { mode: 'region' });
        return (
          <div
            ref={node => {
              regionRef.current = node;
              watch(node);
            }}
            role="region"
            aria-label="Handoff region"
            tabIndex={-1}
          >
            <Descendant mode="handoff" handoffTarget={betterRef} />
            <button ref={betterRef} type="button">Better target</button>
          </div>
        );
      }
      render(<Harness />);
      const btn = screen.getByRole('button', { name: 'Action' });
      btn.focus();
      fireEvent.click(btn);
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Better target' }));
    });

    it('does nothing when the person moved focus elsewhere before the control disappeared', async () => {
      const onFallback = vi.fn();
      let hide!: () => void;
      function Harness() {
        const [show, setShow] = useState(true);
        hide = () => setShow(false);
        const watch = useDetachFocusFallback(onFallback, { mode: 'region' });
        return (
          <>
            <div ref={watch} role="region" aria-label="Moved region" tabIndex={-1}>
              {show && <button type="button">Inside</button>}
            </div>
            <button type="button">Outside</button>
          </>
        );
      }
      render(<Harness />);
      screen.getByRole('button', { name: 'Inside' }).focus();
      screen.getByRole('button', { name: 'Outside' }).focus();
      act(() => hide());
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Outside' }));
    });

    it('does nothing after a deliberate blur to the document before the control disappears', async () => {
      const onFallback = vi.fn();
      let hide!: () => void;
      function Harness() {
        const [show, setShow] = useState(true);
        hide = () => setShow(false);
        const watch = useDetachFocusFallback(onFallback, { mode: 'region' });
        return (
          <div ref={watch} role="region" aria-label="Blur region" tabIndex={-1}>
            {show && <button type="button">Inside</button>}
          </div>
        );
      }
      render(<Harness />);
      const inside = screen.getByRole('button', { name: 'Inside' });
      inside.focus();
      inside.blur();
      // A person's blur and the answer that removes the control come in separate tasks.
      await flushMicrotasks();
      act(() => hide());
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    });

    it('does nothing when the window is inactive (document.hasFocus() is false)', async () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      const onFallback = vi.fn();
      let hide!: () => void;
      function Harness() {
        const [show, setShow] = useState(true);
        hide = () => setShow(false);
        const watch = useDetachFocusFallback(onFallback, { mode: 'region' });
        return (
          <div ref={watch} role="region" aria-label="Inactive region" tabIndex={-1}>
            {show && <button type="button">Inside</button>}
          </div>
        );
      }
      render(<Harness />);
      screen.getByRole('button', { name: 'Inside' }).focus();
      act(() => hide());
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
    });

    it('does nothing when the window blurs after focus was claimed', async () => {
      const onFallback = vi.fn();
      let hide!: () => void;
      function Harness() {
        const [show, setShow] = useState(true);
        hide = () => setShow(false);
        const watch = useDetachFocusFallback(onFallback, { mode: 'region' });
        return (
          <div ref={watch} role="region" aria-label="Blurred window region" tabIndex={-1}>
            {show && <button type="button">Inside</button>}
          </div>
        );
      }
      render(<Harness />);
      screen.getByRole('button', { name: 'Inside' }).focus();
      fireEvent(window, new Event('blur'));
      act(() => hide());
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
    });

    it('keeps the trigger claim for a portal named by aria-controls, does not steal while open, and falls back when the portal closes after the trigger went', async () => {
      const onFallback = vi.fn();
      let removeTrigger!: () => void;
      let closePortal!: () => void;
      function Harness() {
        const [showTrigger, setShowTrigger] = useState(true);
        const [portalOpen, setPortalOpen] = useState(false);
        removeTrigger = () => setShowTrigger(false);
        closePortal = () => setPortalOpen(false);
        const regionRef = useRef<HTMLDivElement>(null);
        const watch = useDetachFocusFallback(() => {
          onFallback();
          regionRef.current?.focus({ preventScroll: true });
        }, { mode: 'region' });
        return (
          <>
            <div
              ref={node => {
                regionRef.current = node;
                watch(node);
              }}
              role="region"
              aria-label="Portal region"
              tabIndex={-1}
            >
              {showTrigger && (
                <button
                  type="button"
                  aria-controls="owned-menu-1"
                  onClick={() => setPortalOpen(true)}
                >
                  Open menu
                </button>
              )}
            </div>
            {portalOpen && createPortal(
              <div id="owned-menu-1" role="menu">
                <button type="button" role="menuitem">Export CSV</button>
              </div>,
              document.body,
            )}
          </>
        );
      }
      render(<Harness />);
      const trigger = screen.getByRole('button', { name: 'Open menu' });
      trigger.focus();
      fireEvent.click(trigger);
      const item = screen.getByRole('menuitem', { name: 'Export CSV' });
      item.focus();

      // Trigger disappears while focus is still in the owned portal: do NOT steal focus yet.
      act(() => removeTrigger());
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(item);

      // Portal closes without restoring focus (trigger is gone): fallback runs.
      act(() => closePortal());
      await waitFor(() => expect(onFallback).toHaveBeenCalledTimes(1));
      expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Portal region' }));
    });

    it('ends the claim when focus enters a foreign portal (C10)', async () => {
      const onFallback = vi.fn();
      let removeTrigger!: () => void;
      let closeForeign!: () => void;
      function Harness() {
        const [showTrigger, setShowTrigger] = useState(true);
        const [foreignOpen, setForeignOpen] = useState(true);
        removeTrigger = () => setShowTrigger(false);
        closeForeign = () => setForeignOpen(false);
        const watch = useDetachFocusFallback(onFallback, { mode: 'region' });
        return (
          <>
            <div ref={watch} role="region" aria-label="Owner region" tabIndex={-1}>
              {showTrigger && <button type="button" aria-controls="owned-menu-2">Trigger</button>}
            </div>
            {foreignOpen && createPortal(
              <div id="foreign-menu" role="menu">
                <button type="button" role="menuitem">Foreign item</button>
              </div>,
              document.body,
            )}
          </>
        );
      }
      render(<Harness />);
      screen.getByRole('button', { name: 'Trigger' }).focus();
      screen.getByRole('menuitem', { name: 'Foreign item' }).focus();
      act(() => removeTrigger());
      act(() => closeForeign());
      await flushMicrotasks();
      expect(onFallback).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    });

    it('works under StrictMode and cleans up DOM listeners and MutationObserver on unmount', async () => {
      const addSpy = vi.spyOn(document, 'addEventListener');
      const removeSpy = vi.spyOn(document, 'removeEventListener');
      const onFallback = vi.fn();
      function Harness() {
        const regionRef = useRef<HTMLDivElement>(null);
        const watch = useDetachFocusFallback(() => {
          onFallback();
          regionRef.current?.focus({ preventScroll: true });
        }, { mode: 'region' });
        return (
          <div
            ref={node => {
              regionRef.current = node;
              watch(node);
            }}
            role="region"
            aria-label="Strict region"
            tabIndex={-1}
          >
            <Descendant mode="remove" />
          </div>
        );
      }
      const { unmount } = render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );
      const btn = screen.getByRole('button', { name: 'Action' });
      btn.focus();
      fireEvent.click(btn);
      await flushMicrotasks();
      expect(onFallback).toHaveBeenCalledTimes(1);

      unmount();
      const focusinAdds = addSpy.mock.calls.filter(([type]) => type === 'focusin').length;
      const focusinRemoves = removeSpy.mock.calls.filter(([type]) => type === 'focusin').length;
      const focusoutAdds = addSpy.mock.calls.filter(([type]) => type === 'focusout').length;
      const focusoutRemoves = removeSpy.mock.calls.filter(([type]) => type === 'focusout').length;
      expect(focusinRemoves).toBe(focusinAdds);
      expect(focusoutRemoves).toBe(focusoutAdds);
    });
  });
});
