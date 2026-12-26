import type { UseQueryOptions } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import { withdrawOnRefusal } from '../refused-read';

interface Item { id: string }

// The assertion is the type check: `@ts-expect-error` fails it when the omitted type compiles again.
test('withdrawOnRefusal takes the answer type written out, never inferred', () => {
  const written: Pick<UseQueryOptions<Item>, 'behavior'> = { behavior: withdrawOnRefusal<Item>() };
  // @ts-expect-error the type argument is missing
  const omitted: Pick<UseQueryOptions<Item>, 'behavior'> = { behavior: withdrawOnRefusal() };
  expect([typeof written.behavior?.onFetch, typeof omitted.behavior?.onFetch]).toEqual(['function', 'function']);
});
