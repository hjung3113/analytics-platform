import { shortUuidsIn, type Text } from '@ap/contracts';
import { AlertTriangle, Check, HelpCircle, Inbox, Minus } from 'lucide-react';
import { StateMessage } from '@ap/components';
import { StatusBadge, type Tone } from '@ap/ui';
import { useI18n, type Lang } from '@ap/kernel';
import { rulesMessages } from '../messages';
import type { CoverageReason, CoverageState, Scope, Support } from '../endpoints';

const SUPPORT_TONE: Record<Support, Tone> = { supported: 'success', partial: 'warning', unsupported: 'danger', unknown: 'neutral' };
export function SupportBadge({ value }: { value: Support }) { return <BadgeText tone={SUPPORT_TONE[value]} text={rulesMessages.support[value]} />; }
export function CoverageBadge({ value }: { value: CoverageState }) {
  const Icon = value === 'covered' ? Check : value === 'partial' ? Minus : value === 'unknown' ? HelpCircle : AlertTriangle;
  return <BadgeText tone={value === 'covered' ? 'success' : value === 'unsupported' ? 'danger' : value === 'unknown' ? 'neutral' : 'warning'} icon={<Icon className="size-3" aria-hidden />} text={rulesMessages.coverage[value]} />;
}
function BadgeText({ tone, icon, text }: { tone: Tone; icon?: React.ReactNode; text: Text }) {
  const { tx } = useI18n();
  return <StatusBadge tone={tone}>{icon}{tx(text)}</StatusBadge>;
}
export function EmptyNote({ title, body }: { title: string; body?: string }) {
  return <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={title} body={body} />;
}
export function ReasonState({ reason }: { reason: CoverageReason }) {
  const { tx } = useI18n();
  return <EmptyNote title={tx(rulesMessages.notComputable)} body={tx(rulesMessages.reason[reason])} />;
}
/**
 * `lang` defaults to Korean for callers outside a render (tests); every screen passes the language it reads from `useI18n()`.
 * A missing or empty scope is prose, so the two helpers share the one "nothing declared" text.
 */
const scopeParts = (scope: Scope | null): string[] | null => {
  if (!scope || Object.keys(scope).length === 0) return null;
  return Object.entries(scope).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : value}`);
};
export function fullScope(scope: Scope | null, lang: Lang = 'ko'): string {
  return scopeParts(scope)?.join(' · ') || (scope ? rulesMessages.noScope[lang] : rulesMessages.scopeNotReported[lang]);
}
/** The list compares scope size and short values; exact declarations stay in the drawer. */
export function scopeSummary(scope: Scope | null, lang: Lang = 'ko'): string {
  if (!scope || Object.keys(scope).length === 0) return fullScope(scope, lang);
  const m = rulesMessages;
  return [scope.modelIds?.length ? m.modelCount(scope.modelIds.length)[lang] : null,
    scope.softwareRange ? `SW ${scope.softwareRange}` : null,
    scope.inputFormats?.join(', '), scope.logTypes?.length ? m.logTypeCount(scope.logTypes.length)[lang] : null,
    scope.processes?.length ? m.processCount(scope.processes.length)[lang] : null].filter(Boolean).join(' · ') || m.noScope[lang];
}
export function ScopeText({ scope, summary = false, lang = 'ko' }: { scope: Scope | null; summary?: boolean; lang?: Lang }) {
  const text = summary ? scopeSummary(scope, lang) : fullScope(scope, lang);
  return scopeParts(scope) === null || text === rulesMessages.noScope[lang]
    ? <span className={summary ? 'block truncate break-keep text-text-muted' : 'break-keep text-text-muted'}>{text}</span>
    : summary ? <span className="t-mono block truncate">{text}</span> : <Original>{text}</Original>;
}
/** Code-like originals must wrap even without whitespace; prose keeps Korean word boundaries on the enclosing screen. */
export function IdLabel({ value }: { value: string }) { return <Original title={value}>{shortUuidsIn(value)}</Original>; }
export function Original({ children, title }: { children: React.ReactNode; title?: string | undefined }) { return <span title={title} className="t-mono block min-w-0 max-w-full whitespace-normal break-words">{children}</span>; }
export function Section({ title, children }: { title: React.ReactNode; children: React.ReactNode }) { return <section className="grid min-w-0 gap-2"><h3 className="text-xs font-semibold text-text-secondary">{title}</h3>{children}</section>; }
