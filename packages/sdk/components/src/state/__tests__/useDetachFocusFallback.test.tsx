// @vitest-environment jsdom
import { StrictMode, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusHome } from '@ap/ui';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDetachFocusFallback } from '../useDetachFocusFallback';

afterEach(cleanup);

function Owner({ shown, onFallback, mode = 'plain' }: { shown: boolean; onFallback: () => void; mode?: 'plain' | 'uncounted' }) {
  const layer = useRef<HTMLDivElement>(null);
  const watch = useDetachFocusFallback(onFallback, mode === 'plain' ? () => [layer.current] : undefined);
  return <>
    <button type="button">stays</button>
    {shown && <div ref={watch}>
      <button type="button">leaves</button>
      {createPortal(<div ref={layer}><button type="button">in the layer</button></div>, document.body)}
    </div>}
  </>;
}

for (const strict of [false, true]) {
  const show = (node: React.ReactElement) => strict ? <StrictMode>{node}</StrictMode> : node;
  it.each(['leaves', 'in the layer'])(`hands focus over once when «%s» goes with it${strict ? ' in Strict Mode' : ''}`, name => {
    const onFallback = vi.fn<() => void>();
    const view = render(show(<Owner shown onFallback={onFallback} />));
    screen.getByRole('button', { name }).focus();
    view.rerender(show(<Owner shown={false} onFallback={onFallback} />));
    expect(onFallback).toHaveBeenCalledOnce();
  });
}

it('leaves focus that is elsewhere, already lost, or in a layer it was not told of', () => {
  const onFallback = vi.fn<() => void>();
  const view = render(<Owner shown onFallback={onFallback} />);
  screen.getByRole('button', { name: 'stays' }).focus();
  view.rerender(<Owner shown={false} onFallback={onFallback} />);
  expect(screen.getByRole('button', { name: 'stays' })).toHaveFocus();

  view.rerender(<Owner shown onFallback={onFallback} />);
  screen.getByRole('button', { name: 'stays' }).blur();
  view.rerender(<Owner shown={false} onFallback={onFallback} />);

  view.rerender(<Owner shown mode="uncounted" onFallback={onFallback} />);
  screen.getByRole('button', { name: 'in the layer' }).focus();
  view.rerender(<Owner shown={false} mode="uncounted" onFallback={onFallback} />);
  expect(onFallback).not.toHaveBeenCalled();
});

it('leaves focus to the enclosing home when the named neighbour is gone too', async () => {
  function Area({ shown }: { shown: boolean }) {
    const home = useFocusHome<HTMLDivElement>();
    const neighbour = useRef<HTMLButtonElement>(null);
    const watch = useDetachFocusFallback(() => neighbour.current?.focus());
    return <div data-testid="home" {...home}>{shown && <><button ref={neighbour} type="button">neighbour</button><button ref={watch} type="button">leaves</button></>}</div>;
  }
  const view = render(<Area shown />);
  screen.getByRole('button', { name: 'leaves' }).focus();
  view.rerender(<Area shown={false} />);
  await waitFor(() => expect(screen.getByTestId('home')).toHaveFocus());
});
