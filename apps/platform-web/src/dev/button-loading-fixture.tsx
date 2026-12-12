import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '@ap/ui';

function ButtonLoadingFixture() {
  const [loading, setLoading] = useState(false);
  return (
    <div className="flex max-w-md flex-col gap-6">
      <button type="button" data-testid="toggle-loading" onClick={() => setLoading(v => !v)}>
        Toggle
      </button>
      {/* 1. Right-aligned row with text button + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="label-neighbour">취소</Button>
        <Button type="button" loading={loading} data-testid="label-button">직접 부여</Button>
      </div>
      {/* 2. Right-aligned row with icon-size button + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="icon-neighbour">취소</Button>
        <Button type="button" size="icon-sm" loading={loading} aria-label="새로고침" data-testid="icon-button">
          <span data-testid="icon-glyph" className="inline-block h-4 w-4">↻</span>
        </Button>
      </div>
      {/* 3. Multi-child button (icon + text with justify-between) + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="multi-neighbour">취소</Button>
        <Button type="button" loading={loading} className="w-48 justify-between" data-testid="multi-button">
          <span data-testid="multi-child-left">★</span>
          <span data-testid="multi-child-right">승인 처리</span>
        </Button>
      </div>
    </div>
  );
}

/** Dev/E2E-only fixture mounted by contract-button-loading.spec.ts. */
export function mountButtonLoadingFixture() {
  const host = document.createElement('div');
  host.id = 'button-loading-fixture';
  host.style.position = 'fixed';
  host.style.inset = '0';
  host.style.zIndex = '9999';
  host.style.background = 'var(--surface-canvas, #ffffff)';
  host.style.padding = '32px';
  document.body.appendChild(host);
  createRoot(host).render(<ButtonLoadingFixture />);
}
