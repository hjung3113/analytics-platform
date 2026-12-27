// @vitest-environment jsdom
// The name copied out of a picker answer goes when a later read is lost, and stays when the read may still pass (#4702).
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { vendorsEndpoint } from '../../endpoints';
import { knowledgeRegistry } from '../test-support';
import { useOptionPicker, usePickerMemory } from '../useCatalogOptions';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const session = testSession(['platform:view', 'knowledge:catalog-manage']);
const reply = (patch: Partial<ApiResponse<unknown>>) => ({ outcome: 'ok', data: null, assessments: [], trust: null, correlationId: 'test', ...patch }) as ApiResponse<never>;
afterEach(cleanup);

/** Reads one vendor, keeps its name, then searches and gets `answer`. */
async function nameAfter(answer: Partial<ApiResponse<unknown>>) {
  const adapter = testAdapter({ session: () => session, menuQuery: async req => (req.params as { q: string | null }).q
    ? reply(answer) : reply({ data: { rows: [{ id: 'v1', name: 'Alpha', code: 'ALPHA', active: true }], total: 1 } }) });
  const { result } = renderHook(() => {
    const picker = useOptionPicker(vendorsEndpoint);
    return { picker, memory: usePickerMemory(picker.labelGeneration, '') };
  }, { wrapper: ({ children }) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider> });
  await waitFor(() => expect(result.current.picker.options).toHaveLength(1));
  act(() => result.current.memory.remember('Alpha'));
  act(() => result.current.picker.setSearch('beta'));
  await waitFor(() => expect(result.current.picker.answer?.outcome).toBe(answer.outcome));
  expect(result.current.picker.options).toEqual([]);
  return result.current.memory.remembered;
}

it.each(['error', 'timeout'] as const)('drops the kept name on %s with retryable false', async outcome => {
  expect(await nameAfter({ outcome, recovery: { retryable: false } })).toBe('');
});

it.each([
  ['error', { retryable: true }], ['error', undefined], ['timeout', { retryable: true }], ['timeout', undefined],
] as const)('keeps the name on %s that may pass (%o)', async (outcome, recovery) => {
  expect(await nameAfter({ outcome, ...(recovery ? { recovery } : {}) })).toBe('Alpha');
});
