import { Ban, Clock, Inbox, Maximize2, ServerCrash, SlidersHorizontal } from 'lucide-react';
import { isRecord, type ApiResponse, type Outcome } from '@ap/contracts';
import { errorGuidance, formatText, parseFixedEquipmentLimit, type useI18n } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { emptyCauses, emptyOutcomeText } from './emptyCause';

type OutcomeToneInput = Pick<ApiResponse<unknown>, 'outcome' | 'message'>;

export function outcomeIsBlocked(response: OutcomeToneInput) {
  return response.outcome === 'error' && errorGuidance(response.message).blocked;
}

export function classifyOutcome(outcome: Outcome) {
  switch (outcome) {
    case 'forbidden':
    case 'too_large': return 'refusal';
    case 'error':
    case 'timeout': return 'failure';
    case 'ok':
    case 'empty': return outcome;
  }
}

/** Equipment evidence has its own grant check. Technical detail can retain only its known reason. */
export function outcomeDiagnostic({ recovery, message }: ApiResponse<unknown>): string | undefined {
  const guide = errorGuidance(message);
  if (guide.label === 'sharedOutcomeCannotAggregate') return guide.code ?? undefined;
  if (isRecord(recovery) && (Object.hasOwn(recovery, 'affectedEquipmentIds') || Object.hasOwn(recovery, 'authorizedEquipmentIds'))) {
    return undefined;
  }
  return message || undefined;
}

export function outcomeTone(response: OutcomeToneInput): 'neutral' | 'danger' | 'warning' {
  const kind = classifyOutcome(response.outcome);
  if (kind === 'failure' && !outcomeIsBlocked(response)) return 'danger';
  if (kind === 'refusal') return 'warning';
  return 'neutral';
}

function fixedEquipmentGuidance({ outcome, message }: ApiResponse<unknown>, lang: ReturnType<typeof useI18n>['lang'], inert = false) {
  const overage = parseFixedEquipmentLimit(message);
  if (!overage || overage.kind !== (outcome === 'too_large' ? 'selected' : 'remaining')) return undefined;
  const { kind, count, limit } = overage;
  if (kind === 'selected') return formatText(COMPONENTS_MESSAGES.outcomeFixedEquipmentLimit, lang, { count, limit });
  const cause = formatText(COMPONENTS_MESSAGES.outcomeExcludeFixedEquipmentLimit, lang, { count, limit });
  return inert ? cause : `${cause} ${COMPONENTS_MESSAGES.outcomeExcludeFixedEquipmentAction[lang]}`;
}

/** The general sentences that ask for the trace number, so they need a number the place shows. */
const ASKS_FOR_TRACE = new Set<string>(['stateErrorAction', 'stateErrorReportAction', 'stateErrorFinalAction']);

/** `inert`: the place offers no action and shows no number, so a failure gives its cause only. */
export function outcomePresentation(response: ApiResponse<unknown>, { t, lang }: ReturnType<typeof useI18n>, inert = false) {
  switch (response.outcome) {
    case 'empty': return { ...emptyOutcomeText(emptyCauses(response), t), label: t('sharedOutcomeEmpty'), Icon: Inbox };
    case 'forbidden': return { title: t('stateForbidden'), body: t('stateForbiddenBody'), label: t('sharedOutcomeForbidden'), Icon: Ban };
    case 'too_large': {
      const fixedEquipmentReason = fixedEquipmentGuidance(response, lang);
      return { title: t('stateTooLarge'), body: fixedEquipmentReason ?? t('stateTooLargeBody'), fixedEquipmentReason, label: t('sharedOutcomeTooLarge'), Icon: Maximize2 };
    }
    case 'timeout': return { title: t('stateTimeout'), body: inert ? undefined : t('stateTimeoutBody'), label: t('sharedOutcomeTimeout'), Icon: Clock };
    case 'error': {
      const guide = errorGuidance(response.message, response.recovery);
      const fixedEquipmentReason = fixedEquipmentGuidance(response, lang, inert);
      return {
        title: t(guide.blocked ? 'stateQueryBlocked' : 'stateError'),
        body: fixedEquipmentReason ?? (inert || (!response.correlationId && ASKS_FOR_TRACE.has(guide.action)) ? t(guide.cause) : `${t(guide.cause)} ${t(guide.action)}`),
        fixedEquipmentReason,
        label: t(guide.label),
        Icon: guide.blocked ? SlidersHorizontal : ServerCrash,
      };
    }
    case 'ok':
    default: return null;
  }
}
