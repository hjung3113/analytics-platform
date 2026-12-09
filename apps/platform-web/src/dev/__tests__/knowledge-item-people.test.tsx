// @vitest-environment jsdom
// 3763i R2-1: on the knowledge Item screen one person reads one label, through the knowledge mock and the one mock people
// list the assembly gives both people ports. The signed-in user's writes and comment carry the session's id; the seeded
// actors are named people.
import { Suspense } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ActionResponse } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { logKnowledgePeople, resetCatalog, resetItems } from '@ap/menu-log-knowledge/mock';
import { DetailPanelSlotProvider } from '@ap/ui';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ACTIONS, MOCK_DIRECTORY, MOCK_ENDPOINTS } from '../mock-assembly';

/** The two fictional people the knowledge seed acts as (`log-knowledge/src/mock/items.ts` ACTORS). */
const SEEDED = ['3c9d41e0-5a7b-4c2e-9b1f-0000000000a1', '8e12f7a4-6d3c-4f0b-8a55-0000000000a2'];
const SEEDED_ITEM = '00000005-0000-4000-8000-000000000001';
const previousRole = getRole();
let restoreGeometry: () => void;
let seq = 0;
const key = () => `3f2b8a40-6c1e-4d5a-9b7e-${(++seq).toString(16).padStart(12, '0')}`;

beforeEach(() => { resetCatalog(); resetItems(); setRole('admin'); restoreGeometry = stubCompactTableGeometry(1200); });
afterEach(() => { cleanup(); restoreGeometry(); setRole(previousRole); window.history.replaceState(null, '', '/'); });

const adapter = () => createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions, people: MOCK_DIRECTORY, latency: 0 });
async function write(a: ReturnType<typeof adapter>, name: string, input: Record<string, unknown>, expectedVersion?: string) {
  const answer = await a.menuAction({ action: `logKnowledge.${name}`, context: {}, input, idempotencyKey: key(), ...(expectedVersion ? { expectedVersion } : {}) }) as ActionResponse<{ id?: string }>;
  expect(answer.outcome).toBe('ok');
  return answer;
}
function mountItem(a: ReturnType<typeof adapter>, itemId: string) {
  const path = `/log/knowledge/items/${itemId}`;
  window.history.replaceState(null, '', `${path}?v=1`);
  const matched = registry.matchRoute(path)!;
  const Screen = matched.menu.component!;
  render(<I18nProvider><PlatformProvider adapter={a} registry={registry} equipmentAxes={EQUIPMENT_AXES}><DetailPanelSlotProvider>
    <Suspense fallback={null}><Screen params={matched.params} /></Suspense>
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
}
/** Names are plain text now (rule 5: no id in a title); a person without a looked-up name would read «사용자 <id 앞 8자>» or the raw id. */
const nameNodes = (name: string) => screen.queryAllByText(name, { exact: true });
const unnamedNodes = (id: string) => [...screen.queryAllByText(/^사용자 /), ...screen.queryAllByText(id, { exact: true })];

it('labels the signed-in user\'s own create, revision, assessment and comment with one name', async () => {
  const a = adapter();
  const listed = await a.menuQuery({ endpoint: 'logKnowledge.models', context: {}, params: { page: 0, pageSize: 1 } });
  const modelId = ((listed.data as { rows: { id: string }[] } | null)?.rows[0])?.id;
  expect(modelId).toBeTruthy();
  const created = await write(a, 'itemCreate', { ownerModelId: modelId, typeCode: 'anomaly', title: '사람 이름 확인', observation: '관찰', expected: null });
  const id = created.data!.id!;
  await write(a, 'itemAssess', { id, dimension: 'verification', newState: 'observed', rationale: '확인' }, '1');
  await write(a, 'itemComment', { id, bodyRichContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '합성 댓글' }] }] } });
  mountItem(a, id);
  // Header creator, revision list, and the activity's revision publish, assessment and comment: one person, one name.
  await waitFor(() => expect(nameNodes('오세진').length).toBeGreaterThanOrEqual(5), { timeout: 10_000 });
  await waitFor(() => expect(unnamedNodes('admin')).toEqual([]));
}, 30_000);

it('names the seeded creator, publishers and assessors from the one list', async () => {
  mountItem(adapter(), SEEDED_ITEM);
  const names = new Map(logKnowledgePeople.map(person => [person.userId as string, person.displayName as string]));
  await waitFor(() => {
    for (const id of SEEDED) expect(nameNodes(names.get(id)!).length).toBeGreaterThan(0);
    for (const id of SEEDED) expect(unnamedNodes(id)).toEqual([]);
  }, { timeout: 10_000 });
}, 30_000);
