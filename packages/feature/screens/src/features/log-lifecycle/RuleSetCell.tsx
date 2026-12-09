import type { ReactNode } from 'react';
import type { Attempt } from './contracts';
import { sharedText } from './messages';
import { useHostIds } from '../../lib/host/host-seam';
import { useHostText, type HostText } from '../../lib/host/host-text';

const RULE_SET_STATE_BI = {
  ambiguous: { ko: '여러 RuleSet에 해당 — 연결하지 않음', en: 'Matches multiple RuleSets — not linked' },
  unknown: { ko: '카탈로그에 없음', en: 'Not in catalog' },
  no_catalog: { ko: '카탈로그 미수신', en: 'Catalog not received' },
  unavailable: { ko: '규칙 세트를 확인하지 못함', en: 'Could not verify RuleSet' },
  none: { ko: '—', en: '—' },
} as const satisfies Record<string, HostText>;
/** Text of an attempt's RuleSet state when it names no single Revision (design log-rules §6.3 «연동 표시»): words, never colour alone. */
export const RULE_SET_STATE_TEXT: Record<keyof typeof RULE_SET_STATE_BI, string> = {
  ambiguous: RULE_SET_STATE_BI.ambiguous.ko,
  unknown: RULE_SET_STATE_BI.unknown.ko,
  no_catalog: RULE_SET_STATE_BI.no_catalog.ko,
  unavailable: RULE_SET_STATE_BI.unavailable.ko,
  none: RULE_SET_STATE_BI.none.ko,
};

/**
 * The RuleSet the attempt's stored revision string names, as the server resolved it against the rule catalog (read-only; results are not
 * re-judged). Only `matched` links, and only to the RuleSet history of the validation rules menu through the host-supplied link component.
 */
export function RuleSetCell({ attempt, RuleSetLink, truncate = false }: { attempt: Pick<Attempt, 'ruleSet'>; RuleSetLink?: ((p: { ruleSetKey: string; children: ReactNode }) => ReactNode) | undefined; truncate?: boolean }) {
  const { tx } = useHostText();
  const { shortUuidsIn } = useHostIds();
  const state = attempt.ruleSet;
  if (!state) return <span>{tx(RULE_SET_STATE_BI.none)}</span>;
  if (state.state !== 'matched') return <span className="text-text-secondary">{tx(RULE_SET_STATE_BI[state.state])}</span>;
  const text = `${state.ruleSetKey} · ${state.revision}`;
  // In a table cell the name truncates (full text in the title) so the column keeps its width; the compact list wraps it.
  const label = <span className={truncate ? "block min-w-0 truncate font-mono text-xs" : "font-mono text-xs break-all"} title={text}>{shortUuidsIn(text)}</span>;
  return <span className={truncate ? 'flex min-w-0 items-center gap-1.5' : 'inline-flex min-w-0 flex-wrap items-center gap-1.5'}>
    {RuleSetLink ? <RuleSetLink ruleSetKey={state.ruleSetKey}>{label}</RuleSetLink> : label}
    {!state.isCurrent && <span className="shrink-0 text-xs text-text-secondary">{tx(sharedText.ruleSetNotCurrent)}</span>}
  </span>;
}
