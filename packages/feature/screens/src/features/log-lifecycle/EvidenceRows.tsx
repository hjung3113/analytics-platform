import { Button } from '@ap/ui';
import type { EvidenceStateRow, ExcerptState, RoundDetail, RuleResult, ScreenProps, SourceState } from './contracts';
import { evidenceText, sharedText } from './messages';
import { ReadView, Section } from './presentation';
import { useHostIds } from '../../lib/host/host-seam';
import { useHostText, type HostText } from '../../lib/host/host-text';

/** Two independent axes, each with its own wording: «원본 확인됨» and «삭제됨»/«만료» are never claimed (the server cannot know either). */
export const EXCERPT_TEXT: Record<ExcerptState, HostText> = {
  not_submitted: { ko: '발췌 미제출', en: 'Excerpt not submitted' },
  not_loaded: { ko: '발췌 열람 전', en: 'Excerpt not loaded' },
  no_permission: { ko: '발췌 열람 권한 없음', en: 'No permission to view excerpt' },
  unknown: { ko: '발췌 상태 알 수 없음', en: 'Excerpt state unknown' },
};
export const EXCERPT_LABEL: Record<ExcerptState, string> = { not_submitted: EXCERPT_TEXT.not_submitted.ko, not_loaded: EXCERPT_TEXT.not_loaded.ko, no_permission: EXCERPT_TEXT.no_permission.ko, unknown: EXCERPT_TEXT.unknown.ko };
export const SOURCE_TEXT: Record<SourceState, HostText> = {
  no_permission: { ko: '원본 열람 권한 없음', en: 'No permission to view Source' },
  hash_mismatch: { ko: '원본 해시 불일치', en: 'Source hash mismatch' },
  not_checked: { ko: '원본 미확인', en: 'Source not checked' },
};
export const SOURCE_LABEL: Record<SourceState, string> = { no_permission: SOURCE_TEXT.no_permission.ko, hash_mismatch: SOURCE_TEXT.hash_mismatch.ko, not_checked: SOURCE_TEXT.not_checked.ko };

/** Mounted only while the rule drawer shows this rule, so every open re-runs the read; the page hook hides a cached prior result. */
export function RuleEvidence({ api, rule, round, onOpenSource, onExcerpt }: Pick<ScreenProps, 'api'> & { rule: RuleResult; round: RoundDetail; onOpenSource?: ((order: number, line: number) => void) | undefined; onExcerpt(index: number): void }) {
  const { tx } = useHostText();
  const { shortUuidsIn } = useHostIds();
  const query = api.useRead<{ rows: EvidenceStateRow[] }>('evidenceStates', { ruleResultId: rule.id }, rule.evidence.length > 0);
  if (rule.evidence.length === 0) return <Section title={tx(evidenceText.sectionTitle)}><p role="status" className="text-xs text-text-secondary">{tx(evidenceText.empty)}</p></Section>;
  return <Section title={tx(evidenceText.sectionTitle)}><ReadView query={query} empty={tx(evidenceText.readEmpty)}>{data => data.rows.length === 0 ? <p role="status" className="text-xs text-text-secondary">{tx(evidenceText.empty)}</p> : data.rows.map(row => {
    const { fileRef, line } = row.evidenceRef;
    const file = round.sampleSet.files.find(f => f.fileRef === fileRef);
    const sourceOpen = !!onOpenSource && !!file && row.sourceState === 'not_checked' && file.sha256 === row.evidenceRef.fileSha256;
    const reason = evidenceText.sourceReasons[row.sourceState];
    return <div key={row.evidenceIndex} className="grid min-w-0 gap-2 text-xs"><p className="break-all font-mono">{fileRef}:{line}</p>
      <dl className="grid gap-0.5"><dd>{tx(EXCERPT_TEXT[row.excerptState])}</dd><dd className={row.sourceState === 'hash_mismatch' ? 'text-text-warning-label' : undefined}>{tx(SOURCE_TEXT[row.sourceState])}</dd></dl>
      <div className="flex flex-wrap gap-2">{sourceOpen ? <Button variant="link" size="toolbar" title={rule.ruleId} aria-label={`${shortUuidsIn(rule.ruleId)} ${fileRef}:${line} ${tx(sharedText.openSource)}`} onClick={() => onOpenSource(file.order, line)}>{tx(sharedText.openSource)}</Button> : <><span className="text-text-muted">{tx(sharedText.sourceUnavailable)}</span>{reason ? <span className="text-text-muted">{tx(reason)}</span> : null}</>}{row.excerptState === 'not_loaded' ? <Button variant="link" size="toolbar" onClick={() => onExcerpt(row.evidenceIndex)}>{tx(evidenceText.viewExcerpt)}</Button> : null}</div></div>;
  })}</ReadView></Section>;
}
