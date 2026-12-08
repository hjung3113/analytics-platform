import { formatFeedTime, useI18n } from '@ap/kernel';
import { Button, StatusBadge } from '@ap/ui';
import { actorLabel, type IssueOccurrence, type Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { ValidationIssueDetail } from '../../endpoints';
import { issueText } from '../../messages';

type Parts = Parameters<NonNullable<Presentation['issueDetail']>>[0];

function EvidenceLocations({ occurrence, source, hostRoundId }: {
  occurrence: IssueOccurrence; source: Parts['source']; hostRoundId: string | undefined;
}) {
  const { tx } = useI18n();
  if (!occurrence.evidence.length) return <p className="t-caption">{tx(issueText.noEvidence)}</p>;
  return <ul className="grid gap-1 text-xs">{occurrence.evidence.map(ref => {
    const host = source?.roundId === occurrence.roundId ? source : undefined;
    const files = host?.files.filter(file => file.fileRef === ref.fileRef) ?? [];
    const file = files.find(file => file.sha256 === ref.fileSha256);
    const unavailable = occurrence.roundId === hostRoundId || hostRoundId === undefined
      ? issueText.sourceUnavailable
      : issueText.otherRoundEvidence;
    return <li key={`${ref.fileRef}:${ref.line}:${ref.fileSha256}`} className="flex flex-wrap items-center gap-2">
      <span className="break-all font-mono">{ref.fileRef}:{ref.line}</span>
      {host && file ? <Button variant="outline" size="sm" onClick={() => host.open(file.order, ref.line)}>{tx(issueText.openSource)}</Button>
        : <span className="t-caption">{tx(files.length ? issueText.hashMismatch : unavailable)}</span>}
    </li>;
  })}</ul>;
}

export function IssueOccurrences({ issue, rows, roundLabels, source, hostRoundId, actorId, names }: {
  issue: ValidationIssueDetail; rows: readonly IssueOccurrence[]; roundLabels: ReadonlyMap<string, string>;
  actorId: string; source: Parts['source']; hostRoundId: string | undefined;
  /** People names of the detail's one lookup (`usePeopleNames` in `IssueDetail`). */
  names: ReadonlyMap<string, string>;
}) {
  const { lang, tx } = useI18n();
  const roundIds = [...new Set([issue.firstRoundId, ...rows.map(row => row.roundId)])];
  const chips = roundIds.flatMap(id => {
    const label = roundLabels.get(id);
    return label ? [<StatusBadge key={id} tone="neutral">{label}{id === issue.firstRoundId ? ` · ${tx(issueText.firstObserved)}` : ''}</StatusBadge>] : [];
  });
  return <section className="grid gap-2">
    <h3 className="t-section-title">{tx(issueText.occurrences)}</h3>
    <p className="t-caption">{tx(issueText.occurrencesDescription)}</p>
    {chips.length ? <div className="flex flex-wrap gap-2">{chips}</div> : null}
    {rows.length ? <ul className="grid gap-2">{rows.map(row => {
      const notation = formatFeedTime(row.createdAt, lang);
      return <li key={row.id} className="grid gap-1">
        <div className="t-caption flex flex-wrap items-center gap-2">
          <span>{roundLabels.get(row.roundId) ?? tx(issueText.roundUnavailable)}</span>
          <span>{tx(row.ruleResultId ? issueText.ruleLinked : issueText.noRule)}</span>
          <span>{actorLabel(row.linkerActorId, actorId, lang, names)}</span>
          {notation.title ? <time dateTime={row.createdAt} title={notation.title}>{notation.text}</time> : null}
        </div>
        <EvidenceLocations occurrence={row} source={source} hostRoundId={hostRoundId ?? source?.roundId} />
      </li>;
    })}</ul> : <p className="t-caption">{tx(issueText.noOccurrences)}</p>}
  </section>;
}
