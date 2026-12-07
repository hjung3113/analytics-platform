import { useId, useState } from 'react';
import { useI18n } from '@ap/kernel';
import { Button } from '@ap/ui';
import type { SpecChangeRow } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';
/** The closed v1 change schema uses flat properties; keep unchanged context in the original JSON only. */
export function ChangeComparison({ row }: { row: SpecChangeRow }) {
  const { tx } = useI18n(), id = useId(), [expanded, setExpanded] = useState(false);
  const before = row.change.before ?? {}, after = row.change.after ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  const labels: Record<string, string> = { name: tx(commonMessages.name), parentModule: tx(specMessages.parentModule), triggerRule: tx(specMessages.trigger), detailDocRef: tx(specMessages.documentReference), type: tx(specMessages.type), unit: tx(specMessages.unit), allowedValues: tx(specMessages.allowedValues), description: tx(specMessages.fieldDescription), ruleRef: tx(specMessages.relationReference) };
  const value = (v: unknown): string => v === undefined ? tx(specMessages.absent) : v === null ? tx(specMessages.notSet) : v === '' ? tx(specMessages.emptyValue) : Array.isArray(v) ? (v.length ? v.map(value).join(', ') : tx(specMessages.none)) : typeof v === 'object' ? Object.entries(v).map(([key, item]) => `${labels[key] ?? key}: ${value(item)}`).join(' · ') : String(v);
  return <div className="grid min-w-0 gap-2 text-sm">
    <p><code className="t-mono rounded-sm border border-border-subtle bg-surface-sunken px-1.5 py-0.5 break-all">{row.targetKey}</code></p>
    {keys.length > 0 ? <dl className="grid gap-2">{keys.map(key => <div key={key} className="grid gap-1"><dt className="font-medium">{labels[key] ?? key}</dt><dd className="whitespace-pre-wrap break-words text-text-secondary">{tx(specMessages.before)}: {value(before[key])} → {tx(specMessages.after)}: {value(after[key])}</dd></div>)}</dl> : <p className="text-text-secondary">{row.changeKind === 'behavior' ? tx(specMessages.behaviorNoteExplanation) : tx(specMessages.propertyValuesAreUnchanged)}</p>}
    {row.note && <p className="whitespace-pre-wrap break-words">{row.note}</p>}
    <p className="break-words text-xs text-text-secondary">{tx(specMessages.basis)} r{row.basedOnRevNo}{row.revalidationRevNo ? ` · ${tx(specMessages.revalidationBasis)} r${row.revalidationRevNo}` : ''} · {tx(commonMessages.evidence)}: {row.evidenceRef ?? tx(specMessages.noEvidenceReferenceRecorded)}</p>
    <div><Button size="sm" variant="link" aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={() => setExpanded(!expanded)}>{tx(specMessages.viewOriginalJson)}</Button></div>
    {expanded && <pre id={id} className="max-w-full overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(row.change, null, 2)}</pre>}
  </div>;
}
