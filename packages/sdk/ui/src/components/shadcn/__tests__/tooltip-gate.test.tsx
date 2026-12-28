import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransientOverlayScope } from '../../TransientOverlayScope';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../tooltip';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const tips = () => [...document.querySelectorAll('[role=tooltip]')].map(n => n.textContent);

function pointer(kind: 'pointerOver' | 'pointerMove' | 'pointerLeave' | 'pointerOut' | 'pointerDown', target: Element, pointerType: 'mouse' | 'touch' = 'mouse') {
  const event = createEvent[kind](target);
  Object.defineProperties(event, {
    pointerType: { value: pointerType },
    clientX: { value: 5 },
    clientY: { value: 5 },
  });
  fireEvent(target, event);
}

const hover = (target: Element) => {
  pointer('pointerOver', target, 'mouse');
  pointer('pointerMove', target, 'mouse');
};
const leave = (target: Element) => {
  pointer('pointerLeave', target, 'mouse');
  pointer('pointerOut', target, 'mouse');
};

function ConditionalTooltip({
  label,
  content,
  show,
  disableHoverableContent,
  onPointerMove,
  onPointerLeave,
  onFocus,
  onBlur,
}: {
  label: string;
  content: string;
  show: boolean;
  disableHoverableContent?: boolean;
  onPointerMove?: React.PointerEventHandler<HTMLButtonElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLButtonElement>;
  onFocus?: React.FocusEventHandler<HTMLButtonElement>;
  onBlur?: React.FocusEventHandler<HTMLButtonElement>;
}) {
  return (
    <Tooltip disableHoverableContent={disableHoverableContent}>
      <TooltipTrigger
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {label}
      </TooltipTrigger>
      {show && <TooltipContent>{content}</TooltipContent>}
    </Tooltip>
  );
}

for (const scoped of [false, true]) {
  const label = scoped ? 'Tooltip content gate [scoped]' : 'Tooltip content gate';
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    scoped ? <TransientOverlayScope active keepModals>{children}</TransientOverlayScope> : <>{children}</>;

  describe(label, () => {
    it('1. hover and focus without content leave another open tooltip alone', () => {
      render(
        <Wrapper>
          <TooltipProvider>
            <ConditionalTooltip label="A" content="Tip A" show={false} />
            <ConditionalTooltip label="B" content="Tip B" show={true} />
          </TooltipProvider>
        </Wrapper>,
      );

      const a = screen.getByRole('button', { name: 'A' });
      const b = screen.getByRole('button', { name: 'B' });
      // Hovering A without content leaves focused B open.
      act(() => { b.focus(); });
      expect(tips()).toEqual(['Tip B']);
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip B']);

      // Focusing A without content leaves hovered B open.
      act(() => { b.blur(); });
      hover(b);
      wait(1000);
      expect(tips()).toEqual(['Tip B']);
      act(() => { a.focus(); });
      expect(tips()).toEqual(['Tip B']);
    });

    it('2. content removed during the delay cancels open and keeps the other tooltip', () => {
      function Harness() {
        const [showA, setShowA] = useState(true);
        return (
          <Wrapper>
            <button type="button" onClick={() => setShowA(false)}>hide-a</button>
            <TooltipProvider>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
            </TooltipProvider>
            <TooltipProvider>
              <ConditionalTooltip label="B" content="Tip B" show={true} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const b = screen.getByRole('button', { name: 'B' });

      act(() => { b.focus(); });
      expect(tips()).toEqual(['Tip B']);

      hover(a);
      wait(300);
      fireEvent.click(screen.getByRole('button', { name: 'hide-a' }));
      wait(1000);

      expect(tips()).toEqual(['Tip B']);
    });

    it('4. content arrives under a still pointer: opens at once, same element', () => {
      function Harness() {
        const [showA, setShowA] = useState(false);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(true)}>show-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });

      hover(a);
      wait(1000);
      expect(tips()).toEqual([]);

      fireEvent.click(screen.getByRole('button', { name: 'show-a' }));
      expect(tips()).toEqual(['Tip A']);
      expect(screen.getByRole('button', { name: 'A' })).toBe(a);
    });

    it('5a. Escape dismissal on an open tooltip survives content removal and return until pointer leaves', () => {
      function Harness() {
        const [showA, setShowA] = useState(true);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(tips()).toEqual([]);

      fireEvent.click(toggle); // remove
      fireEvent.click(toggle); // return
      wait(1000);
      expect(tips()).toEqual([]);

      leave(a);
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);
    });

    it('5b. press dismissal on an open tooltip survives content removal and return until pointer leaves', () => {
      function Harness() {
        const [showA, setShowA] = useState(true);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);

      pointer('pointerDown', a);
      fireEvent.pointerUp(document);
      fireEvent.click(a);
      expect(tips()).toEqual([]);

      fireEvent.click(toggle); // remove
      fireEvent.click(toggle); // return
      wait(1000);
      expect(tips()).toEqual([]);

      leave(a);
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);
    });

    it('5c. scroll dismissal and another-tooltip dismissal spend the held hover across content removal and return', () => {
      function Harness() {
        const [showA, setShowA] = useState(true);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
              <ConditionalTooltip label="B" content="Tip B" show={true} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const b = screen.getByRole('button', { name: 'B' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      // Scroll dismissal
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);
      fireEvent.scroll(document);
      expect(tips()).toEqual([]);
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      wait(1000);
      expect(tips()).toEqual([]);

      // Another-tooltip dismissal
      leave(a);
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);
      act(() => { b.focus(); });
      expect(tips()).toEqual(['Tip B']);
      act(() => { b.blur(); });
      expect(tips()).toEqual([]);
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      wait(1000);
      expect(tips()).toEqual([]);
    });

    it('6. keyboard focus held while content goes and returns shows the text again', () => {
      function Harness() {
        const [showA, setShowA] = useState(true);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      act(() => { a.focus(); });
      expect(tips()).toEqual(['Tip A']);

      fireEvent.click(toggle); // remove
      expect(tips()).toEqual([]);

      fireEvent.click(toggle); // return
      expect(tips()).toEqual(['Tip A']);
    });

    it('7a. touch never opens and two ordinary tooltips still replace each other', () => {
      function Harness() {
        const [showA, setShowA] = useState(false);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(true)}>show-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
              <ConditionalTooltip label="P" content="Tip P" show={true} />
              <ConditionalTooltip label="Q" content="Tip Q" show={true} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const p = screen.getByRole('button', { name: 'P' });
      const q = screen.getByRole('button', { name: 'Q' });

      pointer('pointerMove', a, 'touch');
      fireEvent.click(screen.getByRole('button', { name: 'show-a' }));
      wait(1000);
      expect(tips()).toEqual([]);

      act(() => { p.focus(); });
      expect(tips()).toEqual(['Tip P']);
      hover(q);
      wait(1000);
      expect(tips()).toEqual(['Tip Q']);
    });

    it('7b. StrictMode keeps the same gate behavior', () => {
      function Harness() {
        const [showA, setShowA] = useState(false);
        return (
          <StrictMode>
            <Wrapper>
              <TooltipProvider>
                <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
                <ConditionalTooltip label="A" content="Tip A" show={showA} />
                <ConditionalTooltip label="B" content="Tip B" show={true} />
              </TooltipProvider>
            </Wrapper>
          </StrictMode>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const b = screen.getByRole('button', { name: 'B' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      act(() => { b.focus(); });
      expect(tips()).toEqual(['Tip B']);
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip B']);

      fireEvent.click(toggle); // show A under held hover
      wait(1000);
      expect(tips()).toEqual(['Tip A']);

      fireEvent.click(toggle); // hide A
      expect(tips()).toEqual([]);
    });

    it('8. consumer pointer and focus handlers run for real events only, not synthetic gate leave/enter', () => {
      const onPointerMove = vi.fn();
      const onPointerLeave = vi.fn();
      const onFocus = vi.fn();
      const onBlur = vi.fn();

      function Harness() {
        const [showA, setShowA] = useState(false);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
              <ConditionalTooltip
                label="A"
                content="Tip A"
                show={showA}
                onPointerMove={onPointerMove}
                onPointerLeave={onPointerLeave}
                onFocus={onFocus}
                onBlur={onBlur}
              />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      hover(a);
      expect(onPointerMove).toHaveBeenCalledTimes(1);
      expect(onPointerLeave).toHaveBeenCalledTimes(0);

      fireEvent.click(toggle); // show -> synthetic replay of pointerMove
      wait(1000);
      expect(tips()).toEqual(['Tip A']);
      expect(onPointerMove).toHaveBeenCalledTimes(1);

      fireEvent.click(toggle); // hide -> synthetic pointerLeave & blur
      expect(tips()).toEqual([]);
      expect(onPointerLeave).toHaveBeenCalledTimes(0);
      expect(onBlur).toHaveBeenCalledTimes(0);

      leave(a);
      expect(onPointerLeave).toHaveBeenCalledTimes(1);

      act(() => { a.focus(); });
      expect(onFocus).toHaveBeenCalledTimes(1);
      fireEvent.click(toggle); // show -> synthetic replay of focus
      expect(tips()).toEqual(['Tip A']);
      expect(onFocus).toHaveBeenCalledTimes(1);

      fireEvent.click(toggle); // hide -> synthetic blur
      expect(tips()).toEqual([]);
      expect(onBlur).toHaveBeenCalledTimes(0);
    });

    it('keeps hoverable content grace area open when pointer leaves trigger into content', () => {
      render(
        <Wrapper>
          <TooltipProvider>
            <ConditionalTooltip label="A" content="Tip A" show={true} />
          </TooltipProvider>
        </Wrapper>,
      );

      const a = screen.getByRole('button', { name: 'A' });
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);

      // Leaving trigger while hoverable content is enabled leaves closing to the content grace area.
      leave(a);
      expect(tips()).toEqual(['Tip A']);
    });

    it('C5: late content opens when keyboard focus is on a focusable child of a non-focusable asChild trigger', () => {
      function Harness() {
        const [show, setShow] = useState(false);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShow(true)}>show</button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <button type="button">Apply</button>
                  </span>
                </TooltipTrigger>
                {show && <TooltipContent>Apply hint</TooltipContent>}
              </Tooltip>
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const apply = screen.getByRole('button', { name: 'Apply' });
      act(() => { apply.focus(); });
      expect(tips()).toEqual([]);

      fireEvent.click(screen.getByRole('button', { name: 'show' }));
      expect(tips()).toEqual(['Apply hint']);
    });

    it.each(['button', 'asChild'] as const)('C9: runs React 19 callback ref cleanup on unmount (%s)', kind => {
      const refCleanup = vi.fn();
      const ref = vi.fn(() => refCleanup);

      const view = render(
        <Wrapper>
          <TooltipProvider>
            <Tooltip>
              {kind === 'button' ? (
                <TooltipTrigger ref={ref}>A</TooltipTrigger>
              ) : (
                <TooltipTrigger ref={ref} asChild>
                  <button type="button">A</button>
                </TooltipTrigger>
              )}
              <TooltipContent>Tip A</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </Wrapper>,
      );

      const a = screen.getByRole('button', { name: 'A' });
      expect(ref).toHaveBeenCalledWith(a);
      expect(refCleanup).not.toHaveBeenCalled();

      view.unmount();
      expect(refCleanup).toHaveBeenCalledTimes(1);
    });

    it('C11: pointer move after Escape, content removal and return stays closed until pointer leaves', () => {
      function Harness() {
        const [showA, setShowA] = useState(true);
        return (
          <Wrapper>
            <TooltipProvider>
              <button type="button" onClick={() => setShowA(v => !v)}>toggle-a</button>
              <ConditionalTooltip label="A" content="Tip A" show={showA} />
            </TooltipProvider>
          </Wrapper>
        );
      }

      render(<Harness />);
      const a = screen.getByRole('button', { name: 'A' });
      const toggle = screen.getByRole('button', { name: 'toggle-a' });

      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(tips()).toEqual([]);

      fireEvent.click(toggle); // remove
      fireEvent.click(toggle); // return
      pointer('pointerMove', a, 'mouse');
      wait(1000);
      expect(tips()).toEqual([]);

      leave(a);
      hover(a);
      wait(1000);
      expect(tips()).toEqual(['Tip A']);
    });
  });
}

describe('Tooltip content gate scope visibility', () => {
  it('C4: mounting content inside a concealed keepModals scope does not dismiss a visible tooltip outside it', () => {
    function Harness() {
      const [active, setActive] = useState(true);
      const [showA, setShowA] = useState(false);
      return (
        <TooltipProvider>
          <button type="button" onClick={() => setActive(false)}>conceal</button>
          <button type="button" onClick={() => setShowA(true)}>show-a</button>
          <TransientOverlayScope active={active} keepModals>
            <ConditionalTooltip label="A" content="Tip A" show={showA} />
          </TransientOverlayScope>
          <ConditionalTooltip label="B" content="Tip B" show={true} />
        </TooltipProvider>
      );
    }

    render(<Harness />);
    const a = screen.getByRole('button', { name: 'A' });
    const b = screen.getByRole('button', { name: 'B' });

    hover(a);
    wait(1000);
    expect(tips()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'conceal' }));
    act(() => { b.focus(); });
    expect(tips()).toEqual(['Tip B']);

    fireEvent.click(screen.getByRole('button', { name: 'show-a' }));
    wait(1000);
    expect(tips()).toEqual(['Tip B']);
  });

  it('C8: a keyboard tooltip dismissed by Escape stays closed after a keepModals scope hides and shows', () => {
    function Harness() {
      const [active, setActive] = useState(true);
      return (
        <TooltipProvider>
          <button type="button" onClick={() => setActive(v => !v)}>toggle-scope</button>
          <TransientOverlayScope active={active} keepModals>
            <ConditionalTooltip label="A" content="Tip A" show={true} />
          </TransientOverlayScope>
        </TooltipProvider>
      );
    }

    render(<Harness />);
    const a = screen.getByRole('button', { name: 'A' });
    const toggle = screen.getByRole('button', { name: 'toggle-scope' });

    act(() => { a.focus(); });
    expect(tips()).toEqual(['Tip A']);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(tips()).toEqual([]);
    expect(document.activeElement).toBe(a);

    fireEvent.click(toggle); // conceal
    expect(tips()).toEqual([]);

    fireEvent.click(toggle); // reveal
    expect(tips()).toEqual([]);
  });

  it('Q16: revealing a keepModals scope while a caller holds open=true leaves another open tooltip', () => {
    function Harness() {
      const [active, setActive] = useState(true);
      return (
        <TooltipProvider>
          <button type="button" onClick={() => setActive(v => !v)}>toggle-scope</button>
          <TransientOverlayScope active={active} keepModals>
            <Tooltip open>
              <TooltipTrigger>A</TooltipTrigger>
              <TooltipContent>Tip A</TooltipContent>
            </Tooltip>
          </TransientOverlayScope>
          <ConditionalTooltip label="B" content="Tip B" show={true} />
        </TooltipProvider>
      );
    }

    render(<Harness />);
    const toggle = screen.getByRole('button', { name: 'toggle-scope' });
    const b = screen.getByRole('button', { name: 'B' });

    fireEvent.click(toggle); // conceal
    act(() => { b.focus(); });
    expect(tips()).toEqual(['Tip B']);

    fireEvent.click(toggle); // reveal
    wait(1000);
    expect(tips()).toContain('Tip B');
  });
});

describe('Tooltip internal open-event guard and module isolation', () => {
  function TwoTips({ showB }: { showB: boolean }) {
    return (
      <TooltipProvider>
        <ConditionalTooltip label="A" content="Tip A" show={true} />
        <ConditionalTooltip label="B" content="Tip B" show={showB} />
      </TooltipProvider>
    );
  }

  function focusAThenHoverB() {
    act(() => { screen.getByRole('button', { name: 'A' }).focus(); });
    expect(tips()).toEqual(['Tip A']);
    hover(screen.getByRole('button', { name: 'B' }));
    wait(1000);
  }

  it('G1: Radix sends its open notice under the tooltip.open event name we intercept', () => {
    const seen = vi.fn();
    window.addEventListener('tooltip.open', seen, true);
    try {
      render(<TwoTips showB={false} />);
      focusAThenHoverB();
    } finally {
      window.removeEventListener('tooltip.open', seen, true);
    }
    // 2 for A (Radix request + ShownContent notice) + 1 for B (Radix request, stopped)
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it('G2: a Radix open request without content closes nothing', () => {
    render(<TwoTips showB={false} />);
    focusAThenHoverB();
    expect(tips()).toEqual(['Tip A']);
  });

  it('G3: content that appears closes the other open tooltip', () => {
    render(<TwoTips showB={true} />);
    focusAThenHoverB();
    expect(tips()).toEqual(['Tip B']);
  });

  it.each([false, true])('Q1 (StrictMode, portal=%s): opens once and stays open without closing itself', portal => {
    render(
      <StrictMode>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger>A</TooltipTrigger>
            <TooltipContent portal={portal}>Tip A</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </StrictMode>,
    );

    hover(screen.getByRole('button', { name: 'A' }));
    wait(1000);
    expect(tips()).toEqual(['Tip A']);
    wait(1000);
    expect(tips()).toEqual(['Tip A']);
  });

  it.each([false, true])('Q2 (StrictMode, portal=%s): hovering B replaces focused A', portal => {
    render(
      <StrictMode>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger>A</TooltipTrigger>
            <TooltipContent portal={portal}>Tip A</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger>B</TooltipTrigger>
            <TooltipContent portal={portal}>Tip B</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </StrictMode>,
    );

    act(() => { screen.getByRole('button', { name: 'A' }).focus(); });
    expect(tips()).toEqual(['Tip A']);
    hover(screen.getByRole('button', { name: 'B' }));
    wait(1000);
    expect(tips()).toEqual(['Tip B']);
  });

  it('Q23: two copies of the tooltip module coordinate open notices and ignore empty triggers', async () => {
    vi.resetModules();
    const SecondCopy = await import('../tooltip');
    expect(SecondCopy.Tooltip).not.toBe(Tooltip);

    render(
      <TooltipProvider>
        <SecondCopy.TooltipProvider>
          <ConditionalTooltip label="A" content="Tip A" show={true} />
          <SecondCopy.Tooltip>
            <SecondCopy.TooltipTrigger>B</SecondCopy.TooltipTrigger>
            <SecondCopy.TooltipContent>Tip B</SecondCopy.TooltipContent>
          </SecondCopy.Tooltip>
          <SecondCopy.Tooltip>
            <SecondCopy.TooltipTrigger>C</SecondCopy.TooltipTrigger>
          </SecondCopy.Tooltip>
        </SecondCopy.TooltipProvider>
      </TooltipProvider>,
    );

    const a = screen.getByRole('button', { name: 'A' });
    const b = screen.getByRole('button', { name: 'B' });
    const c = screen.getByRole('button', { name: 'C' });

    act(() => { a.focus(); });
    expect(tips()).toEqual(['Tip A']);

    hover(c);
    wait(1000);
    expect(tips()).toEqual(['Tip A']);

    hover(b);
    wait(1000);
    expect(tips()).toEqual(['Tip B']);

    leave(b);
    act(() => { a.blur(); });
    act(() => { a.focus(); });
    expect(tips()).toEqual(['Tip A']);
  });
});
