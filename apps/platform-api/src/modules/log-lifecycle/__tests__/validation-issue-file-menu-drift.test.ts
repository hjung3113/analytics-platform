import { describe, expect, it } from 'vitest';

import type { ActionSpec, EndpointSpec } from '@ap/contracts';
import { fileURLToPath } from 'node:url';
import { validationIssueActions } from '../validation-issue-actions.js';
import { issueAttachmentPreviewEndpoint } from '../validation-issue-preview.js';

// Load the actual consumer declarations through Vitest without pulling the UI dependency graph into the server's typecheck.
const declarationsPath = fileURLToPath(new URL('../../../../../../menus/log-dev/log-models/src/endpoints.ts', import.meta.url));
const { actions, issueAttachmentPreviewEndpoint: menuPreview } = await import(declarationsPath) as {
  actions: Record<string, ActionSpec<Record<string, unknown>, unknown>>;
  issueAttachmentPreviewEndpoint: EndpointSpec<Record<string, unknown>, unknown>;
};

describe('validation issue file declarations vs the server', () => {
  it.each(['validationIssueAttachFiles', 'validationIssueDeleteFile'])('mirrors %s', name => {
    const server = validationIssueActions({} as never).find(entry => entry.spec.id === `logLifecycle.${name}`)?.spec;
    const menu = actions[name];
    expect(menu).toMatchObject({ id: server?.id, menuId: server?.menuId, permission: server?.permission,
      requiresScope: server?.requiresScope, concurrency: server?.concurrency });
    expect(Object.keys(menu?.inputKeys ?? {}).sort()).toEqual([...(server?.inputKeys ?? [])].sort());
    expect(menu?.invalidates.map(entry => entry.id)).toEqual(server?.invalidates);
  });

  it('mirrors the preview read including the resume key', () => {
    const server = issueAttachmentPreviewEndpoint({} as never).spec;
    const menu = menuPreview;
    expect(menu).toMatchObject({ id: server.id, menuId: server.menuId, permission: server.permission,
      requiresScope: server.requiresScope, context: server.context, mergeTimeDomain: server.mergeTimeDomain });
    expect(Object.keys(menu?.paramKeys ?? {}).sort()).toEqual([...server.paramKeys].sort());
  });
});
