// 이번 릴리스에 0으로 — v0.62.0. 줄은 고칠 때만 지운다; 새 줄을 더하면 시험이 실패한다.
import type { Outcome } from '@ap/contracts';

export type KnownFailure = readonly [
  screen: string,
  endpoint: string,
  outcome: Extract<Outcome, 'empty' | 'too_large' | 'forbidden'>,
  mode: 'endpoint' | 'menu-forbidden',
  kind: 'unchanged' | 'generic-error' | 'same-notice',
];

export const knownFailures: readonly KnownFailure[] = [
  // log-dev item lane
];
