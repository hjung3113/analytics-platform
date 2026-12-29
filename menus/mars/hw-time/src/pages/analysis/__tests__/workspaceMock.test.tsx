// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

/**
 * The harness of `test-support` replaces `PanelWorkspace` on `@ap/components`; `shareWorkspaceMock` in `test-setup.ts` brings it to the
 * workspace `DeclaredWorkspace` draws (#4493). If that ever fails, every file with a harness would run on another workspace than it says.
 */
it('the harness stands in for the workspace of the screen', async () => {
  await renderOverview('');
  expect(screen.getAllByTestId('workspace')).toHaveLength(1);
  expect(document.querySelector('[data-workspace-mode]')).toBeNull();
});

it('a test that asks for the real workspace gets it once, without the harness', async () => {
  await renderOverview('', undefined, { realWorkspace: true });
  expect(screen.queryByTestId('workspace')).toBeNull();
  expect(document.querySelectorAll('[data-workspace-mode]')).toHaveLength(1);
});
