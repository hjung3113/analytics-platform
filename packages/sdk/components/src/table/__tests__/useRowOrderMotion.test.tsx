// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRowOrderMotion } from '../useRowOrderMotion';

const timing = vi.hoisted(() => vi.fn(() => ({ durationMs: 180, easing: 'linear' })));
vi.mock('@ap/ui', async importOriginal => ({ ...await importOriginal<typeof import('@ap/ui')>(), readMotionTiming: timing }));

const animate = vi.fn(() => ({ cancel: vi.fn() }));
let originalAnimate: PropertyDescriptor | undefined;

function Rows({ entries }: { entries: readonly (readonly [string, number])[] }) {
  const ref = useRowOrderMotion(entries.map(([name]) => name));
  return <table><tbody ref={ref}>{entries.map(([name, value]) =>
    <tr key={name}><td>{name}</td><td>{value}</td></tr>
  )}</tbody></table>;
}

beforeEach(() => {
  originalAnimate = Object.getOwnPropertyDescriptor(HTMLTableRowElement.prototype, 'animate');
  Object.defineProperty(HTMLTableRowElement.prototype, 'animate', { configurable: true, value: animate });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLTableRowElement) {
    return this.sectionRowIndex * 30;
  });
});

afterEach(() => {
  cleanup();
  if (originalAnimate) Object.defineProperty(HTMLTableRowElement.prototype, 'animate', originalAnimate);
  else Reflect.deleteProperty(HTMLTableRowElement.prototype, 'animate');
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('row order motion', () => {
  it('moves retained rows while switching order and values immediately', () => {
    const { rerender } = render(<Rows entries={[['Alpha', 3], ['Beta', 2]]} />);
    const alpha = screen.getAllByRole('row')[0];
    rerender(<Rows entries={[['Beta', 4], ['Alpha', 1]]} />);
    const rows = screen.getAllByRole('row');
    expect(rows.map(row => row.textContent)).toEqual(['Beta4', 'Alpha1']);
    expect(rows[1]).toBe(alpha);
    expect(animate.mock.calls).toEqual([
      [[{ translate: '0 30px' }, { translate: '0 0' }], { duration: 180, easing: 'linear' }],
      [[{ translate: '0 -30px' }, { translate: '0 0' }], { duration: 180, easing: 'linear' }],
    ]);
    rerender(<Rows entries={[['Beta', 5], ['Alpha', 2]]} />);
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it('switches to the same row order and values with reduced motion', () => {
    timing.mockReturnValue({ durationMs: 0, easing: 'linear' });
    const { rerender } = render(<Rows entries={[['Alpha', 3], ['Beta', 2]]} />);
    rerender(<Rows entries={[['Beta', 4], ['Alpha', 1]]} />);
    expect(screen.getAllByRole('row').map(row => row.textContent)).toEqual(['Beta4', 'Alpha1']);
    expect(animate).not.toHaveBeenCalled();
    timing.mockReturnValue({ durationMs: 180, easing: 'linear' });
  });

  it('settles a direct drag reorder when an unrelated update retains the same row order', () => {
    const cancel = vi.fn();
    animate.mockReturnValue({ cancel });
    function DragRows({ keys, dragUpdate }: { keys: string[]; dragUpdate?: object }) {
      const ref = useRowOrderMotion(keys, { dragUpdate });
      return <table><tbody ref={ref}>{keys.map(key => <tr key={key}><td>{key}</td></tr>)}</tbody></table>;
    }
    const { rerender } = render(<DragRows keys={['Alpha', 'Beta']} />);
    rerender(<DragRows keys={['Beta', 'Alpha']} />);
    expect(animate).not.toHaveBeenCalled();
    rerender(<DragRows keys={['Alpha', 'Beta']} dragUpdate={{}} />);
    expect(animate).toHaveBeenCalledTimes(2);
    rerender(<DragRows keys={['Alpha', 'Beta']} />);
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
