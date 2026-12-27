import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusGroupAfterLeave, focusSoon, focusTabSoon } from '../focusTab';
import { programmaticFocus } from '../programmaticFocus';

afterEach(() => {
  document.body.innerHTML = '';
  if (vi.isFakeTimers()) vi.advanceTimersByTime(400);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mountTabs(ids: string[], selected = ids[0]) {
  document.body.innerHTML = `<div id="root" data-panel-workspace data-workspace-mode="fit"><div data-dock-layout><div role="tablist">${
    ids.map(id => `<div role="tab" data-tab-panel-id="${id}" tabindex="0" aria-selected="${id === selected}"></div>`).join('')
  }</div></div><button id="other">other</button><button id="chip">chip</button></div>`;
  const root = document.getElementById('root')!;
  const tab = (id: string) => root.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`);
  return { root, tab, other: document.getElementById('other')!, chip: document.getElementById('chip')! };
}

describe('command focus hand-offs respect user focus moves (#4831)', () => {
  it.each(['focusTabSoon', 'focusGroupAfterLeave', 'focusSoon'] as const)(
    '%s leaves focus where the person moved it while the hand-off is still pending',
    kind => {
      vi.useFakeTimers();
      const { root, tab, other, chip } = mountTabs(['a', 'b', 'c'], 'b');
      if (kind === 'focusTabSoon') {
        focusTabSoon(() => root, 'a');
      } else if (kind === 'focusGroupAfterLeave') {
        const after = focusGroupAfterLeave(() => root, 'b', () => 'a');
        tab('b')!.remove();
        tab('c')!.setAttribute('aria-selected', 'true');
        after();
      } else {
        focusSoon(() => chip);
      }
      other.focus();
      vi.advanceTimersByTime(350);
      expect(document.activeElement).toBe(other);
    },
  );

  it('a programmatic dock focus in between does not end a pending command hand-off', () => {
    vi.useFakeTimers();
    const { root, tab } = mountTabs(['a']);
    focusTabSoon(() => root, 'b');
    programmaticFocus(() => { tab('a')!.focus(); });
    expect(document.activeElement).toBe(tab('a'));
    vi.advanceTimersByTime(30);
    root.querySelector('[role="tablist"]')!.insertAdjacentHTML('beforeend', '<div role="tab" data-tab-panel-id="b" tabindex="0"></div>');
    vi.advanceTimersByTime(35);
    expect(document.activeElement).toBe(tab('b'));
  });

  it('still focuses a tab that is drawn late when the person has not moved focus', () => {
    vi.useFakeTimers();
    const { root, tab } = mountTabs(['a']);
    focusTabSoon(() => root, 'late');
    vi.advanceTimersByTime(120);
    expect(document.activeElement).toBe(document.body);
    root.querySelector('[role="tablist"]')!.insertAdjacentHTML('beforeend', '<div role="tab" data-tab-panel-id="late" tabindex="0"></div>');
    vi.advanceTimersByTime(35);
    expect(document.activeElement).toBe(tab('late'));
  });

  it.each(['focused', 'gave up', 'stopped', 'workspace gone', 'cancelled'] as const)(
    'removes its focusin listener when the hand-off ends (%s)',
    end => {
      vi.useFakeTimers();
      const added = new Map<EventListenerOrEventListenerObject, boolean>();
      const realAdd = document.addEventListener.bind(document);
      const realRemove = document.removeEventListener.bind(document);
      const captureOf = (options?: boolean | AddEventListenerOptions) =>
        typeof options === 'boolean' ? options : Boolean(options?.capture);
      vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
        if (type === 'focusin' && listener) added.set(listener, captureOf(options));
        realAdd(type, listener, options);
      });
      vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
        if (type === 'focusin' && listener && added.get(listener) === captureOf(options)) added.delete(listener);
        realRemove(type, listener, options);
      });

      const { root, tab, other } = mountTabs(end === 'gave up' ? ['a'] : ['a', 'b']);
      const cancel = focusTabSoon(() => root, 'b');
      expect(added.size).toBe(1);
      if (end === 'focused') {
        vi.advanceTimersByTime(5);
        expect(document.activeElement).toBe(tab('b'));
      } else if (end === 'gave up') {
        vi.advanceTimersByTime(350);
        expect(document.activeElement).toBe(document.body);
      } else if (end === 'stopped') {
        other.focus();
      } else if (end === 'workspace gone') {
        root.remove();
        vi.advanceTimersByTime(5);
      } else {
        cancel();
      }
      expect(added.size).toBe(0);
    },
  );

  it.each([
    ['focused', true, 'focused'],
    ['gave up', false, 'gave-up'],
    ['interrupted', true, 'interrupted'],
    ['stopped', true, 'stopped'],
    ['cancelled', true, 'cancelled'],
  ] as const)(
    'focusSoon reports %s outcome to done and honors preventScroll',
    (label, hasChip, expected) => {
      vi.useFakeTimers();
      const { root, other, chip } = mountTabs(['a']);
      if (!hasChip) chip.remove();
      const focusSpy = vi.spyOn(chip, 'focus');
      const done = vi.fn();
      let live = true;
      const cancel = focusSoon(() => (chip.isConnected ? chip : null), undefined, () => live && root.isConnected, done, { preventScroll: true });
      if (label === 'focused') {
        vi.advanceTimersByTime(5);
        expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
      } else if (label === 'gave up') {
        vi.advanceTimersByTime(350);
      } else if (label === 'interrupted') {
        other.focus();
      } else if (label === 'stopped') {
        live = false;
        vi.advanceTimersByTime(5);
      } else {
        cancel();
      }
      expect(done).toHaveBeenCalledTimes(1);
      expect(done).toHaveBeenCalledWith(expected);
    },
  );
});
