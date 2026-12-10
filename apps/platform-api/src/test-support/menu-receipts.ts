import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, expect, vi } from 'vitest';

import { receiptOwners } from '../modules/menu-dispatch/__tests__/replay-receipt-paths.js';
import { expectReceiptInventory } from '../modules/menu-dispatch/__tests__/replay-target-samples.js';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const checked = new Set<string>();
const failures = new Set<string>();

// Read the serialized response for every real menu action, including calls that
// bypass a suite's local HTTP helper. Leave the response itself untouched.
vi.mock(import('../server.js'), async (importOriginal) => {
  const original = await importOriginal();
  // Load the dispatcher after the suite has installed its own mocks.
  const { MENU_ACTION_PREFIX } = await import('../modules/menu-dispatch/routes.js');
  return {
    ...original,
    async buildServer(options: Parameters<typeof original.buildServer>[0]) {
      const app = await original.buildServer(options);
      const injectedActions = new Set(options.menuDispatch?.flatMap(contribution =>
        contribution.actions?.map(action => action.spec.id) ?? []));
      app.addHook('onSend', async (request, reply, payload) => {
        if (request.method !== 'POST' || request.routeOptions.url !== MENU_ACTION_PREFIX || reply.statusCode !== 200 || typeof payload !== 'string') return payload;
        const action = (request.body as { action?: unknown } | null)?.action;
        if (typeof action !== 'string' || injectedActions.has(action)) return payload;
        const answer = JSON.parse(payload) as Parameters<typeof expectReceiptInventory>[2];
        if (answer.outcome !== 'ok') return payload;

        const separator = action.indexOf('.');
        try {
          expectReceiptInventory(action.slice(0, separator), action.slice(separator + 1), answer);
          checked.add(action);
        } catch (error) {
          failures.add(error instanceof Error ? error.message : String(error));
        }
        return payload;
      });
      return app;
    },
  };
});

afterAll(() => {
  const { testPath } = expect.getState();
  if (!testPath) throw new Error('Vitest did not report the test file for HTTP receipt coverage.');

  const file = relative(packageRoot, testPath).split(sep).join('/');
  const missing = receiptOwners.filter(([action, owner]) => owner === file && !checked.has(action));
  if (missing.length > 0) {
    failures.add(`Missing successful HTTP receipts for actions owned by ${file}:\n${missing.map(([action]) => action).join('\n')}`);
  }
  if (failures.size > 0) throw new Error([...failures].join('\n'));
});
