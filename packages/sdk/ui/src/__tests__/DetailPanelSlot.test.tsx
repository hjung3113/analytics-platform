import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createContext, StrictMode, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { DetailPanelSlotProvider, useDetailPanelSlot, useDetailPanelSlotHost } from '../DetailPanelSlot';
import { useDetailPanelContent } from '../layout/useDetailPanelContent';
import { DetailPanelFullscreenContext } from '../panel/DetailPanelFullscreenContext';

const PageContext = createContext('missing');
function Consumer({ name }: { name: string }) {
  const host = useDetailPanelSlot();
  const value = useContext(PageContext);
  return host ? createPortal(<button>{name}:{value}</button>, host) : null;
}
function Host() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="Detail slot" data-open={slot.open} data-expanded={slot.expanded} />;
}
function Fixture({ first = true, second = false }: { first?: boolean; second?: boolean }) {
  return <DetailPanelSlotProvider>
    <PageContext.Provider value="page">{first && <Consumer name="first" />}{second && <Consumer name="second" />}</PageContext.Provider>
    <Host />
  </DetailPanelSlotProvider>;
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('registers, portals with page context, and empties the host on unmount (StrictMode)', () => {
  const view = render(<StrictMode><Fixture /></StrictMode>);
  const host = screen.getByRole('complementary', { name: 'Detail slot' });
  expect(host.contains(screen.getByRole('button', { name: 'first:page' }))).toBe(true);
  view.rerender(<StrictMode><Fixture first={false} /></StrictMode>);
  expect(host.getAttribute('data-open')).toBe('false');
  expect(host.childElementCount).toBe(0);
});

it('last registrant wins, rerenders do not reclaim the slot, and cleanup restores the previous one', () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const view = render(<Fixture />);
  view.rerender(<Fixture second />);
  expect(screen.queryByRole('button', { name: 'first:page' })).toBeNull();
  expect(screen.getByRole('button', { name: 'second:page' })).toBeTruthy();
  expect(warning).toHaveBeenCalledTimes(1);
  view.rerender(<Fixture second />);
  expect(screen.getByRole('button', { name: 'second:page' })).toBeTruthy();
  view.rerender(<Fixture />);
  expect(screen.getByRole('button', { name: 'first:page' })).toBeTruthy();
});

it('cleaning up an overridden registrant leaves the winner in place', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const view = render(<Fixture second />);
  view.rerender(<Fixture first={false} second />);
  expect(screen.getByRole('button', { name: 'second:page' })).toBeTruthy();
});

it('suppresses overlap warnings in production', () => {
  vi.stubEnv('NODE_ENV', 'production'); // the value a production build replaces statically (#2951)
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  render(<Fixture second />);
  expect(warning).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'second:page' })).toBeTruthy();
});

function Content({ name, node }: { name: string; node: ReactNode | undefined }) {
  useDetailPanelContent(node);
  return <span>{name}</span>;
}
function FullscreenProbe({ label }: { label: string }) {
  const fullscreen = useContext(DetailPanelFullscreenContext);
  return <button onClick={fullscreen?.toggle}>{label}:{fullscreen === null ? 'none' : String(fullscreen.expanded)}</button>;
}
function ContentFixture({ slots }: { slots: Record<string, ReactNode | undefined> }) {
  return <DetailPanelSlotProvider>
    <FullscreenProbe label="children" />
    {Object.entries(slots).map(([name, node]) => <Content key={name} name={name} node={node} />)}
    <Host />
  </DetailPanelSlotProvider>;
}
const host = () => screen.getByRole('complementary', { name: 'Detail slot' });
const panel = (label = 'panel') => <FullscreenProbe label={label} />;

it('a closed (null) content registrant hides the previous one, renders nothing, and returns it on cleanup', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const view = render(<ContentFixture slots={{ a: panel('a') }} />);
  expect(host().getAttribute('data-open')).toBe('true');
  view.rerender(<ContentFixture slots={{ a: panel('a'), b: null }} />);
  expect(host().getAttribute('data-open')).toBe('false');
  expect(host().childElementCount).toBe(0);
  view.rerender(<ContentFixture slots={{ a: panel('a') }} />);
  expect(host().getAttribute('data-open')).toBe('true');
  expect(screen.getByRole('button', { name: 'a:false' })).toBeTruthy();
});

it('a registrant keeps its place when its content changes between node and null', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const view = render(<ContentFixture slots={{ a: panel('a'), b: panel('b') }} />);
  view.rerender(<ContentFixture slots={{ a: panel('a'), b: null }} />);
  expect(host().getAttribute('data-open')).toBe('false');
  view.rerender(<ContentFixture slots={{ a: panel('a'), b: panel('b') }} />);
  expect(screen.getByRole('button', { name: 'b:false' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'a:false' })).toBeNull();
});

it('toggle and Escape switch expanded; the context reaches content and portal registrants', () => {
  render(<ContentFixture slots={{ a: panel() }} />);
  expect(host().getAttribute('data-expanded')).toBe('false');
  expect(screen.getByRole('button', { name: 'children:false' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'panel:false' }));
  expect(host().getAttribute('data-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'panel:true' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'children:true' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'panel:true' }));
  expect(host().getAttribute('data-expanded')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'panel:false' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(host().getAttribute('data-expanded')).toBe('false');
});

it('Escape with a defaultPrevented event does not collapse', () => {
  render(<ContentFixture slots={{ a: panel() }} />);
  fireEvent.click(screen.getByRole('button', { name: 'panel:false' }));
  act(() => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
  });
  expect(host().getAttribute('data-expanded')).toBe('true');
});

it.each([
  ['the active content becomes null', { a: null }],
  ['the registrant clears', { a: undefined }],
] as const)('expanded resets when %s', (_name, next) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const view = render(<ContentFixture slots={{ a: panel('a') }} />);
  fireEvent.click(screen.getByRole('button', { name: 'a:false' }));
  expect(host().getAttribute('data-expanded')).toBe('true');
  view.rerender(<ContentFixture slots={next} />);
  expect(host().getAttribute('data-expanded')).toBe('false');
  view.rerender(<ContentFixture slots={{ a: panel('a') }} />);
  expect(host().getAttribute('data-expanded')).toBe('false');
});

it('expanded resets when the registrant unmounts', () => {
  const view = render(<ContentFixture slots={{ a: panel('a') }} />);
  fireEvent.click(screen.getByRole('button', { name: 'a:false' }));
  view.rerender(<ContentFixture slots={{}} />);
  expect(host().getAttribute('data-expanded')).toBe('false');
  expect(host().getAttribute('data-open')).toBe('false');
});

it('portal registrants start open and collapsed', () => {
  render(<Fixture />);
  expect(host().getAttribute('data-open')).toBe('true');
  expect(host().getAttribute('data-expanded')).toBe('false');
});

it('the host hook returns the same toggle the portaled content receives', () => {
  function ToggleHost() {
    const slot = useDetailPanelSlotHost();
    return <aside ref={slot.ref} aria-label="Detail slot" data-expanded={slot.expanded}><button onClick={slot.toggle}>host-toggle</button></aside>;
  }
  render(<DetailPanelSlotProvider>
    <Content name="a" node={panel()} />
    <ToggleHost />
  </DetailPanelSlotProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'host-toggle' }));
  expect(host().getAttribute('data-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'panel:true' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'host-toggle' }));
  expect(host().getAttribute('data-expanded')).toBe('false');
});

function ClosingPortal({ name, onClose }: { name: string; onClose: () => void }) {
  const target = useDetailPanelSlot({ onSuperseded: onClose });
  return target ? createPortal(<button>{name}</button>, target) : null;
}

it.each([false, true])('closes only the outgoing portal once in StrictMode (simultaneous=%s), even without a host', simultaneous => {
  const first = vi.fn();
  const second = vi.fn();
  function ClosingFixture({ add = simultaneous, attach = false }: { add?: boolean; attach?: boolean }) {
    const [open, setOpen] = useState(true);
    const [winner, setWinner] = useState(true);
    return <DetailPanelSlotProvider>
      {open && <ClosingPortal name="old" onClose={() => { first(); setOpen(false); }} />}
      {add && winner && <ClosingPortal name="winner" onClose={second} />}
      <button onClick={() => setWinner(false)}>remove winner</button>
      {attach && <Host />}
    </DetailPanelSlotProvider>;
  }
  const view = render(<StrictMode><ClosingFixture /></StrictMode>);
  view.rerender(<StrictMode><ClosingFixture add /></StrictMode>);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
  view.rerender(<StrictMode><ClosingFixture add attach /></StrictMode>);
  expect(screen.getByRole('button', { name: 'winner' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'remove winner' }));
  expect(host().childElementCount).toBe(0);
  expect(first).toHaveBeenCalledTimes(1);
});

it.each(['node', 'null'])('new content %s supersedes a portal; updates and undefined do not', kind => {
  const node = kind === 'node' ? <p>content</p> : null;
  const closed = vi.fn();
  function Mixed({ value, portal = true }: { value: ReactNode | undefined; portal?: boolean }) {
    return <DetailPanelSlotProvider>
      <Content name="content" node={value} />
      {portal && <ClosingPortal name="portal" onClose={closed} />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const view = render(<Mixed value={node} />);
  expect(closed).not.toHaveBeenCalled();
  view.rerender(<Mixed value={<p>updated</p>} />);
  expect(screen.getByRole('button', { name: 'portal' })).toBeTruthy();
  expect(closed).not.toHaveBeenCalled();
  view.rerender(<Mixed value={undefined} />);
  expect(closed).not.toHaveBeenCalled();
  view.rerender(<Mixed value={node} />);
  expect(closed).toHaveBeenCalledTimes(1);
  view.rerender(<Mixed value={undefined} portal={false} />);
  expect(closed).toHaveBeenCalledTimes(1);
});

it.each([false, true])('notifies a surviving portal again after it resumes and is superseded (StrictMode=%s)', strict => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const superseded = vi.fn();
  function ResumingFixture({ winner }: { winner?: 'b' | 'c' }) {
    return <DetailPanelSlotProvider>
      <ClosingPortal name="a" onClose={superseded} />
      {winner && <Consumer key={winner} name={winner} />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const fixture = (winner?: 'b' | 'c') => strict
    ? <StrictMode><ResumingFixture winner={winner} /></StrictMode>
    : <ResumingFixture winner={winner} />;
  const view = render(fixture());
  expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
  view.rerender(fixture('b'));
  expect(screen.getByRole('button', { name: 'b:missing' })).toBeTruthy();
  expect(superseded).toHaveBeenCalledTimes(1);
  view.rerender(fixture());
  expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
  expect(superseded).toHaveBeenCalledTimes(1);
  view.rerender(fixture('c'));
  expect(screen.getByRole('button', { name: 'c:missing' })).toBeTruthy();
  expect(superseded).toHaveBeenCalledTimes(2);
});

it.each([false, true])('notifies a surviving portal when the winner is replaced in one commit (StrictMode=%s)', strict => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const superseded = vi.fn();
  function ReplacingFixture({ winner }: { winner?: 'b' | 'c' }) {
    return <DetailPanelSlotProvider>
      <ClosingPortal name="a" onClose={superseded} />
      {winner && <Consumer key={winner} name={winner} />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const fixture = (winner?: 'b' | 'c') => strict
    ? <StrictMode><ReplacingFixture winner={winner} /></StrictMode>
    : <ReplacingFixture winner={winner} />;
  const view = render(fixture());
  expect(screen.getByRole('button', { name: 'a' })).toBeTruthy();
  view.rerender(fixture('b'));
  expect(screen.getByRole('button', { name: 'b:missing' })).toBeTruthy();
  expect(superseded).toHaveBeenCalledTimes(1);
  view.rerender(fixture('c'));
  expect(screen.getByRole('button', { name: 'c:missing' })).toBeTruthy();
  expect(superseded).toHaveBeenCalledTimes(2);
});

it('notifies once when slot activation mounts a winner under StrictMode', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const superseded = vi.fn();
  function WinnerWhenOpen() {
    const { open } = useDetailPanelSlotHost();
    return open ? <Consumer name="b" /> : null;
  }
  render(<StrictMode><DetailPanelSlotProvider>
    <ClosingPortal name="a" onClose={superseded} />
    <WinnerWhenOpen />
    <Host />
  </DetailPanelSlotProvider></StrictMode>);
  expect(screen.getByRole('button', { name: 'b:missing' })).toBeTruthy();
  expect(superseded).toHaveBeenCalledTimes(1);
});

it('own unregister and removing the winner never notify an inactive portal', () => {
  const closed = vi.fn();
  function Pair({ first = true, second = false }: { first?: boolean; second?: boolean }) {
    return <DetailPanelSlotProvider>
      {first && <ClosingPortal name="first" onClose={closed} />}
      {second && <Consumer name="second" />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const view = render(<Pair />);
  view.rerender(<Pair first={false} />);
  expect(closed).not.toHaveBeenCalled();
  view.rerender(<Pair second />);
  expect(closed).toHaveBeenCalledTimes(1);
  view.rerender(<Pair />);
  expect(closed).toHaveBeenCalledTimes(1);
});

function ScopedPortal({ name, scope, onSuperseded }: { name: string; scope?: string; onSuperseded: (takeover: { sameScope: boolean }) => void }) {
  const target = useDetailPanelSlot({ onSuperseded, ...(scope === undefined ? {} : { scope }) });
  return target ? createPortal(<button>{name}</button>, target) : null;
}

it.each([
  ['p1', 'p1', true],
  ['p1', 'p2', false],
  ['p1', undefined, false],
  [undefined, undefined, false],
] as const)('a takeover tells the outgoing portal whether the winner shares its scope (%s ← %s)', (outgoingScope, winnerScope, sameScope) => {
  const outgoing = vi.fn();
  function Pair({ second = false }: { second?: boolean }) {
    return <DetailPanelSlotProvider>
      <ScopedPortal name="first" scope={outgoingScope} onSuperseded={outgoing} />
      {second && <ScopedPortal name="second" scope={winnerScope} onSuperseded={() => {}} />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const view = render(<StrictMode><Pair /></StrictMode>);
  view.rerender(<StrictMode><Pair second /></StrictMode>);
  expect(outgoing).toHaveBeenCalledTimes(1);
  expect(outgoing).toHaveBeenCalledWith({ sameScope });
  view.rerender(<StrictMode><Pair /></StrictMode>);
  expect(screen.getByRole('button', { name: 'first' })).toBeTruthy();
});

it('an unscoped takeover ends the outgoing winner and the registrants it held by handoff; unrelated ones are untouched (#3026 C1)', () => {
  const calls: string[] = [];
  const note = (name: string) => ({ sameScope }: { sameScope: boolean }) => calls.push(`${name}:${sameScope}`);
  function Chain({ b = false, c = false }: { b?: boolean; c?: boolean }) {
    return <DetailPanelSlotProvider>
      <ScopedPortal name="other" scope="p9" onSuperseded={note('other')} />
      <ScopedPortal name="a" scope="p1" onSuperseded={note('a')} />
      {b && <ScopedPortal name="b" scope="p1" onSuperseded={note('b')} />}
      {c && <ScopedPortal name="c" onSuperseded={note('c')} />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const view = render(<Chain />);
  expect(calls).toEqual(['other:false']);
  view.rerender(<Chain b />);
  expect(calls).toEqual(['other:false', 'a:true']);
  view.rerender(<Chain b c />);
  expect(calls).toEqual(['other:false', 'a:true', 'b:false', 'a:false']);
});

it('changing only a parked portal\'s scope neither re-registers nor takes the slot; the next takeover reads the new scope (#3026 C3)', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const a = vi.fn();
  const b = vi.fn();
  function Pair({ scope, third = false }: { scope?: string; third?: boolean }) {
    return <DetailPanelSlotProvider>
      <ScopedPortal name="a" scope={scope} onSuperseded={a} />
      <ScopedPortal name="b" scope="p1" onSuperseded={b} />
      {third && <ScopedPortal name="third" scope="p2" onSuperseded={() => {}} />}
      <Host />
    </DetailPanelSlotProvider>;
  }
  const view = render(<Pair />);
  expect(a).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'b' })).toBeTruthy();
  view.rerender(<Pair scope="p2" />);
  expect(b).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'b' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'a' })).toBeNull();
  view.rerender(<Pair scope="p2" third />);
  expect(b).toHaveBeenCalledWith({ sameScope: false });
});

// #3662 S3: `reveal` is decided by the slot at request time, and every real takeover reaches the registrant it displaces.
function Revealing({ name, reveal, superseded }: { name: string; reveal: number; superseded: (name: string) => void }) {
  const host = useDetailPanelSlot({ reveal, onSuperseded: () => superseded(name) });
  return host ? createPortal(<button>{name}</button>, host) : null;
}
function ActivationHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="Detail slot" data-activation={slot.activation} />;
}
function RevealFixture({ a = 0, b = 0, showB = true, superseded }: { a?: number; b?: number; showB?: boolean; superseded: (name: string) => void }) {
  return <DetailPanelSlotProvider>
    <Revealing name="A" reveal={a} superseded={superseded} />
    {showB && <Revealing name="B" reveal={b} superseded={superseded} />}
    <ActivationHost />
  </DetailPanelSlotProvider>;
}

it('tells a registrant each time the same winner takes the slot from it again through reveal (#3662 S3)', () => {
  const superseded = vi.fn();
  const view = render(<StrictMode><RevealFixture superseded={superseded} /></StrictMode>);
  expect(screen.getByRole('button', { name: 'B' })).toBeTruthy();
  expect(superseded.mock.calls.map(([name]) => name)).toEqual(['A']);
  view.rerender(<StrictMode><RevealFixture a={1} superseded={superseded} /></StrictMode>);
  expect(screen.getByRole('button', { name: 'A' })).toBeTruthy();
  view.rerender(<StrictMode><RevealFixture a={1} b={1} superseded={superseded} /></StrictMode>);
  expect(screen.getByRole('button', { name: 'B' })).toBeTruthy();
  expect(superseded.mock.calls.map(([name]) => name)).toEqual(['A', 'B', 'A']);
});

it('does nothing for a reveal of the registrant that comes back in front in the same commit (#3662 S3)', () => {
  const superseded = vi.fn();
  const view = render(<RevealFixture superseded={superseded} />);
  const host = screen.getByRole('complementary', { name: 'Detail slot' });
  const activation = host.getAttribute('data-activation');
  view.rerender(<RevealFixture a={1} showB={false} superseded={superseded} />);
  expect(screen.getByRole('button', { name: 'A' })).toBeTruthy();
  expect(host.getAttribute('data-activation')).toBe(activation);
  expect(superseded.mock.calls.map(([name]) => name)).toEqual(['A']);
});
