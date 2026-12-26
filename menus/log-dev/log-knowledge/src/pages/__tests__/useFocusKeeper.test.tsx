// @vitest-environment jsdom
// A control that stays in the page but off (#3930): waited for while work runs, handed on like a removed one once it has settled.
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { nearbyControl, useFocusKeeper } from '../useFocusKeeper';

afterEach(cleanup);
type State = { off?: boolean; busy?: boolean; partBusy?: boolean; reload?: boolean };
function Area({ off = false, busy = false, partBusy = false, reload = false }: State) {
  const keep = useFocusKeeper(busy, (area, control) => nearbyControl(area, control) ?? screen.getByRole('heading'));
  return <div {...keep}><h1 tabIndex={-1}>제목</h1><button type="button">먼 단추</button>
    <article aria-busy={partBusy || undefined}><p><button type="button" disabled={off}>확인</button></p>{reload && <button type="button">다시 읽기</button>}</article>
  </div>;
}
function start() {
  const view = render(<Area />);
  const control = screen.getByRole('button', { name: '확인' });
  control.focus();
  return { control, show: (state: State) => view.rerender(<Area {...state} />) };
}

it.each([['the area', { busy: true }], ['the part around it', { partBusy: true }]])('waits while %s is busy, then goes to the nearest control that is on', (_name, running) => {
  const { control, show } = start();
  show({ off: true, reload: true, ...running });
  expect(document.activeElement).toBe(control);
  show({ off: true, reload: true });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 읽기' }));
});

it('goes to the named place when nothing beside the control is on', () => {
  const { show } = start();
  show({ off: true });
  expect(document.activeElement).toBe(screen.getByRole('heading'));
});

it('leaves focus the person moved inside the area while the work ran', () => {
  const { show } = start();
  show({ off: true, busy: true });
  screen.getByRole('button', { name: '먼 단추' }).focus();
  show({ off: true });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '먼 단추' }));
});

function Nested({ inner = true, control = true }: { inner?: boolean; control?: boolean }) {
  const outside = useFocusKeeper(false, () => screen.getByRole('heading')), inside = useFocusKeeper(false, () => null);
  return <div {...outside}><h1 tabIndex={-1}>제목</h1>{inner && <article {...inside}>{control && <button type="button">확인</button>}</article>}</div>;
}
it('takes over the focus of an area inside it only once that area is gone as a whole', () => {
  const view = render(<Nested />);
  screen.getByRole('button').focus();
  view.rerender(<Nested control={false} />);
  expect(document.activeElement).toBe(document.body);
  view.rerender(<Nested inner={false} />);
  expect(document.activeElement).toBe(screen.getByRole('heading'));
});
