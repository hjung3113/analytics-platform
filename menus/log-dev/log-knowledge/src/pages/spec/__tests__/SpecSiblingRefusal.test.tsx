// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction } from '@ap/contracts';
import type { ModelSpecData, SoftwareRow } from '../../../endpoints';
import { specMessages } from '../../../messages';
import { ChangeDrawer } from '../ChangeDrawer';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008';
const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:spec-publish', 'knowledge:item-publish'], {
  description: { ko: '로그', en: 'Log' },
  homeMenuId: 'log-knowledge-models',
});
const spec: ModelSpecData = {
  revision: { id: 'r', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: null, publishedAt: null, publishedBy: null },
  modules: [{ id: 'm', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e', moduleId: 'm', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: '이동 요청 시', detailDocRef: null }],
  relations: [],
};
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;

let nextAction: ((req: MenuAction) => ActionResponse<never> | undefined) | null = null;
let restore: () => void;

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  nextAction = null;
  restore = stubCompactTableGeometry();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  restore();
  vi.restoreAllMocks();
});

function mount(search = '&tab=spec&event=ROBOT%2FMOVE', child?: React.ReactNode) {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM${search}`);
  const session = testSession(['platform:view', 'knowledge:spec-publish', 'knowledge:item-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async req => {
      if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
      return ok({ rows: [], total: 0 });
    },
    menuAction: async req => {
      const custom = nextAction?.(req);
      if (custom) return custom;
      return { outcome: 'ok', data: {}, version: '2', fieldErrors: [] } as unknown as ActionResponse<never>;
    },
  });
  return mountWith({ registry, adapter, ui: child ?? <SpecScreen params={{ modelId }} />, slot: true });
}

describe('spec sibling not_found handling (#4191)', () => {
  it('handles sibling not_found in EventConceptProposer without falling back to retry', async () => {
    mount('&tab=spec&event=ROBOT%2FMOVE');
    const drawer = await screen.findByRole('complementary', {}, slow);
    fireEvent.click(within(drawer).getByRole('button', { name: '개념 제안' }));
    fireEvent.change(within(drawer).getByLabelText(/새 개념 이름/), { target: { value: '새 개념' } });
    nextAction = () => ({ outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(within(drawer).getByRole('button', { name: '제안 추가' }));

    expect(await within(drawer).findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(within(drawer).queryByText(specMessages.proposalWriteFailed.ko)).toBeNull();
  });

  it('handles sibling not_found in ChangeDrawer without falling back to unknown', async () => {
    const sw: SoftwareRow = { id: '00000004-0000-4000-8000-000000000001', modelId, code: '1.0', versionLabel: '1.0', name: 'v1', active: true, releaseOrder: 1, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', version: '1' };
    mount('', <ChangeDrawer modelId={modelId} software={[sw]} mode="add" selectedSoftware={null} onClose={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(/대상 \(JSON\)/), { target: { value: '{"module":"ROBOT","event":"MOVE"}' } });
    fireEvent.change(screen.getByLabelText(/메모/), { target: { value: '메모' } });
    nextAction = () => ({ outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(screen.getByRole('button', { name: '추가' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.conceptResultUnknown.ko)).toBeNull();
  });
});
