import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { MOCK_ACTIONS, MOCK_ENDPOINTS } from '../mock-assembly';
import { registry } from '../../menus';

const issue = { namespace: 'logLifecycle', attach: 'validationIssueAttachFiles', remove: 'validationIssueDeleteFile',
  target: { issueId: '14470000-0000-4000-8000-000001808501' } };
const item = { namespace: 'logKnowledge', attach: 'itemAttachFiles', remove: 'itemDeleteFile',
  target: { id: '00000005-0000-4000-8000-000000000001' } };

const previous = getRole();
beforeEach(() => setRole('admin'));
afterEach(() => setRole(previous));

describe('attachment parent claims in the assembled mock', () => {
  it.each([[issue, item], [item, issue]] as const)('keeps the upload with $namespace after linking and archive', async (owner, other) => {
    const adapter = createMockAdapter({ endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, registry, permissions: registry.permissions });
    const upload = async (name: string) => {
      const result = await adapter.uploadFile!({
        file: new Blob(['time,value\na,1\n'], { type: 'text/csv' }), name, profile: 'data-file', idempotencyKey: crypto.randomUUID(),
      });
      expect(result.outcome).toBe('ok');
      return result.data!.id;
    };
    const act = (namespace: string, action: string, input: Record<string, unknown>) =>
      adapter.menuAction({ action: `${namespace}.${action}`, context: {}, input, idempotencyKey: crypto.randomUUID() });
    const attach = (parent: typeof owner, ...attachmentIds: string[]) =>
      act(parent.namespace, parent.attach, { ...parent.target, attachmentIds });

    const claimed = await upload('claimed.csv');
    const fresh = await upload('fresh.csv');
    expect(await attach(owner, claimed)).toMatchObject({ outcome: 'ok' });
    expect(await attach(other, claimed)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '0'], code: 'invalid' }] });
    expect(await attach(other, fresh, claimed)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '1'], code: 'invalid' }] });
    expect(await attach(other, fresh)).toMatchObject({ outcome: 'ok' });
    expect(await act(owner.namespace, owner.remove, { ...owner.target, attachmentId: claimed, reason: 'Wrong record' })).toMatchObject({ outcome: 'ok' });
    expect(await attach(other, claimed)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '0'], code: 'invalid' }] });
  });
});
