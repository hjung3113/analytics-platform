import { SkeletonRows } from '@ap/ui';
import type * as React from 'react';

// Shared by the bridge Suspense fallback and `HomeTodoPanel` while reads are pending, so the loading card
// stays one component in the same language as the Korean panel that follows (#4694 C5).
export function HomeTodoLoadingCard(): React.ReactElement {
  return (
    <section
      aria-label="내 할 일 불러오는 중"
      aria-busy="true"
      className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4"
      data-testid="home-todo"
    >
      <h2 className="mb-3 text-base font-semibold text-text-primary">내 할 일</h2>
      <div className="space-y-2" data-testid="home-todo-loading">
        <SkeletonRows count={2} size="compact" />
      </div>
    </section>
  );
}
