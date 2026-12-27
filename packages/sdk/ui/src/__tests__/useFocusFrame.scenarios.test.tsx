import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/shadcn/dialog';
import { focusFrameOwnsFocus, useFocusFrame, type FocusFrameOptions } from '../useFocusFrame';

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
const byName = (name: string) => screen.getByRole('button', { name, hidden: true });
const active = () => document.activeElement;

/**
 * Models Chrome's removal order: native `blur` with `relatedTarget: null` and `activeElement === document.body`
 * fires during `removeChild` inside React's commit, before cleanup effects schedule an overlay's return timer.
 */
function installChromeRemovalBlurShim() {
  const origRemoveChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function removeChildWithBlur<T extends Node>(this: Node, child: T): T {
    const current = document.activeElement;
    if (current instanceof HTMLElement && current !== document.body && child.contains(current)) {
      const spy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
      try {
        current.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
      } finally {
        spy.mockRestore();
      }
    }
    return origRemoveChild.call(this, child) as T;
  };
  return () => { Node.prototype.removeChild = origRemoveChild; };
}

/** Every element that received focus, so a frame that had it for a moment is seen. */
let trail: Element[] = [];
const record = (event: Event) => { trail.push(event.target as Element); };
beforeEach(() => { trail = []; document.addEventListener('focusin', record, true); });
afterEach(() => { document.removeEventListener('focusin', record, true); cleanup(); vi.restoreAllMocks(); });

function Frame({ label, children, ...options }: { label: string; children: ReactNode } & Partial<FocusFrameOptions>) {
  const frame = useFocusFrame<HTMLDivElement>({ name: label, ...options });
  return <div {...frame}>{children}</div>;
}
const frameOf = (label: string) => screen.getByRole('region', { name: label, hidden: true });

describe('useFocusFrame: one check after a loss (#4819)', () => {
  it('C2: a target that hands focus on keeps it there', async () => {
    const scene = (shown: boolean) => <>
      <Frame label="패널" target={() => byName('대상')}>
        <button type="button" onFocus={() => { byName('바깥').focus(); }}>대상</button>
        {shown && <button type="button">사라짐</button>}
      </Frame>
      <button type="button">바깥</button>
    </>;
    const view = render(scene(true));
    byName('사라짐').focus();
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(byName('바깥'));
    expect(trail).not.toContain(frameOf('패널'));
  });

  it('C3: a control focused before the frame registered is claimed', async () => {
    const scene = (shown: boolean) => <Frame label="패널">{shown && <input autoFocus aria-label="첫 칸" />}</Frame>;
    const view = render(scene(true));
    expect(active()).toBe(screen.getByRole('textbox'));
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it('C3: a ref attached again while the control has focus keeps the claim', async () => {
    function Scene({ shown }: { shown: boolean }) {
      const { ref, ...frame } = useFocusFrame<HTMLDivElement>({ name: '패널' });
      return <div {...frame} ref={node => ref(node)}>{shown && <button type="button">사라짐</button>}</div>;
    }
    const view = render(<Scene shown />);
    byName('사라짐').focus();
    view.rerender(<Scene shown />);
    view.rerender(<Scene shown={false} />);
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it('C3: the same while focus is in a portal of the frame', async () => {
    function Scene({ shown }: { shown: boolean }) {
      const { ref, ...frame } = useFocusFrame<HTMLDivElement>({ name: '패널' });
      return <div {...frame} ref={node => ref(node)}>{createPortal(<p>{shown && <button type="button">사라짐</button>}</p>, document.body)}</div>;
    }
    const view = render(<Scene shown />);
    byName('사라짐').focus();
    view.rerender(<Scene shown />);
    await settle();
    view.rerender(<Scene shown={false} />);
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it('C4: a frame inside a portal: inner first, then the owner of the portal', async () => {
    const scene = (step: number) => <Frame label="바깥 프레임">
      {step < 2 && createPortal(<Frame label="안쪽 프레임">{step < 1 && <button type="button">사라짐</button>}</Frame>, document.body)}
    </Frame>;
    const view = render(scene(0));
    byName('사라짐').focus();
    view.rerender(scene(1));
    await settle();
    expect(active()).toBe(frameOf('안쪽 프레임'));
    view.rerender(scene(2));
    await settle();
    expect(active()).toBe(frameOf('바깥 프레임'));
  });

  it('C11: a portal capture that forwards focus outside cannot reclaim it after removal', async () => {
    const scene = (shown: boolean) => <>
      <div onFocusCapture={event => {
        if (event.target === byName('떠 있는 것')) byName('바깥').focus();
      }}>
        <Frame label="패널">
          {shown && createPortal(<button type="button">떠 있는 것</button>, document.body)}
        </Frame>
      </div>
      {shown && <button type="button">바깥</button>}
    </>;
    const view = render(scene(true));
    const frame = frameOf('패널');
    byName('떠 있는 것').focus();
    expect(active()).toBe(byName('바깥'));
    expect.soft(focusFrameOwnsFocus(frame)).toBe(false);
    view.rerender(scene(false));
    // Leave time for an erroneous recovery after both controls leave.
    await settle();
    expect(active()).toBe(document.body);
    expect(trail).not.toContain(frame);
  });

  function Stack({ outer, inner, onOuter, onInner }: { outer: boolean; inner: boolean; onOuter: (open: boolean) => void; onInner: (open: boolean) => void }) {
    return <Frame label="패널">
      <Dialog open={outer} onOpenChange={onOuter}>
        <DialogTrigger>바깥 열기</DialogTrigger>
        <DialogContent>
          <DialogTitle>바깥</DialogTitle><DialogDescription>바깥 창</DialogDescription>
          <Frame label="창 안 프레임">
            <Dialog open={inner} onOpenChange={onInner}>
              <DialogTrigger>안쪽 열기</DialogTrigger>
              <DialogContent><DialogTitle>안쪽</DialogTitle><DialogDescription>안쪽 창</DialogDescription><button type="button">확인</button></DialogContent>
            </Dialog>
          </Frame>
        </DialogContent>
      </Dialog>
    </Frame>;
  }
  async function openStack() {
    let set!: { outer: (open: boolean) => void; inner: (open: boolean) => void };
    function Scene() {
      const [outer, setOuter] = useState(false);
      const [inner, setInner] = useState(false);
      set = { outer: setOuter, inner: setInner };
      return <Stack outer={outer} inner={inner} onOuter={setOuter} onInner={setInner} />;
    }
    render(<Scene />);
    byName('바깥 열기').focus();
    act(() => { set.outer(true); });
    await settle();
    byName('안쪽 열기').focus();
    act(() => { set.inner(true); });
    await settle();
    byName('확인').focus();
    trail = [];
    return set;
  }

  it('C4: only the inner overlay closes: its opener, and no frame on the way', async () => {
    const set = await openStack();
    act(() => { set.inner(false); });
    await settle();
    expect(active()).toBe(byName('안쪽 열기'));
    expect(trail).not.toContain(frameOf('패널'));
    expect(trail).not.toContain(frameOf('창 안 프레임'));
  });

  it('C4: both overlays close at once: the outer opener, and no frame on the way', async () => {
    const set = await openStack();
    act(() => { set.inner(false); set.outer(false); });
    await settle();
    expect(active()).toBe(byName('바깥 열기'));
    expect(trail).not.toContain(frameOf('패널'));
  });

  it.each(['with a trigger', 'without a trigger'])('C4: an overlay %s closed by an async commit returns focus before the frame acts', async kind => {
    let close!: () => void;
    function Scene() {
      const [open, setOpen] = useState(false);
      close = () => { setOpen(false); };
      const content = <DialogContent><DialogTitle>창</DialogTitle><DialogDescription>창</DialogDescription><button type="button">확인</button></DialogContent>;
      return <Frame label="패널">
        {kind === 'with a trigger'
          ? <Dialog open={open} onOpenChange={setOpen}><DialogTrigger>열기</DialogTrigger>{content}</Dialog>
          : <><button type="button" onClick={() => { setOpen(true); }}>열기</button><Dialog open={open} onOpenChange={setOpen}>{content}</Dialog></>}
      </Frame>;
    }
    // Outside `act`, so React's own scheduler decides when the commit and its passive effects run.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    render(<Scene />);
    byName('열기').focus();
    fireEvent.click(byName('열기'));
    await settle();
    byName('확인').focus();
    trail = [];
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      await new Promise(resolve => setTimeout(resolve, 5));
      close();
      await new Promise(resolve => setTimeout(resolve, 80));
    } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
    expect(active()).toBe(byName('열기'));
    expect(trail).not.toContain(frameOf('패널'));
  });

  it('N1: async dialog close under Chrome removal blur lets the dialog return focus before the frame acts', async () => {
    function Scene() {
      const [open, setOpen] = useState(false);
      return <Frame label="패널">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger>열기</DialogTrigger>
          <DialogContent>
            <DialogTitle>창</DialogTitle><DialogDescription>창</DialogDescription>
            <button type="button" onClick={() => { setTimeout(() => { flushSync(() => { setOpen(false); }); }, 0); }}>확인</button>
          </DialogContent>
        </Dialog>
      </Frame>;
    }
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const uninstall = installChromeRemovalBlurShim();
    try {
      render(<Scene />);
      byName('열기').focus();
      fireEvent.click(byName('열기'));
      await settle();
      const confirm = byName('확인');
      confirm.focus();
      trail = [];
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        fireEvent.pointerDown(confirm);
        fireEvent.click(confirm);
        await new Promise(resolve => setTimeout(resolve, 80));
      } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
      expect(active()).toBe(byName('열기'));
      expect(trail).not.toContain(frameOf('패널'));
    } finally { uninstall(); }
  });

  it('a dialog that suppresses its own return leaves focus to the frame', async () => {
    let close!: () => void;
    function Scene() {
      const [open, setOpen] = useState(true);
      close = () => { setOpen(false); };
      return <Frame label="패널"><Dialog open={open} onOpenChange={setOpen}><DialogContent onCloseAutoFocus={e => { e.preventDefault(); }}>
        <DialogTitle>창</DialogTitle><DialogDescription>창</DialogDescription><button type="button">확인</button></DialogContent></Dialog></Frame>;
    }
    render(<Scene />);
    await settle();
    byName('확인').focus();
    act(() => { close(); });
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it('C4: the end of a suspension while an overlay returns focus does not jump ahead', async () => {
    const scene = (open: boolean, suspended: boolean) => <Frame label="패널" suspended={suspended}>
      <Dialog open={open}><DialogTrigger>열기</DialogTrigger><DialogContent><DialogTitle>창</DialogTitle><DialogDescription>창</DialogDescription><button type="button">확인</button></DialogContent></Dialog>
    </Frame>;
    const view = render(scene(false, false));
    byName('열기').focus();
    view.rerender(scene(true, false));
    await settle();
    byName('확인').focus();
    trail = [];
    view.rerender(scene(false, true));
    view.rerender(scene(false, false));
    await settle();
    expect(active()).toBe(byName('열기'));
    expect(trail).not.toContain(frameOf('패널'));
  });

  it('C5: focus that arrives elsewhere with its events stopped still ends the claim', async () => {
    const scene = (step: number) => <>
      <Frame label="패널">{step < 1 && <button type="button">사라짐</button>}</Frame>
      {step < 2 && createPortal(<div onFocus={e => { e.stopPropagation(); }} ref={node => { node?.addEventListener('focusin', e => { e.stopPropagation(); }); }}><button type="button">남의 것</button></div>, document.body)}
    </>;
    const view = render(scene(0));
    byName('사라짐').focus();
    byName('남의 것').focus();
    await settle();
    view.rerender(scene(1));
    view.rerender(scene(2));
    await settle();
    expect(active()).toBe(document.body);
  });

  it('C5: ownership ends in the same task as the arrival, also when its events are stopped', () => {
    render(<>
      <Frame label="패널"><button type="button">안</button></Frame>
      <div ref={node => { node?.addEventListener('focusin', e => { e.stopPropagation(); }); }}><button type="button">남의 것</button></div>
    </>);
    byName('안').focus();
    expect(focusFrameOwnsFocus(frameOf('패널'))).toBe(true);
    byName('남의 것').focus();
    expect(focusFrameOwnsFocus(frameOf('패널'))).toBe(false);
  });

  it('focus moved by code while React dispatches nothing is still followed', async () => {
    function Mover() {
      useLayoutEffect(() => () => { byName('둘째').focus(); }, []);
      return <button type="button">첫째</button>;
    }
    const scene = (step: number) => <>
      <Frame label="가">{step < 1 && <Mover />}</Frame>
      <Frame label="나">{step < 2 && <button type="button">둘째</button>}</Frame>
    </>;
    const view = render(scene(0));
    byName('첫째').focus();
    view.rerender(scene(1));
    expect(active()).toBe(byName('둘째'));
    view.rerender(scene(2));
    await settle();
    expect(active()).toBe(frameOf('나'));
  });

  it('C6: a frame in another document recovers in that document', async () => {
    const host = document.createElement('iframe');
    document.body.append(host);
    const other = host.contentDocument!;
    const scene = (shown: boolean) => createPortal(<Frame label="다른 문서">{shown && <button type="button">사라짐</button>}</Frame>, other.body);
    const view = render(scene(true));
    other.querySelector('button')!.focus();
    expect(other.activeElement).toBe(other.querySelector('button'));
    view.rerender(scene(false));
    await settle();
    expect(other.activeElement).toBe(other.querySelector('[role=region]'));
    view.unmount();
    host.remove();
  });

  it('focus into an iframe is not taken back', async () => {
    const scene = (shown: boolean) => <>
      <Frame label="패널">{shown && <button type="button">사라짐</button>}</Frame>
      <iframe title="밖" tabIndex={0} />
    </>;
    const view = render(scene(true));
    byName('사라짐').focus();
    screen.getByTitle('밖').focus();
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(screen.getByTitle('밖'));
  });

  const nativeBlur = (from: HTMLElement, to: HTMLElement | null) => {
    from.blur(); // jsdom: BODY, with its own blur
    from.dispatchEvent(new FocusEvent('blur', { relatedTarget: to }));
  };

  it.each(['removed', 'disabled'])('C7: the destination of a move is %s before it arrives: the frame takes focus', async how => {
    const scene = (ok: boolean) => <Frame label="패널">
      <button type="button">출발</button>
      {(ok || how === 'disabled') && <button type="button" disabled={!ok}>도착</button>}
    </Frame>;
    const view = render(scene(true));
    byName('출발').focus();
    act(() => { nativeBlur(byName('출발'), byName('도착')); });
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it('a window switch (blur while the control stays active) keeps the claim', async () => {
    const scene = (shown: boolean) => <Frame label="패널">{shown && <button type="button">사라짐</button>}</Frame>;
    const view = render(scene(true));
    const control = byName('사라짐');
    control.focus();
    act(() => { fireEvent.blur(control, { relatedTarget: null }); });
    await settle();
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it.each([
    ['inside the frame', '여백', '패널'],
    ['outside the frame, on something that keeps focus where it is', '바깥 여백', '패널'],
  ])('a press %s with no release does not stop a later handover', async (_label, where, taker) => {
    const scene = (shown: boolean) => <>
      <Frame label="패널"><p>여백</p>{shown && <button type="button">사라짐</button>}</Frame><p>바깥 여백</p>
    </>;
    const view = render(scene(true));
    byName('사라짐').focus();
    fireEvent.pointerDown(screen.getByText(where));
    await settle();
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(frameOf(taker));
  });

  it('a press on empty space inside the frame that makes the control go: the frame takes focus', async () => {
    const scene = (shown: boolean) => <Frame label="패널"><p>여백</p>{shown && <button type="button">사라짐</button>}</Frame>;
    const view = render(scene(true));
    byName('사라짐').focus();
    fireEvent.pointerDown(screen.getByText('여백'));
    act(() => { nativeBlur(byName('사라짐'), null); });
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it('a press outside that makes the control go leaves focus where the person put it', async () => {
    const scene = (shown: boolean) => <>
      <Frame label="패널">{shown && <button type="button">사라짐</button>}</Frame><p>바깥 여백</p>
    </>;
    const view = render(scene(true));
    byName('사라짐').focus();
    fireEvent.pointerDown(screen.getByText('바깥 여백'));
    act(() => { nativeBlur(byName('사라짐'), null); });
    view.rerender(scene(false));
    await settle();
    expect(active()).toBe(document.body);
  });

  it.each([['a long', true], ['a short', false]])('%s hold behind `hidden` and `inert` gives focus to the frame or restores the control', async (_label, long) => {
    const scene = (held: boolean) => <Frame label="패널">
      {held && <p>읽는 중</p>}
      <div hidden={held} inert={held}><button type="button">남는 것</button></div>
    </Frame>;
    const view = render(scene(false));
    byName('남는 것').focus();
    trail = [];
    view.rerender(scene(true));
    act(() => { nativeBlur(byName('남는 것'), null); });
    const destination = long ? frameOf('패널') : byName('남는 것');
    if (long) { await settle(); expect(active()).toBe(destination); }
    view.rerender(scene(false));
    await settle();
    expect(trail).not.toContain(long ? byName('남는 것') : frameOf('패널'));
    expect(active()).toBe(destination);
  });

  it('a control that CSS no longer shows is lost', async () => {
    render(<Frame label="패널"><button type="button">접힘</button></Frame>);
    const control = byName('접힘');
    control.focus();
    Object.assign(control, { checkVisibility: () => false });
    act(() => { nativeBlur(control, null); });
    await settle();
    expect(active()).toBe(frameOf('패널'));
  });

  it.each(['short', 'long'])('C12: a %s inert hold gives focus to the frame or restores the control', async duration => {
    render(<Frame label="패널"><div><button type="button">남는 것</button></div></Frame>);
    const control = byName('남는 것');
    const wrapper = control.parentElement!;
    const frame = frameOf('패널');
    control.focus();
    wrapper.setAttribute('inert', '');
    act(() => { nativeBlur(control, null); });
    if (duration === 'long') {
      await settle();
      expect(frame).toHaveFocus();
    }
    wrapper.removeAttribute('inert');
    if (duration === 'long') {
      await settle();
      expect(frame).toHaveFocus();
    } else {
      await waitFor(() => expect(control).toHaveFocus());
      expect(trail).not.toContain(frame);
    }
  });

  it.each(['short', 'long'])('C19: a %s inert hold started during blur gives focus to the frame or restores the control', async duration => {
    render(<Frame label="패널"><div><button type="button">남는 것</button></div></Frame>);
    const control = byName('남는 것');
    const wrapper = control.parentElement!;
    const frame = frameOf('패널');
    const standIn = document.createElement('p');
    standIn.textContent = '읽는 중';
    control.focus();
    control.addEventListener('blur', () => {
      wrapper.setAttribute('inert', '');
      frame.append(standIn);
    }, { once: true });
    wrapper.hidden = true;
    control.blur();
    if (duration === 'long') {
      await settle();
    } else {
      // Let the observer see the hold, then release it before either timer task.
      await Promise.resolve();
    }
    expect(active()).toBe(duration === 'long' ? frame : document.body);
    wrapper.removeAttribute('inert');
    wrapper.hidden = false;
    standIn.remove();
    if (duration === 'long') {
      await settle();
      expect(frame).toHaveFocus();
    } else {
      await waitFor(() => expect(control).toHaveFocus());
      expect(trail).not.toContain(frame);
    }
  });

  it('waits while the only frame is inert and returns focus to the control when it can take focus', async () => {
    render(<Frame label="패널"><button type="button">남는 것</button></Frame>);
    const control = byName('남는 것');
    const frame = frameOf('패널');
    control.focus();
    frame.setAttribute('inert', '');
    act(() => { nativeBlur(control, null); });
    await settle();
    expect(document.body).toHaveFocus();
    frame.removeAttribute('inert');
    await waitFor(() => expect(control).toHaveFocus());
    expect(trail).not.toContain(frame);
  });

  it('C13: a hidden control hands over focus while sibling replacements continue', async () => {
    render(<Frame label="패널"><button type="button">접힘</button><p>행</p></Frame>);
    const control = byName('접힘');
    const frame = frameOf('패널');
    let sibling = screen.getByText('행');
    control.focus();
    control.hidden = true;
    act(() => { nativeBlur(control, null); });
    expect(active()).toBe(document.body);

    for (let i = 0; i < 60; i += 1) {
      await new Promise<void>(resolve => setTimeout(() => {
        const replacement = sibling.cloneNode() as HTMLElement;
        sibling.replaceWith(replacement);
        sibling = replacement;
        resolve();
      }, 0));
    }
    expect(frame).toHaveFocus();
  });

  it('C10: row churn beside the control does not subscribe again', async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const scene = (keys: number[]) => <Frame label="패널"><ul><li key="own"><button type="button">행</button></li>{keys.map(key => <li key={key}>{key}</li>)}</ul></Frame>;
    const view = render(scene([1]));
    byName('행').focus();
    const before = observe.mock.calls.length;
    for (let i = 2; i < 22; i += 1) { view.rerender(scene([i])); await act(async () => { await Promise.resolve(); }); }
    expect(observe.mock.calls.length - before).toBe(0);
  });

  it('a surviving frame whose own hold ends takes a loss from before it', async () => {
    function Scene({ shown, suspended }: { shown: boolean; suspended: boolean }) {
      const tab = useRef<HTMLButtonElement>(null);
      return <Frame label="패널" suspended={suspended} target={() => tab.current}><button ref={tab} type="button">탭</button>{shown && <button type="button">사라짐</button>}</Frame>;
    }
    const view = render(<Scene shown suspended={false} />);
    byName('사라짐').focus();
    view.rerender(<Scene shown={false} suspended />);
    await settle();
    expect(active()).toBe(document.body);
    view.rerender(<Scene shown={false} suspended={false} />);
    await settle();
    expect(active()).toBe(byName('탭'));
  });

  it('C21: portaled inner frame with both frames inert hands off to the outer target when only the outer is released', async () => {
    function Scene() {
      const outerTarget = useRef<HTMLButtonElement>(null);
      const innerTarget = useRef<HTMLButtonElement>(null);
      return (
        <Frame label="바깥 프레임" target={() => outerTarget.current}>
          <button ref={outerTarget} type="button">바깥 대상</button>
          {createPortal(
            <Frame label="안쪽 프레임" target={() => innerTarget.current}>
              <button ref={innerTarget} type="button">안쪽 대상</button>
              <button type="button">안쪽 버튼</button>
            </Frame>,
            document.body,
          )}
        </Frame>
      );
    }
    render(<Scene />);
    const outer = frameOf('바깥 프레임');
    const inner = frameOf('안쪽 프레임');
    const control = byName('안쪽 버튼');
    control.focus();
    outer.setAttribute('inert', '');
    inner.setAttribute('inert', '');
    act(() => { nativeBlur(control, null); });
    await settle();
    expect(active()).toBe(document.body);

    outer.removeAttribute('inert');
    await waitFor(() => expect(active()).toBe(byName('바깥 대상')));
  });

  it.each([
    ['inert', true, false],
    ['hidden', false, true],
    ['inert and hidden', true, true],
  ])('C21: control removed under a shared wrapper recovers on %s release', async (_label, useInert, useHidden) => {
    function Scene({ shown }: { shown: boolean }) {
      const outerTarget = useRef<HTMLButtonElement>(null);
      const innerTarget = useRef<HTMLButtonElement>(null);
      return (
        <div data-testid="shared-wrapper">
          <Frame label="바깥 프레임" target={() => outerTarget.current}>
            <button ref={outerTarget} type="button">바깥 대상</button>
            <Frame label="안쪽 프레임" target={() => innerTarget.current}>
              <button ref={innerTarget} type="button">안쪽 대상</button>
              {shown && <button type="button">사라짐</button>}
            </Frame>
          </Frame>
        </div>
      );
    }
    const view = render(<Scene shown />);
    const wrapper = screen.getByTestId('shared-wrapper');
    const control = byName('사라짐');
    control.focus();
    if (useInert) wrapper.setAttribute('inert', '');
    if (useHidden) wrapper.hidden = true;
    act(() => { nativeBlur(control, null); });
    view.rerender(<Scene shown={false} />);
    await settle();
    expect(active()).toBe(document.body);

    if (useInert) wrapper.removeAttribute('inert');
    if (useHidden) wrapper.hidden = false;
    await waitFor(() => expect(active()).toBe(byName('안쪽 대상')));
  });

  it('C21: frame concealed by a CSS class with no attribute recovers on a later content change', async () => {
    function Scene({ shown }: { shown: boolean }) {
      const target = useRef<HTMLButtonElement>(null);
      return (
        <Frame label="패널" target={() => target.current}>
          <button ref={target} type="button">대상</button>
          {shown && <button type="button">사라짐</button>}
        </Frame>
      );
    }
    const view = render(<Scene shown />);
    const frame = frameOf('패널');
    const target = byName('대상');
    const control = byName('사라짐');
    let hiddenByCss = false;
    const origFocus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      if (hiddenByCss && frame.contains(this)) return;
      origFocus.call(this, options);
    });
    control.focus();
    hiddenByCss = true;
    frame.classList.add('is-hidden');
    act(() => { nativeBlur(control, null); });
    view.rerender(<Scene shown={false} />);
    await settle();
    expect(active()).toBe(document.body);

    hiddenByCss = false;
    frame.classList.remove('is-hidden');
    const late = document.createElement('span');
    frame.append(late);
    await waitFor(() => expect(active()).toBe(target));
  });

  it('C21: extra waiting observer is off before loss, after recovery, after outside focus, after outside press, and after unmount', async () => {
    const activeWaiting = new Set<MutationObserver>();
    const origObserve = MutationObserver.prototype.observe;
    const origDisconnect = MutationObserver.prototype.disconnect;
    vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (this: MutationObserver, target, options) {
      if (options?.subtree) activeWaiting.add(this);
      return origObserve.call(this, target, options);
    });
    vi.spyOn(MutationObserver.prototype, 'disconnect').mockImplementation(function (this: MutationObserver) {
      activeWaiting.delete(this);
      return origDisconnect.call(this);
    });

    const scene = (mounted: boolean) => (
      <>
        <Frame label="다른 프레임"><button type="button">다른 버튼</button></Frame>
        {mounted && <Frame label="패널"><button type="button">본문</button></Frame>}
        <button type="button">바깥 버튼</button>
        <p>바깥 여백</p>
      </>
    );
    const view = render(scene(true));
    const enterWaiting = async () => {
      const frame = frameOf('패널');
      const control = byName('본문');
      control.focus();
      expect(activeWaiting.size).toBe(0);
      frame.setAttribute('inert', '');
      act(() => { nativeBlur(control, null); });
      await settle();
      expect(active()).toBe(document.body);
      expect(activeWaiting.size).toBe(1);
      return { frame, control };
    };

    // 1. Off before loss and after focus comes back.
    let state = await enterWaiting();
    state.frame.removeAttribute('inert');
    await waitFor(() => expect(active()).toBe(state.control));
    expect(activeWaiting.size).toBe(0);

    // 2. Off immediately after the person focuses another element.
    state = await enterWaiting();
    byName('바깥 버튼').focus();
    expect(activeWaiting.size).toBe(0);
    state.frame.removeAttribute('inert');

    // 3. Off immediately after focus moves into an iframe without focusin.
    state = await enterWaiting();
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    const activeSpy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(iframe);
    window.dispatchEvent(new FocusEvent('blur'));
    expect(activeWaiting.size).toBe(0);
    activeSpy.mockRestore();
    iframe.remove();
    state.frame.removeAttribute('inert');

    // 4. Off immediately after an outside press.
    state = await enterWaiting();
    fireEvent.pointerDown(screen.getByText('바깥 여백'));
    expect(activeWaiting.size).toBe(0);
    await settle();
    state.frame.removeAttribute('inert');

    // 5. Off immediately after the chain's last frame unmounts (even while another frame stays mounted).
    await enterWaiting();
    view.rerender(scene(false));
    expect(activeWaiting.size).toBe(0);
  });

  it.each(['outside element', 'outside press'] as const)('C21: while waiting, %s keeps focus where the person put it across release and content change', async action => {
    render(
      <>
        <Frame label="패널"><button type="button">본문</button></Frame>
        <button type="button">바깥 버튼</button>
        <p>바깥 여백</p>
      </>,
    );
    const frame = frameOf('패널');
    const control = byName('본문');
    control.focus();
    frame.setAttribute('inert', '');
    act(() => { nativeBlur(control, null); });
    await settle();
    expect(active()).toBe(document.body);

    if (action === 'outside element') {
      byName('바깥 버튼').focus();
    } else {
      fireEvent.pointerDown(screen.getByText('바깥 여백'));
      await settle();
    }

    frame.removeAttribute('inert');
    frame.append(document.createElement('span'));
    await settle();
    expect(active()).toBe(action === 'outside element' ? byName('바깥 버튼') : document.body);
  });
});
