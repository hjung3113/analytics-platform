import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '@ap/ui';
import type { ThemeColorToken } from '@ap/ui/theme';
import type { SharedMeanings } from 'virtual:state-designs';
import { SAMPLE } from '../foundations/tokens';

type StateCardProps = {
  stateId: string;
  label: string;
  expected: string;
  interaction?: string;
  reason?: string;
  tokens: readonly ThemeColorToken[];
  marks?: readonly { name: string; value: number | string | readonly number[] }[];
  sample?: (close: () => void) => ReactNode;
  launchLabel?: string;
};

type Activation = { stateId: string | null; run: number };

const ActiveSample = createContext<{
  active: Activation;
  activate: (stateId: string) => void;
  close: () => void;
} | null>(null);

export function StateCollection({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<Activation>({ stateId: null, run: 0 });
  const activate = (stateId: string) => setActive(previous => ({ stateId, run: previous.run + 1 }));
  const close = () => setActive(previous => ({ ...previous, stateId: null }));
  return <ActiveSample.Provider value={{ active, activate, close }}>{children}</ActiveSample.Provider>;
}

export function useSampleReach<Step>(steps: readonly Step[] | undefined, apply: (step: Step, signal: AbortSignal) => Promise<void>) {
  const [plan] = useState(() => ({ steps: steps ?? [], apply }));
  const [progress, setProgress] = useState<{ index: number } | { error: string }>({ index: 0 });
  useEffect(() => {
    if ('error' in progress || progress.index >= plan.steps.length) return;
    const controller = new AbortController();
    const { index } = progress;
    // Advance by committing the cursor, then leave the passive effect flush before applying the next step.
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      await plan.apply(plan.steps[index]!, controller.signal);
      if (!controller.signal.aborted) setProgress({ index: index + 1 });
    }).catch(cause => {
      if (!controller.signal.aborted) setProgress({ error: String(cause) });
    });
    return () => controller.abort();
  }, [plan, progress]);
  if ('error' in progress) return { status: 'failed', error: progress.error } as const;
  return { status: progress.index === plan.steps.length ? 'ready' : 'running' } as const;
}

export function StateCollectionShell({
  title,
  sourcePath,
  meanings,
  totalCount,
  renderedCount,
  children,
}: {
  title: string;
  sourcePath: string;
  meanings: SharedMeanings;
  totalCount: number;
  renderedCount: number;
  children: ReactNode;
}) {
  const unrenderedCount = totalCount - renderedCount;
  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6 text-text-primary">
      <header className="space-y-3 border-b border-border-subtle pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="t-page-title">{title} 상태 모음</h1>
          <span className="t-mono rounded-md border border-border-subtle bg-surface-sunken px-2 py-0.5 text-xs text-text-secondary">
            {sourcePath} · 총 {totalCount}개 (표현 {renderedCount} · 미표현 {unrenderedCount})
          </span>
        </div>
        <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border-subtle bg-surface-sunken p-3 text-xs md:grid-cols-3">
          <div>
            <dt className="font-semibold text-text-primary">공통 뜻 · 선택 (selection)</dt>
            <dd className="mt-1 break-keep text-text-secondary">{meanings.selection}</dd>
          </div>
          <div>
            <dt className="font-semibold text-text-primary">공통 뜻 · 초점 (focus)</dt>
            <dd className="mt-1 break-keep text-text-secondary">{meanings.focus}</dd>
          </div>
          <div>
            <dt className="font-semibold text-text-primary">공통 뜻 · 값 보존 (value preservation)</dt>
            <dd className="mt-1 break-keep text-text-secondary">{meanings.valuePreservation}</dd>
          </div>
        </dl>
      </header>
      <StateCollection><div className="grid grid-cols-1 gap-4 xl:grid-cols-2">{children}</div></StateCollection>
    </div>
  );
}

export function StateCard({
  stateId,
  label,
  expected,
  interaction,
  reason,
  tokens,
  marks,
  sample,
  launchLabel = '예시 열기',
}: StateCardProps) {
  const collection = useContext(ActiveSample);
  if (!collection) throw new Error('StateCard requires StateCollection');
  const { active, activate, close } = collection;
  return (
    <article
      data-state-card={stateId}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-card bg-surface-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <code className="t-mono rounded bg-surface-sunken px-1.5 py-0.5 text-xs font-medium text-text-primary">
            {stateId}
          </code>
          <h2 className="t-card-title truncate">{label}</h2>
        </div>
        <span className="rounded-full border border-border-subtle bg-surface-sunken px-2 py-0.5 text-tiny text-text-secondary">
          {reason ? '미표현' : '표현'}
        </span>
      </div>

      {reason ? (
        <div className="rounded-md border border-border-subtle bg-surface-sunken p-3 text-xs text-text-secondary">
          <strong className="font-semibold text-text-primary">안 그려지는 사유: </strong>
          <span className="break-keep">{reason}</span>
        </div>
      ) : (
        <div className="space-y-2 rounded-md border border-border-subtle bg-surface-canvas p-3">
          {sample && <Button type="button" size="sm" variant="secondary" onClick={() => activate(stateId)}>{launchLabel}</Button>}
          {sample && active.stateId === stateId && (
            <div key={`${stateId}:${active.run}`} data-state-sample>{sample(close)}</div>
          )}
        </div>
      )}

      <div className="space-y-2 text-xs">
        <p className="break-keep text-text-primary">
          <span className="font-semibold text-text-secondary">기대 결과: </span>
          {expected}
        </p>
        {interaction && (
          <p className="break-keep text-text-secondary">
            <span className="font-semibold text-text-primary">상호작용: </span>
            {interaction}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-tiny font-semibold text-text-secondary">토큰:</span>
          {tokens.length === 0 ? (
            <span className="text-tiny text-text-muted">없음</span>
          ) : (
            tokens.map(name => (
              <span
                key={name}
                className="t-mono inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-sunken px-1.5 py-0.5 text-tiny text-text-primary"
              >
                <span
                  aria-hidden
                  className={`size-2.5 shrink-0 rounded-xs border border-border-subtle ${SAMPLE.color}`}
                  style={{ '--sample': `var(--${name})` } as CSSProperties}
                />
                {name}
              </span>
            ))
          )}
        </div>
        {marks && marks.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-tiny font-semibold text-text-secondary">상수:</span>
            {marks.map(mark => (
              <span
                key={mark.name}
                className="t-mono rounded border border-border-subtle bg-surface-sunken px-1.5 py-0.5 text-tiny text-text-secondary"
              >
                {mark.name}={Array.isArray(mark.value) ? mark.value.join(', ') : String(mark.value)}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
