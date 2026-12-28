import type { EvidenceHighlightDto } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { EvidenceHighlightsSection } from '../../components/FindingDetail/EvidenceHighlights';

configure({ asyncUtilTimeout: 2000 });

const FINDING_ID = '22222222-2222-4222-8222-222222222222';
const MS_A = '33333333-3333-4333-8333-333333333331';
const MS_B = '33333333-3333-4333-8333-333333333333';

const HIGHLIGHT: EvidenceHighlightDto = {
  id: '11111111-1111-4111-8111-111111111111',
  workspace_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  finding_id: FINDING_ID,
  primary_managed_system_id: MS_B,
  source_type: 'note',
  source_id: null,
  source_title: null,
  source_meta: null,
  quote_or_summary: '근거 원문',
  analytics_area_id: null,
  sentiment: null,
  importance: null,
  created_by: '44444444-4444-4444-8444-444444444444',
  created_at: '2026-01-01T00:00:00.000Z',
};

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => `/findings/${FINDING_ID}`,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('evidence highlights refusal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([403, 404] as const)(
    'removes cached quote on first terminal refusal (%i)',
    async (status) => {
      let scopeKind: 'all' | 'scoped' = 'all';
      let calls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
        if (url.startsWith('/me/permissions/scope')) {
          return scopeKind === 'all'
            ? json({ scope: { kind: 'all' } })
            : json({ scope: { kind: 'scoped', managed_system_ids: [MS_A] } });
        }
        if (url === `/findings/${FINDING_ID}/evidence-highlights`) {
          calls += 1;
          if (calls === 1) return json({ items: [HIGHLIGHT] });
          if (calls === 2) {
            return json(
              { code: status === 403 ? 'permission.denied' : 'not_found.record', message: 'refused' },
              status,
            );
          }
          return new Promise<Response>(() => undefined);
        }
        return json({ items: [] });
      });

      const client = createFeatureQueryClient();
      client.setQueryData(['finding', FINDING_ID], {
        id: FINDING_ID,
        primary_managed_system_id: MS_B,
      });
      const fetchScope = () =>
        client.fetchQuery({
          queryKey: ['permission-scope', 'finding.read'] as const,
          queryFn: async () => {
            const res = await fetch('/api/v1/me/permissions/scope?capability=finding.read');
            return res.json();
          },
          staleTime: 0,
        });

      await fetchScope();

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            <EvidenceHighlightsSection findingId={FINDING_ID} evidenceCount={1} />
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText('근거 원문')).toBeInTheDocument();
      expect(client.getQueryData(['finding', FINDING_ID, 'evidence-highlights'])).toEqual([HIGHLIGHT]);

      scopeKind = 'scoped';
      await act(async () => {
        await fetchScope();
      });

      await waitFor(() => expect(calls).toBe(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByText('근거 원문')).not.toBeInTheDocument();
      expect(client.getQueryData(['finding', FINDING_ID, 'evidence-highlights'])).toBeUndefined();
      expect(calls).toBe(2);
    },
  );
});
