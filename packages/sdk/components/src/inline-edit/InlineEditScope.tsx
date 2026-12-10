import { createContext, useContext, useState, type ReactNode } from 'react';

/** Version tokens are opaque. Follow only predecessors confirmed by this scope's own writes. */
export function createInlineEditWrites() {
  let tail: Promise<void> | undefined;
  let version: string | undefined;
  let confirmation = Symbol();
  const predecessors = new Set<string | undefined>();

  const baseFor = (base: string | undefined) => predecessors.has(base) ? version : base;

  return {
    baseFor,
    get confirmation() { return confirmation; },
    accept(base: string | undefined, next: string | null | undefined) {
      confirmation = Symbol();
      if (next == null) {
        // The write may have advanced the version, but we cannot infer the new token.
        predecessors.clear();
        version = undefined;
        return;
      }
      if (base !== version && !predecessors.has(base)) predecessors.clear();
      predecessors.add(base);
      version = next;
    },
    async run(write: (queued: boolean) => Promise<void>, onWait: () => void) {
      const previous = tail;
      let release!: () => void;
      const turn = new Promise<void>(resolve => { release = resolve; });
      tail = turn;
      try {
        if (previous) {
          onWait();
          await previous;
        }
        await write(previous !== undefined);
      } finally {
        if (tail === turn) tail = undefined;
        release();
      }
    },
  };
}

const InlineEditWritesContext = createContext<ReturnType<typeof createInlineEditWrites> | null>(null);

/** Share one write queue and version chain between the fields of a single record. */
export function InlineEditScope({ children }: { children: ReactNode }) {
  const [writes] = useState(createInlineEditWrites);
  return <InlineEditWritesContext.Provider value={writes}>{children}</InlineEditWritesContext.Provider>;
}

export function useInlineEditWrites() {
  const shared = useContext(InlineEditWritesContext);
  const [local] = useState(createInlineEditWrites);
  return shared ?? local;
}
