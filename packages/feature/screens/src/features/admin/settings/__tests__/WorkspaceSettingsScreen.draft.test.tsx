import { resolveCoverageThresholds } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { WorkspaceSettingsScreen } from '../WorkspaceSettingsScreen';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WorkspaceSettingsScreen draft preservation', () => {
  it.each(['same', 'other field changed'])(
    'keeps an edited field over a successful re-read (%s)',
    async (kind) => {
      let settings = {
        coverage_thresholds: resolveCoverageThresholds(),
        voc_cluster_suggestions_enabled: false,
        permission_self_approval: 'allowed',
        survey_anonymity_threshold: 5,
      };
      let reads = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const u = String(input);
          if (u.includes('/workspace/settings')) {
            reads += 1;
            return json(settings);
          }
          if (u.includes('/me')) return json({ actor: null });
          return json({ items: [] });
        }),
      );

      const client = createFeatureQueryClient();
      const point = ['permission-check', 'unrelated', 'x'];
      client.setQueryData(point, { state: 'approved', decision: { allow: true } });

      render(
        <QueryClientProvider client={client}>
          <WorkspaceSettingsScreen />
        </QueryClientProvider>,
      );

      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(0),
      );
      fireEvent.click(screen.getAllByRole('button', { name: '편집' })[0] as HTMLElement);
      fireEvent.click(screen.getByRole('combobox', { name: '직접 승인' }));
      fireEvent.click(await screen.findByRole('option', { name: '금지' }));
      expect(screen.getByRole('combobox', { name: '직접 승인' })).toHaveTextContent('금지');

      if (kind !== 'same') {
        settings = { ...settings, survey_anonymity_threshold: 7 };
      }
      act(() => {
        client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
      });

      await waitFor(() => expect(reads).toBe(2));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(screen.getByRole('combobox', { name: '직접 승인' })).toHaveTextContent('금지');
    },
  );
});
