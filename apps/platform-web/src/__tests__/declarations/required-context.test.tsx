import { act, render, screen, waitFor } from '@testing-library/react';
import { buildQuery, CONTEXT_FIELDS, emptyGlobal, missingRequiredContext, type AnyEndpointSpec, type GlobalContext, type Pair } from '@ap/contracts';
import { I18nProvider, pathFor, PlatformProvider, useMenuQuery } from '@ap/kernel';
import { QueryView } from '@ap/components';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { GlobalContextBar, RouteOutlet } from '@ap/shell';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { MOCK_ENDPOINTS } from '../../dev/mock-assembly';
import { ENDPOINT_PARAMS, sampleContext, SAMPLE_CONTEXT } from './endpoint-samples';
import { registry } from '../../menus';

type Sample = { spec: AnyEndpointSpec; params: Record<string, unknown>; context?: Partial<GlobalContext> };
const TIMEOUT_MS = 12_000;
const READY_TIMEOUT_MS = 2_000;

// For 17 endpoints the ready request is witnessed through the hook only. The ready-screen
// gestures or successful prerequisite requests for those endpoints are not exercised here.
function EndpointProbe({ spec, params }: Sample) {
  const query = useMenuQuery(spec, params);
  return <section aria-label={spec.id}><QueryView query={query}>{() => null}</QueryView></section>;
}

function describeRequiredContext(samples: readonly Sample[], applied: Partial<GlobalContext>) {
  const required = samples.filter(({ spec }) => spec.requiredContext?.length || spec.requiredAnyContext?.length);
  describe('required Context on registered menus', () => {
    beforeEach(() => vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }));
    afterEach(() => vi.unstubAllGlobals());
    it('covers every mock endpoint that declares required Context', () => {
      expect(required.length).toBeGreaterThan(0);
      expect(required.every(({ spec }) => registry.has(spec.menuId))).toBe(true);
      console.info(`Required Context: ${registry.menus.length} menus scanned, ${new Set(required.map(({ spec }) => spec.menuId)).size} with ${required.length} required endpoints`);
    });

    it.each(required)('$spec.menuId / $spec.id waits before sending a request', async ({ spec, params, context }) => {
      const menu = registry.menuById(spec.menuId);
      const full = { ...emptyGlobal, ...applied, roomNames: ['PHOTO'], ...context };
      const all = spec.requiredContext ?? [];
      const any = spec.requiredAnyContext ?? [];
      expect(missingRequiredContext(all, full)).toEqual([]);
      if (any.length) expect(missingRequiredContext(any, full).length).toBeLessThan(any.length);
      const missingGroups = [...all.map(key => [key]), ...(any.length ? [any] : [])];
      const incomplete = missingGroups.map(group => {
        const fields = group.flatMap(key => CONTEXT_FIELDS[key]);
        return { ...full, ...Object.fromEntries(fields.map(field => [field, emptyGlobal[field]])) };
      });
      const drill = (menu.drill?.levels ?? []).map(({ key }) => key);
      const firstMissingStep = drill.findIndex(key => typeof params[key] !== 'string' || params[key] === '');
      const unreachable = firstMissingStep < 0 ? [] : drill.slice(firstMissingStep);
      const page: Pair[] = menu.pageKeys.flatMap(key =>
        typeof params[key] === 'string' && !unreachable.includes(key) ? [[key, params[key]]] : []);
      const path = pathFor(menu, {});
      if (!full.scopeId) throw new Error('Missing conformance Scope');
      const session = testSession(registry.permissions, {
        scopes: [{ id: full.scopeId, label: full.scopeId, grantedRooms: 1, totalRooms: 1 }],
      });
      const menuQuery = vi.fn(testAdapter().menuQuery);
      const adapter = testAdapter({ session: () => session, menuQuery, defaultRangeTo: () => null,
        validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }),
      });
      const previous = window.location.pathname + window.location.search;
      const calls = () => menuQuery.mock.calls.filter(([request]) => request.endpoint === spec.id);
      const renderAt = (global: GlobalContext, content: React.ReactNode) => {
        window.history.replaceState(null, '', path + buildQuery(global, page));
        return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES}
          slots={{ contextBar: <GlobalContextBar /> }}>{content}</PlatformProvider></I18nProvider>);
      };
      const inspect = async (global: GlobalContext, content: React.ReactNode, check: () => void | Promise<void>) => {
        menuQuery.mockClear();
        const mounted = renderAt(global, content);
        try {
          await act(async () => { await vi.dynamicImportSettled(); });
          await check();
        } finally {
          mounted.unmount();
          window.history.replaceState(null, '', previous);
        }
      };

      for (const missing of incomplete) {
        await inspect(missing, <RouteOutlet />, () => {
          expect.soft(calls(), 'screen sent a request while required Context was missing').toHaveLength(0);
          const idle = screen.queryAllByText('아직 조회하지 않았습니다');
          const disabledApply = screen.queryAllByRole('button', { name: '적용' })
            .filter(button => button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true');
          expect.soft([...idle, ...disabledApply].length, 'screen waiting message or disabled Apply').toBeGreaterThan(0);
        });
        // Mounting the menu does not open every panel or perform every gesture (such as export).
        // Exercise the real query hook on this menu address too, once per declared endpoint.
        await inspect(missing, <EndpointProbe spec={spec} params={params} />, () => {
          expect.soft(calls(), 'query hook sent a request while required Context was missing').toHaveLength(0);
          expect.soft(screen.getByText('아직 조회하지 않았습니다')).toBeVisible();
        });
      }
      await inspect(full, <RouteOutlet />, () => {
        if (!calls().length) console.info(`${spec.id}: uses hook probe for positive request evidence`);
      });
      await inspect(full, <EndpointProbe spec={spec} params={params} />, () =>
        waitFor(() => expect(calls(), 'adapter requests with required Context').not.toHaveLength(0),
          { timeout: READY_TIMEOUT_MS, onTimeout: error => error }));
    }, TIMEOUT_MS);
  });
}

describeRequiredContext(MOCK_ENDPOINTS.map(({ spec }) => ({
  spec, params: ENDPOINT_PARAMS[spec.id] ?? {}, context: sampleContext(spec.id),
})), SAMPLE_CONTEXT);
