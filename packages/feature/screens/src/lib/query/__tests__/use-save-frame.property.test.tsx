import { InfiniteQueryObserver, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';
import { configureApiClient } from '../../api/client';
import { createFeatureQueryClient } from '../query-client';
import { useSaveFrame } from '../use-save-frame';

const events = [
  'read start', 'read success', 'read changed', 'read omitted', 'read failure', 'read cancel',
  'page extension', 'manual write', 'save start', 'save answer', 'save failure',
  'key change', 'draw both', 'draw neither', 'screen close', 'screen reopen', 'session end',
] as const;

type Event = typeof events[number];
type Key = 'a' | 'b';

function deferredPage() {
  let resolve!: (items: string[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string[]>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function checkTimeline(events: Event[]) {
  const client = createFeatureQueryClient();
  let currentSession = true;
  configureApiClient({ basePath: '', isSessionCurrent: () => currentSession });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const mount = () => renderHook(() => useSaveFrame<number>(), { wrapper });
  const key = (id: Key) => ['frame', id];
  const reader = (id: Key) => {
    const pages = new Map<number, ReturnType<typeof deferredPage>>();
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key(id),
      queryFn: ({ pageParam }) => {
        const page = pages.get(pageParam);
        pages.delete(pageParam);
        return page?.promise ?? Promise.resolve(['server']);
      },
      enabled: false,
      initialPageParam: 0,
      getNextPageParam: (_last, _pages, pageParam) => pageParam + 1,
      retry: false,
    });
    return { observer, pages };
  };
  const readers = { a: reader('a'), b: reader('b') };
  const reads = new Map<Key, {
    page: ReturnType<typeof deferredPage>;
    done: Promise<unknown>;
    canConfirm: Set<number>;
  }>();
  const confirmed = new Map<Key, Set<number>>();
  const answers = new Set<Key>();
  let frame = mount();
  let open = true;
  let selected: Key = 'a';
  const display: { draw: 'one' | 'both' | 'none' } = { draw: 'one' };
  let lastSave = 0;
  const saves = new Map<number, {
    key: Key;
    visible: boolean;
    answered: boolean;
    command: ReturnType<ReturnType<typeof useSaveFrame<number>>['begin']>;
  }>();

  try {
    for (const event of events) {
      await act(async () => {
        const { observer, pages } = readers[selected];
        const read = reads.get(selected);
        // Settle newer submissions first if two writes overlap.
        const pending = Array.from(saves.entries()).reverse().find(([, save]) => !save.answered);
        switch (event) {
          case 'read start': {
            if (read) break;
            const page = deferredPage();
            pages.set(0, page);
            const canConfirm = new Set(Array.from(saves.entries())
              .filter(([, save]) => save.answered).map(([id]) => id));
            reads.set(selected, { page, done: observer.refetch(), canConfirm });
            break;
          }
          case 'read success':
          case 'read changed':
          case 'read omitted':
            if (!read) break;
            read.page.resolve(event === 'read success' ? ['server'] : event === 'read changed' ? ['changed'] : []);
            await read.done;
            reads.delete(selected);
            confirmed.set(selected, read.canConfirm);
            answers.add(selected);
            break;
          case 'read failure':
          case 'read cancel':
            if (!read) break;
            if (event === 'read failure') read.page.reject(new Error('Read failed'));
            else {
              await client.cancelQueries({ queryKey: key(selected) });
              read.page.resolve(['late after cancellation']);
            }
            await read.done;
            reads.delete(selected);
            break;
          case 'page extension':
            if (!read && answers.has(selected)) await observer.fetchNextPage();
            break;
          case 'manual write':
            if (answers.has(selected)) client.setQueryData(key(selected), (old: object) => ({ ...old, manual: true }));
            break;
          case 'save start': {
            if (!open || !currentSession) break;
            const id = ++lastSave;
            saves.set(id, { key: selected, visible: true, answered: false, command: frame.result.current.begin(selected, id) });
            break;
          }
          case 'save answer':
            if (!pending) break;
            pending[1].answered = true;
            pending[1].command.saved();
            break;
          case 'save failure':
            if (!pending) break;
            pending[1].command.failed();
            saves.delete(pending[0]);
            break;
          case 'key change':
            selected = selected === 'a' ? 'b' : 'a';
            display.draw = 'one';
            break;
          case 'draw both':
            display.draw = 'both';
            break;
          case 'draw neither':
            display.draw = 'none';
            break;
          case 'screen close':
            if (!open) break;
            frame.unmount();
            open = false;
            for (const save of saves.values()) save.visible = false;
            break;
          case 'screen reopen':
            if (open) break;
            frame = mount();
            open = true;
            break;
          case 'session end':
            currentSession = false;
            for (const save of saves.values()) save.visible = false;
            break;
        }
      });
      if (!open) continue;
      const { draw } = display;
      const drawn: [Key, ...Key[]] = draw === 'both' ? ['a', 'b'] : [selected];
      const expected = new Map<Key, number>();
      for (const [id, save] of saves) {
        if (draw !== 'none' && save.visible && drawn.some((key) =>
          answers.has(key) && !confirmed.get(key)?.has(id))) expected.set(save.key, id);
      }
      const [first, ...rest] = drawn.map((id) => draw === 'none' ? undefined : client.getQueryData<object>(key(id)));
      const observed = frame.result.current.on(first, ...rest)
        .map(({ id, target }) => [id, target]);
      expect(observed).toEqual(Array.from(expected));
    }
  } finally {
    if (open) frame.unmount();
    await client.cancelQueries();
    client.clear();
    configureApiClient({ basePath: '' });
  }
}

it('draws each save until a successful full read started after its acknowledgement', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...events), { maxLength: 35 }), checkTimeline), {
    numRuns: 60,
    examples: [
      [['read start', 'save start', 'save answer', 'read success', 'manual write', 'read start', 'read failure',
        'page extension', 'read start', 'read cancel', 'read start', 'read omitted']],
      [['read start', 'read success', 'save start', 'save answer', 'read start', 'read success']],
      [['read start', 'read success', 'save start', 'save start', 'save answer', 'save answer',
        'save start', 'save failure', 'read start', 'read changed']],
      [['read start', 'read success', 'save start', 'key change', 'read start', 'read success',
        'save start', 'save answer', 'save answer', 'draw neither', 'draw both', 'read start', 'read success',
        'key change', 'read start', 'read changed']],
      [['read start', 'read success', 'save start', 'screen close', 'read start', 'save answer',
        'screen reopen', 'read success', 'save start', 'save answer', 'session end']],
    ],
  });
});
