import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/shadcn/dialog';
import { canHoldFocus, useFocusFrame } from '../useFocusFrame';

/**
 * Counts document event listeners, active MutationObservers, and pending timers.
 * Every tracker test must end with zero left behind (DESIGN2 §3).
 */
function installLeakCounter() {
  const listeners = new Set<string>();
  const listenerKey = (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) => {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const id = fn ? (fnIds.get(fn) ?? (() => { const next = ++nextFnId; fnIds.set(fn, next); return next; })()) : 0;
    return `${type}:${id}:${capture}`;
  };
  let nextFnId = 0;
  const fnIds = new WeakMap<EventListenerOrEventListenerObject, number>();

  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);
  const isTrackerStack = () => /useFocusFrame\.ts[:)]/.test(new Error().stack ?? '');
  const trackerEventTypes = new Set(['blur', 'focusin', 'pointerdown', 'pointerup', 'pointercancel']);
  const trackerListeners = new Set<string>();
  vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    const key = listenerKey(type, listener, options);
    if (trackerEventTypes.has(type) && isTrackerStack()) {
      listeners.add(key);
      trackerListeners.add(key);
    }
    return origAdd(type, listener, options);
  });
  vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    const key = listenerKey(type, listener, options);
    if (trackerListeners.has(key)) {
      listeners.delete(key);
      trackerListeners.delete(key);
    }
    return origRemove(type, listener, options);
  });

  const activeObservers = new Set<MutationObserver>();
  const OrigMO = globalThis.MutationObserver;
  class TrackedMutationObserver extends OrigMO {
    private readonly tracked = isTrackerStack();
    override observe(target: Node, options?: MutationObserverInit) {
      if (this.tracked) activeObservers.add(this);
      super.observe(target, options);
    }
    override disconnect() {
      activeObservers.delete(this);
      super.disconnect();
    }
  }
  vi.stubGlobal('MutationObserver', TrackedMutationObserver);

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const tracked = isTrackerStack();
    const id = origSetTimeout((...cbArgs: unknown[]) => {
      pendingTimers.delete(id);
      if (typeof handler === 'function') handler(...cbArgs);
    }, timeout, ...args);
    if (tracked) pendingTimers.add(id);
    return id;
  }) as unknown as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) pendingTimers.delete(id);
    return origClearTimeout(id);
  }) as unknown as typeof clearTimeout);

  return {
    counts: () => ({
      listeners: listeners.size,
      observers: activeObservers.size,
      timers: pendingTimers.size,
    }),
  };
}

/**
 * Models Chrome Probe 1: before React detaches a subtree containing the focused control,
 * the browser sends native `blur` with `relatedTarget: null`, `activeElement === document.body`,
 * control still connected & usable, and React stays silent (dispatch disabled during commit).
 */
function installChromeRemovalBlurShim() {
  const origRemoveChild = Node.prototype.removeChild;
  const patched = function removeChildWithBlur<T extends Node>(this: Node, child: T): T {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && child.contains(active)) {
      const spy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
      try {
        active.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
      } finally {
        spy.mockRestore();
      }
    }
    return origRemoveChild.call(this, child) as T;
  };
  Node.prototype.removeChild = patched;
  return () => {
    Node.prototype.removeChild = origRemoveChild;
  };
}

const flushMicrotasks = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const flushTask = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

let leakCounter: ReturnType<typeof installLeakCounter>;
let uninstallShim: (() => void) | null = null;

beforeEach(() => {
  leakCounter = installLeakCounter();
});

afterEach(() => {
  uninstallShim?.();
  uninstallShim = null;
  cleanup();
  const counts = leakCounter.counts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(counts).toEqual({ listeners: 0, observers: 0, timers: 0 });
});

describe('canHoldFocus', () => {
  it('checks connected, non-body, and not hidden/inert/aria-hidden/disabled', () => {
    const button = document.createElement('button');
    expect(canHoldFocus(null)).toBe(false);
    expect(canHoldFocus(document.body)).toBe(false);
    expect(canHoldFocus(button)).toBe(false);
    document.body.append(button);
    expect(canHoldFocus(button)).toBe(true);
    button.disabled = true;
    expect(canHoldFocus(button)).toBe(false);
    button.disabled = false;
    button.hidden = true;
    expect(canHoldFocus(button)).toBe(false);
    button.hidden = false;
    button.setAttribute('inert', '');
    expect(canHoldFocus(button)).toBe(false);
    button.removeAttribute('inert');
    button.setAttribute('aria-hidden', 'true');
    expect(canHoldFocus(button)).toBe(false);
    button.remove();
  });
});

describe('useFocusFrame accessibility & shape (C20)', () => {
  it('exposes role and accessible name by string or labelledBy', () => {
    function Scene() {
      const named = useFocusFrame<HTMLDivElement>({ name: '작업 패널' });
      const labelled = useFocusFrame<HTMLDivElement>({ name: { labelledBy: 'frame-heading' }, role: 'group' });
      return <>
        <div {...named}><button type="button">안쪽</button></div>
        <h2 id="frame-heading">그룹 제목</h2>
        <div {...labelled}><button type="button">그룹 안쪽</button></div>
      </>;
    }
    render(<Scene />);
    const region = screen.getByRole('region', { name: '작업 패널' });
    expect(region).toHaveAttribute('tabindex', '-1');
    const group = screen.getByRole('group', { name: '그룹 제목' });
    expect(group).toHaveAttribute('tabindex', '-1');
  });
});

describe.each([
  ['jsdom silent removal', false],
  ['Chrome-like blur before removal (React silent)', true],
] as const)('useFocusFrame removal matrix (%s)', (_mode, useShim) => {
  beforeEach(() => {
    if (useShim) uninstallShim = installChromeRemovalBlurShim();
  });

  // Both C14 orders first (T-4819-FRAME.md)
  it('C14a: blur() and removal in one task inside a frame leaves focus on BODY', async () => {
    let drop: (() => void) | undefined;
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '패널' });
      const [shown, setShown] = useState(true);
      drop = () => setShown(false);
      return <div {...frame}>{shown && <button type="button">대상</button>}</div>;
    }
    render(<Scene />);
    const btn = screen.getByRole('button', { name: '대상' });
    btn.focus();
    expect(document.activeElement).toBe(btn);

    act(() => {
      btn.blur();
      flushSync(() => { drop?.(); });
    });
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
  });

  it('C14a: blur() and removal in one task inside an owned overlay leaves focus on BODY', async () => {
    let closeOverlay: (() => void) | undefined;
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '패널' });
      const [open, setOpen] = useState(true);
      const [hasOpener, setHasOpener] = useState(true);
      closeOverlay = () => { setOpen(false); setHasOpener(false); };
      return <div {...frame}>
        {hasOpener && <button type="button">열기</button>}
        {open && createPortal(<div role="dialog" aria-label="팝업"><button type="button">확인</button></div>, document.body)}
      </div>;
    }
    render(<Scene />);
    screen.getByRole('button', { name: '열기' }).focus();
    const confirm = screen.getByRole('button', { name: '확인' });
    confirm.focus();
    expect(document.activeElement).toBe(confirm);

    act(() => {
      confirm.blur();
      flushSync(() => { closeOverlay?.(); });
    });
    await flushMicrotasks();
    await flushTask();
    expect(document.activeElement).toBe(document.body);
  });

  it('C14b: owned overlay left on purpose, opener removed later leaves focus on BODY', async () => {
    let dropOpener: (() => void) | undefined;
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '패널' });
      const [hasOpener, setHasOpener] = useState(true);
      dropOpener = () => setHasOpener(false);
      return <div {...frame}>
        {hasOpener && <button type="button">열기</button>}
        {createPortal(<div role="dialog" aria-label="팝업"><button type="button">팝업 버튼</button></div>, document.body)}
      </div>;
    }
    render(<Scene />);
    screen.getByRole('button', { name: '열기' }).focus();
    const popupBtn = screen.getByRole('button', { name: '팝업 버튼' });
    popupBtn.focus();
    // Leave overlay on purpose (blur to BODY)
    act(() => { popupBtn.blur(); });
    await flushMicrotasks();
    act(() => { dropOpener?.(); });
    await flushMicrotasks();
    await flushTask();
    expect(document.activeElement).toBe(document.body);
  });

  it('C14b: overlay closes, nothing returns focus, opener removed later leaves focus on BODY', async () => {
    let closeOverlay: (() => void) | undefined;
    let dropOpener: (() => void) | undefined;
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '패널' });
      const [open, setOpen] = useState(true);
      const [hasOpener, setHasOpener] = useState(true);
      closeOverlay = () => setOpen(false);
      dropOpener = () => setHasOpener(false);
      return <div {...frame}>
        {hasOpener && <button type="button">열기</button>}
        {open && createPortal(<div role="dialog" aria-label="팝업"><button type="button">팝업 버튼</button></div>, document.body)}
      </div>;
    }
    render(<Scene />);
    screen.getByRole('button', { name: '열기' }).focus();
    screen.getByRole('button', { name: '팝업 버튼' }).focus();

    // Overlay closes without returning focus while opener is still connected
    act(() => { closeOverlay?.(); });
    await flushMicrotasks();
    await flushTask();
    expect(document.activeElement).toBe(document.body);

    // Opener removed later: claim was already released after one task
    act(() => { dropOpener?.(); });
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
  });

  // DESIGN §6 PR 1
  it('keyed child replaced while the frame itself does not render: frame takes focus', async () => {
    let bump: (() => void) | undefined;
    let frameRenders = 0;
    function Child() {
      const [k, setK] = useState(0);
      bump = () => setK(v => v + 1);
      return <button key={k} type="button">항목 {k}</button>;
    }
    function Frame() {
      frameRenders += 1;
      const frame = useFocusFrame<HTMLDivElement>({ name: '고정 프레임' });
      return <div {...frame}><Child /></div>;
    }
    render(<Frame />);
    const beforeRenders = frameRenders;
    screen.getByRole('button', { name: '항목 0' }).focus();
    act(() => { bump?.(); });
    await flushMicrotasks();
    expect(frameRenders).toBe(beforeRenders);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '고정 프레임' }));
  });

  it('branch swapped inside the frame: frame takes focus without hooks on the leaving part', async () => {
    function Scene({ branch }: { branch: 'a' | 'b' }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '분기 프레임' });
      return <div {...frame}>{branch === 'a' ? <button type="button">A</button> : <p>B 상태</p>}</div>;
    }
    const { rerender } = render(<Scene branch="a" />);
    screen.getByRole('button', { name: 'A' }).focus();
    rerender(<Scene branch="b" />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '분기 프레임' }));
  });

  it('inner frame and control leave together: next outer frame takes focus', async () => {
    function Inner() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '안쪽 프레임' });
      return <div {...frame}><button type="button">안쪽 버튼</button></div>;
    }
    function Scene({ showInner }: { showInner: boolean }) {
      const outer = useFocusFrame<HTMLDivElement>({ name: '바깥 프레임' });
      return <div {...outer}>{showInner ? <Inner /> : <p>비어 있음</p>}</div>;
    }
    const { rerender } = render(<Scene showInner />);
    screen.getByRole('button', { name: '안쪽 버튼' }).focus();
    rerender(<Scene showInner={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '바깥 프레임' }));
  });

  it('C15a: nested frame removed by child-only update, and again after inner frame itself had focus', async () => {
    let dropControl: (() => void) | undefined;
    let dropInner: (() => void) | undefined;
    function Inner() {
      const [hasBtn, setHasBtn] = useState(true);
      dropControl = () => setHasBtn(false);
      const inner = useFocusFrame<HTMLDivElement>({ name: '안쪽 프레임' });
      return <div {...inner}>{hasBtn && <button type="button">안쪽 버튼</button>}</div>;
    }
    function ChildHost() {
      const [hasInner, setHasInner] = useState(true);
      dropInner = () => setHasInner(false);
      return hasInner ? <Inner /> : <p>제거됨</p>;
    }
    function Outer() {
      const outer = useFocusFrame<HTMLDivElement>({ name: '바깥 프레임' });
      return <div {...outer}><ChildHost /></div>;
    }
    render(<Outer />);
    screen.getByRole('button', { name: '안쪽 버튼' }).focus();

    // First: control leaves -> inner frame itself takes focus
    act(() => { dropControl?.(); });
    await flushMicrotasks();
    const inner = screen.getByRole('region', { name: '안쪽 프레임' });
    expect(document.activeElement).toBe(inner);

    // Second: inner frame itself is removed by a child-only update -> outer frame takes focus
    act(() => { dropInner?.(); });
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '바깥 프레임' }));
  });

  it('target leaves in the same commit: target is read after commit and falls back to frame', async () => {
    function Scene({ alive }: { alive: boolean }) {
      const targetRef = useRef<HTMLButtonElement>(null);
      const frame = useFocusFrame<HTMLDivElement>({ name: '대상 프레임', target: () => targetRef.current });
      return <div {...frame}>
        {alive && <button ref={targetRef} type="button">지정 대상</button>}
        {alive && <button type="button">사라질 버튼</button>}
      </div>;
    }
    const { rerender } = render(<Scene alive />);
    screen.getByRole('button', { name: '사라질 버튼' }).focus();
    rerender(<Scene alive={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '대상 프레임' }));
  });

  it('layout effect names another target: explicit target wins over the frame', async () => {
    function Scene({ swapped }: { swapped: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      const explicit = useRef<HTMLButtonElement>(null);
      useLayoutEffect(() => {
        if (swapped) explicit.current?.focus();
      }, [swapped]);
      return <div {...frame}>
        {!swapped ? <button type="button">이전</button> : <button ref={explicit} type="button">명시적 대상</button>}
      </div>;
    }
    const { rerender } = render(<Scene swapped={false} />);
    screen.getByRole('button', { name: '이전' }).focus();
    rerender(<Scene swapped />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '명시적 대상' }));
  });

  it('focus moved by user to outside, then old control leaves: never takes back focus', async () => {
    function Scene({ alive }: { alive: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <>
        <div {...frame}>{alive && <button type="button">안쪽</button>}</div>
        <button type="button">바깥</button>
      </>;
    }
    const { rerender } = render(<Scene alive />);
    screen.getByRole('button', { name: '안쪽' }).focus();
    const outside = screen.getByRole('button', { name: '바깥' });
    outside.focus();
    rerender(<Scene alive={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(outside);
  });

  it('control removed by its own blur while Tab moves on: preserves destination (CMP-22)', async () => {
    function SelfRemoving() {
      return <span ref={host => {
        if (!host) return undefined;
        const btn = document.createElement('button');
        btn.textContent = '임시';
        btn.addEventListener('blur', () => { btn.remove(); });
        host.append(btn);
        return () => { host.replaceChildren(); };
      }} />;
    }
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <div {...frame}><SelfRemoving /><button type="button">다음</button></div>;
    }
    render(<Scene />);
    const leaving = screen.getByRole('button', { name: '임시' });
    const next = screen.getByRole('button', { name: '다음' });
    leaving.focus();
    const between = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
    await act(async () => {
      leaving.dispatchEvent(new FocusEvent('blur', { relatedTarget: next }));
      await Promise.resolve();
    });
    between.mockRestore();
    expect(document.activeElement).not.toBe(screen.getByRole('region', { name: '프레임' }));
  });

  it('press outside, blur removes the control: a click is a choice (BODY)', async () => {
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      const [shown, setShown] = useState(true);
      return <>
        <div {...frame}>{shown && <button type="button" onBlur={() => setShown(false)}>닫힐 버튼</button>}</div>
        <div data-testid="empty">빈 영역</div>
      </>;
    }
    render(<Scene />);
    const btn = screen.getByRole('button', { name: '닫힐 버튼' });
    btn.focus();
    fireEvent.pointerDown(screen.getByTestId('empty'));
    fireEvent.blur(btn, { relatedTarget: null });
    fireEvent.pointerUp(screen.getByTestId('empty'));
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
  });

  it('overlay closes (Radix Dialog): opener stays -> opener wins; opener gone -> frame takes focus', async () => {
    let dropOpener: (() => void) | undefined;
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '대화상자 프레임' });
      const [open, setOpen] = useState(false);
      const [hasOpener, setHasOpener] = useState(true);
      dropOpener = () => setHasOpener(false);
      return <div {...frame}>
        <Dialog open={open} onOpenChange={setOpen}>
          {hasOpener && <DialogTrigger asChild><button type="button">대화상자 열기</button></DialogTrigger>}
          <DialogContent>
            <DialogTitle>제목</DialogTitle>
            <DialogDescription>설명</DialogDescription>
            <button type="button" onClick={() => setOpen(false)}>확인 후 닫기</button>
          </DialogContent>
        </Dialog>
      </div>;
    }
    render(<Scene />);
    const opener = screen.getByRole('button', { name: '대화상자 열기' });
    opener.focus();
    fireEvent.click(opener);
    const closeBtn = await screen.findByRole('button', { name: '확인 후 닫기' });
    closeBtn.focus();

    // Case 1: opener stays
    fireEvent.click(closeBtn);
    await flushMicrotasks();
    await flushTask();
    expect(document.activeElement).toBe(opener);

    // Case 2: open again, then close AND remove opener in one commit
    fireEvent.click(opener);
    const closeBtn2 = await screen.findByRole('button', { name: '확인 후 닫기' });
    closeBtn2.focus();
    act(() => {
      dropOpener?.();
      fireEvent.click(closeBtn2);
    });
    await flushMicrotasks();
    await flushTask();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '대화상자 프레임' }));
  });

  it('C10: foreign portal takes focus, then it and the old control go in one task -> BODY', async () => {
    let dropBoth: (() => void) | undefined;
    function Scene() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      const [alive, setAlive] = useState(true);
      dropBoth = () => setAlive(false);
      return <>
        <div {...frame}>{alive && <button type="button">프레임 버튼</button>}</div>
        {alive && createPortal(<div role="dialog" aria-label="외부 팝업"><button type="button">외부 버튼</button></div>, document.body)}
      </>;
    }
    render(<Scene />);
    screen.getByRole('button', { name: '프레임 버튼' }).focus();
    const foreign = screen.getByRole('button', { name: '외부 버튼' });
    foreign.focus();
    expect(document.activeElement).toBe(foreign);

    act(() => { dropBoth?.(); });
    await flushMicrotasks();
    await flushTask();
    expect(document.activeElement).toBe(document.body);
  });

  /** Models Chrome Probe 3: setting native `disabled` drops focus to BODY and sends native blur + React blur while usable=false. */
  const modelDisabledBlur = (btn: HTMLButtonElement) => {
    const origDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!;
    let dropped = true;
    vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => {
      const real = origDesc.get!.call(document);
      if (real !== btn) dropped = false;
      return dropped ? document.body : real;
    });
    act(() => {
      btn.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
      fireEvent.focusOut(btn, { relatedTarget: null });
    });
  };

  it('C14c: native disabled then enabled -> frame does not act', async () => {
    function Scene({ disabled }: { disabled: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <div {...frame}><button type="button" disabled={disabled}>실행</button></div>;
    }
    const { rerender } = render(<Scene disabled={false} />);
    const btn = screen.getByRole<HTMLButtonElement>('button', { name: '실행' });
    btn.focus();
    rerender(<Scene disabled />);
    modelDisabledBlur(btn);
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);

    rerender(<Scene disabled={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
  });

  it('C14c: native disabled then removed -> frame takes focus', async () => {
    function Scene({ phase }: { phase: 'enabled' | 'disabled' | 'gone' }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <div {...frame}>{phase !== 'gone' && <button type="button" disabled={phase === 'disabled'}>실행</button>}</div>;
    }
    const { rerender } = render(<Scene phase="enabled" />);
    const btn = screen.getByRole<HTMLButtonElement>('button', { name: '실행' });
    btn.focus();
    rerender(<Scene phase="disabled" />);
    modelDisabledBlur(btn);
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);

    rerender(<Scene phase="gone" />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '프레임' }));
  });

  it('C14c: native disabled, press on empty space in between, then removed -> BODY', async () => {
    function Scene({ phase }: { phase: 'enabled' | 'disabled' | 'gone' }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <>
        <div {...frame}>{phase !== 'gone' && <button type="button" disabled={phase === 'disabled'}>실행</button>}</div>
        <div data-testid="empty">빈 곳</div>
      </>;
    }
    const { rerender } = render(<Scene phase="enabled" />);
    const btn = screen.getByRole<HTMLButtonElement>('button', { name: '실행' });
    btn.focus();
    rerender(<Scene phase="disabled" />);
    modelDisabledBlur(btn);
    await flushMicrotasks();

    fireEvent.pointerDown(screen.getByTestId('empty'));
    fireEvent.pointerUp(screen.getByTestId('empty'));

    rerender(<Scene phase="gone" />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
  });

  it('window blur, then removal -> frame takes focus', async () => {
    function Scene({ alive }: { alive: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <div {...frame}>{alive && <button type="button">작업</button>}</div>;
    }
    const { rerender } = render(<Scene alive />);
    const btn = screen.getByRole('button', { name: '작업' });
    btn.focus();
    // Window blur leaves document.activeElement on btn
    fireEvent.blur(window);
    expect(document.activeElement).toBe(btn);

    rerender(<Scene alive={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '프레임' }));
  });

  it('probe 5: focus moves into an iframe (no focusin) and old control leaves -> activeElement check protects iframe', async () => {
    function Scene({ alive }: { alive: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임' });
      return <>
        <div {...frame}>{alive && <button type="button">안쪽</button>}</div>
        <iframe title="임베드" />
      </>;
    }
    const { rerender } = render(<Scene alive />);
    screen.getByRole('button', { name: '안쪽' }).focus();
    const iframe = screen.getByTitle('임베드');
    // Model Chrome Probe 5: activeElement becomes the iframe with no focusin on the parent document.
    const origDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!;
    let inIframe = true;
    const spy = vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => {
      const real = origDesc.get!.call(document);
      if (real && real !== document.body && real !== screen.queryByRole('button', { name: '안쪽' })) inIframe = false;
      return inIframe ? iframe : real;
    });
    rerender(<Scene alive={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(iframe);
    spy.mockRestore();
  });

  it('StrictMode mount replay and frame unmount leave no stale hold or leaks', async () => {
    function Scene({ mounted, alive }: { mounted: boolean; alive: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '엄격 프레임' });
      return mounted ? <div {...frame}>{alive && <button type="button">버튼</button>}</div> : null;
    }
    const { rerender } = render(<StrictMode><Scene mounted alive /></StrictMode>);
    screen.getByRole('button', { name: '버튼' }).focus();
    rerender(<StrictMode><Scene mounted alive={false} /></StrictMode>);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '엄격 프레임' }));
    rerender(<StrictMode><Scene mounted={false} alive={false} /></StrictMode>);
    expect(leakCounter.counts()).toEqual({ listeners: 0, observers: 0, timers: 0 });
  });

  it('50 mounts and unmounts with focus inside leave zero listeners, observers and timers', async () => {
    function Frame() {
      const frame = useFocusFrame<HTMLDivElement>({ name: '반복 프레임' });
      return <div {...frame}><button type="button">버튼</button></div>;
    }
    for (let i = 0; i < 50; i += 1) {
      const view = render(<Frame />);
      screen.getByRole('button', { name: '버튼' }).focus();
      view.unmount();
    }
    expect(leakCounter.counts()).toEqual({ listeners: 0, observers: 0, timers: 0 });
  });
});

describe('useFocusFrame hidden-control loss (#4819)', () => {
  /**
   * Models Chrome when a focused element (or its ancestor) gets `hidden` while staying connected:
   * Chrome sets `activeElement` to `BODY` and dispatches blur with `relatedTarget: null`.
   */
  const modelHiddenBlur = (el: HTMLElement, delivery: 'native' | 'react' | 'both') => {
    const origDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!;
    let dropped = true;
    const origFocus = el.focus.bind(el);
    vi.spyOn(el, 'focus').mockImplementation(options => {
      dropped = false;
      return origFocus(options);
    });
    vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => {
      const real = origDesc.get!.call(document);
      if (real !== el) dropped = false;
      return dropped ? document.body : real;
    });
    act(() => {
      if (delivery === 'native' || delivery === 'both') {
        el.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
      }
      if (delivery === 'react' || delivery === 'both') {
        fireEvent.focusOut(el, { relatedTarget: null });
      }
    });
  };

  it.each([
    ['native blur (React silent)', 'native'],
    ['React-reported blur (focusout)', 'react'],
    ['native + React blur', 'both'],
  ] as const)('1. focused control gets hidden and stays connected (%s): target takes focus', async (_label, delivery) => {
    function Scene({ hidden }: { hidden: boolean }) {
      const targetRef = useRef<HTMLButtonElement>(null);
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임', target: () => targetRef.current });
      return <div {...frame}>
        <button ref={targetRef} type="button">복구 대상</button>
        <div hidden={hidden} tabIndex={0} data-testid="panel">본문</div>
      </div>;
    }
    const { rerender } = render(<Scene hidden={false} />);
    const panel = screen.getByTestId('panel');
    panel.focus();
    expect(document.activeElement).toBe(panel);

    rerender(<Scene hidden />);
    expect(panel.isConnected).toBe(true);
    expect(panel.closest('[hidden]')).not.toBeNull();
    modelHiddenBlur(panel, delivery);
    await flushMicrotasks();

    expect(document.activeElement).toBe(screen.getByRole('button', { name: '복구 대상' }));
    await flushTask();
  });

  it('2. hidden while suspended: nothing while suspended; resumes to control when usable, or target when still hidden', async () => {
    function Scene({ suspended, hidden }: { suspended: boolean; hidden: boolean }) {
      const targetRef = useRef<HTMLButtonElement>(null);
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임', target: () => targetRef.current, suspended });
      return <div {...frame}>
        <button ref={targetRef} type="button">복구 대상</button>
        <div hidden={hidden}><button type="button">안쪽 버튼</button></div>
      </div>;
    }

    // Case A: suspension ends with control usable again -> control gets focus back
    const viewA = render(<Scene suspended={false} hidden={false} />);
    const btnA = screen.getByRole('button', { name: '안쪽 버튼' });
    btnA.focus();
    viewA.rerender(<Scene suspended hidden />);
    modelHiddenBlur(btnA, 'native');
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);

    viewA.rerender(<Scene suspended={false} hidden={false} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(btnA);
    viewA.unmount();

    // Case B: suspension ends with control still hidden -> target gets focus
    const viewB = render(<Scene suspended={false} hidden={false} />);
    const btnB = screen.getByRole('button', { name: '안쪽 버튼' });
    btnB.focus();
    viewB.rerender(<Scene suspended hidden />);
    modelHiddenBlur(btnB, 'native');
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);

    viewB.rerender(<Scene suspended={false} hidden />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '복구 대상' }));
    await flushTask();
  });

  it('3. whole frame hidden: no focus move and no leak; outer visible frame takes focus', async () => {
    // Case A: whole frame hidden (no outer frame)
    function Single({ hidden }: { hidden: boolean }) {
      const frame = useFocusFrame<HTMLDivElement>({ name: '단독 프레임' });
      return <div {...frame} hidden={hidden}><button type="button">안쪽</button></div>;
    }
    const single = render(<Single hidden={false} />);
    const btnA = screen.getByRole('button', { name: '안쪽' });
    btnA.focus();
    single.rerender(<Single hidden />);
    modelHiddenBlur(btnA, 'native');
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
    single.unmount();
    expect(leakCounter.counts()).toEqual({ listeners: 0, observers: 0, timers: 0 });

    // Case B: inner frame hidden, outer frame visible -> outer frame takes focus
    function Nested({ innerHidden }: { innerHidden: boolean }) {
      const outer = useFocusFrame<HTMLDivElement>({ name: '바깥 프레임' });
      const inner = useFocusFrame<HTMLDivElement>({ name: '안쪽 프레임' });
      return <div {...outer}>
        <div {...inner} hidden={innerHidden}><button type="button">안쪽 버튼</button></div>
      </div>;
    }
    const nested = render(<Nested innerHidden={false} />);
    const btnB = screen.getByRole('button', { name: '안쪽 버튼' });
    btnB.focus();
    nested.rerender(<Nested innerHidden />);
    modelHiddenBlur(btnB, 'native');
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '바깥 프레임' }));
    await flushTask();
  });

  it('4. hidden while the person pressed or tabbed elsewhere: focus is not taken back', async () => {
    function Scene({ hidden }: { hidden: boolean }) {
      const targetRef = useRef<HTMLButtonElement>(null);
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임', target: () => targetRef.current });
      return <>
        <div {...frame}>
          <button ref={targetRef} type="button">복구 대상</button>
          <div hidden={hidden}><button type="button">안쪽 버튼</button></div>
        </div>
        <div data-testid="empty">빈 공간</div>
        <button type="button">바깥 버튼</button>
      </>;
    }

    // Case A: person pressed outside before hidden blur
    const viewA = render(<Scene hidden={false} />);
    const btnA = screen.getByRole('button', { name: '안쪽 버튼' });
    btnA.focus();
    fireEvent.pointerDown(screen.getByTestId('empty'));
    viewA.rerender(<Scene hidden />);
    modelHiddenBlur(btnA, 'native');
    fireEvent.pointerUp(screen.getByTestId('empty'));
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);
    viewA.unmount();

    // Case B: person tabbed to another button while control gets hidden
    const viewB = render(<Scene hidden={false} />);
    const btnB = screen.getByRole('button', { name: '안쪽 버튼' });
    const outside = screen.getByRole('button', { name: '바깥 버튼' });
    btnB.focus();
    viewB.rerender(<Scene hidden />);
    act(() => {
      btnB.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: outside }));
      outside.focus();
    });
    await flushMicrotasks();
    expect(document.activeElement).toBe(outside);
  });

  it.each(['disabled', 'inert'] as const)('5. %s stays held-off and waits for removal', async kind => {
    function Scene({ phase }: { phase: 'active' | 'off' | 'gone' }) {
      const targetRef = useRef<HTMLButtonElement>(null);
      const frame = useFocusFrame<HTMLDivElement>({ name: '프레임', target: () => targetRef.current });
      return <div {...frame}>
        <button ref={targetRef} type="button">복구 대상</button>
        {phase !== 'gone' && (
          <div inert={kind === 'inert' && phase === 'off' ? true : undefined}>
            <button type="button" disabled={kind === 'disabled' && phase === 'off'}>작업</button>
          </div>
        )}
      </div>;
    }
    const { rerender } = render(<Scene phase="active" />);
    const btn = screen.getByRole('button', { name: '작업' });
    btn.focus();

    rerender(<Scene phase="off" />);
    modelHiddenBlur(btn, 'both');
    await flushMicrotasks();
    expect(document.activeElement).toBe(document.body);

    rerender(<Scene phase="gone" />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '복구 대상' }));
    await flushTask();
  });
});
