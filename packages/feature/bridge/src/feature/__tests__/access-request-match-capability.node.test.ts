// @vitest-environment node
import { expect, it } from 'vitest';
import { isPendingFor } from '../access-request-match';

// #4873: a declared right is also requested per Site; a blocked place always asks for `scope.read`.
it.each([['scope.read', true], ['ext.sample.edit', false]])('a pending %s request answers a blocked Site place: %s', (requested_capability, expected) => {
  const row = { status: 'pending', requested_capability, requested_scope_kind: 'site' as const, requested_scope_site: 'S1', requested_scope_room: null };
  expect(isPendingFor({ kind: 'site', site: 'S1' }, [row])).toBe(expected);
});
