import { InfiniteQueryObserver, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import fc from 'fast-check';
import { useLayoutEffect, type ReactNode } from 'react';
import { expect, it } from 'vitest';
import { configureApiClient } from '../../api/client';
import { createFeatureQueryClient } from '../query-client';
import { useSaveFrame } from '../use-save-frame';

const events = [
  'read start', 'read success', 'read changed', 'read omitted', 'read failure', 'read cancel',
  'page extension', 'manual write', 'manual copy', 'save start', 'save answer', 'save failure',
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
  const key = (id: Key) => ['frame', id];
  const reader = (id: Key) => {
    const pages = new Map<number, ReturnType<typeof deferredPage>>();
    const options = {
      queryKey: key(id),
      queryFn: ({ pageParam }: { pageParam: number }) => {
        const page = pages.get(pageParam);
        pages.delete(pageParam);
        return page?.promise ?? Promise.resolve(['server']);
      },
      enabled: false,
      initialPageParam: 0,
      getNextPageParam: (_last: string[], _pages: string[][], pageParam: number) => pageParam + 1,
      retry: false,
    };
    return { observer: new InfiniteQueryObserver(client, options), options, pages };
  };
  const readers = { a: reader('a'), b: reader('b') };
  const reads = new Map<Key, {
    page: ReturnType<typeof deferredPage>;
    done: Promise<unknown>;
    canConfirm: Set<number>;
  }>();
  const confirmed = new Map<Key, Set<number>>();
  const answers = new Set<Key>();
  let open = true;
  let selected: Key = 'a';
  const display: { draw: 'one' | 'both' | 'none' } = { draw: 'one' };
  let begin: ReturnType<typeof useSaveFrame<number>>['begin'];
  function Consumer({ drawn }: { drawn: Key[] }) {
    const a = useInfiniteQuery(readers.a.options).data;
    const b = useInfiniteQuery(readers.b.options).data;
    const frame = useSaveFrame<number>();
    useLayoutEffect(() => { begin = frame.begin; });
    const answers = drawn.map((id) => ({ queryKey: key(id), data: id === 'a' ? a : b }));
    return <output>{JSON.stringify(frame.on(...answers).map(({ id, target }) => [id, target]))}</output>;
  }
  const drawnKeys = (): Key[] => display.draw === 'both' ? ['a', 'b'] : display.draw === 'one' ? [selected] : [];
  const mount = () => render(<Consumer drawn={drawnKeys()} />, { wrapper });
  let frame = mount();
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
          case 'manual copy': {
            const other = selected === 'a' ? 'b' : 'a';
            const answer = client.getQueryData(key(other));
            if (answer === undefined) break;
            const copied = client.setQueryData(key(selected), answer);
            if (!answers.has(selected)) expect(copied === answer).toBe(true);
            answers.add(selected);
            break;
          }
          case 'save start': {
            if (!open || !currentSession) break;
            const id = ++lastSave;
            saves.set(id, { key: selected, visible: true, answered: false, command: begin(selected, id) });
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
            if (open) frame.rerender(<Consumer drawn={drawnKeys()} />);
            break;
          case 'draw both':
            display.draw = 'both';
            if (open) frame.rerender(<Consumer drawn={drawnKeys()} />);
            break;
          case 'draw neither':
            display.draw = 'none';
            if (open) frame.rerender(<Consumer drawn={drawnKeys()} />);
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
            if (open) frame.rerender(<Consumer drawn={drawnKeys()} />);
            break;
        }
      });
      if (!open) continue;
      const expected = new Map<Key, number>();
      for (const [id, save] of saves) {
        if (save.visible && drawnKeys().some((key) => !confirmed.get(key)?.has(id))) {
          expected.set(save.key, id);
        }
      }
      // TanStack batches observer notifications on a timer. The read itself must update the consumer.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(frame.getByRole('status').textContent).toBe(JSON.stringify(Array.from(expected)));
    }
  } finally {
    if (open) frame.unmount();
    await client.cancelQueries();
    client.clear();
    configureApiClient({ basePath: '' });
  }
}

it('keeps a save protected when the governing read has no answer', () =>
  checkTimeline(['read start', 'save start', 'save answer', 'read success', 'read start', 'read success']));

it('cannot confirm an empty reader by writing another reader’s answer to its cache key', () =>
  checkTimeline(['save start', 'save answer', 'key change', 'read start', 'read success', 'key change',
    'manual copy', 'draw both', 'key change']));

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
