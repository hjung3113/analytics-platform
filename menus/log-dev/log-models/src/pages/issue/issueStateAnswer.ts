import type { StatusChangeResult } from '@ap/components';
import type { Text } from '@ap/contracts';
import type { Action } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { issueText, stateChangeErrorText } from '../../messages';

type WriteResult = Awaited<ReturnType<Action['run']>>;

/** The message of one `[field] code` refusal, or undefined when the screen has none (own keys only: codes are server data). */
export function stateChangeErrorMessage(field: string, code: string): Text | undefined {
  if (!Object.hasOwn(stateChangeErrorText, field)) return undefined;
  const codes: Readonly<Record<string, Text>> = stateChangeErrorText[field as keyof typeof stateChangeErrorText];
  return Object.hasOwn(codes, code) ? codes[code] : undefined;
}

/**
 * The `StatusChangeControl` result of a `validationIssueChangeState` answer. `toState` refusals and a lost right go to the
 * target choice; field refusals to their fields. A refusal the screen cannot name, a missing target, a server error and an
 * unconfirmed send leave nothing mapped, which the control shows as its generic error (the Kernel re-reads the detail
 * after an unconfirmed send, so the current state shows either way).
 */
export function stateChangeAnswer(result: WriteResult, tx: (text: Text) => string): StatusChangeResult {
  switch (result.outcome) {
    case 'ok': return 'ok';
    case 'conflict': return 'conflict';
    case 'forbidden': return { fieldErrors: {}, targetError: tx(issueText.stateChangeDenied) };
    case 'invalid': {
      const fieldErrors: Record<string, string> = {};
      let targetError: string | undefined;
      for (const { path, code } of result.fieldErrors) {
        const [field, ...nested] = path;
        const text = field !== undefined && nested.length === 0 ? stateChangeErrorMessage(field, code) : undefined;
        if (field === undefined || !text) continue;
        if (field === 'toState') targetError ??= tx(text);
        // The first refusal of a field is shown; own keys only, as the field names are server data.
        else if (!Object.hasOwn(fieldErrors, field)) fieldErrors[field] = tx(text);
      }
      return targetError === undefined ? { fieldErrors } : { fieldErrors, targetError };
    }
    default: return { fieldErrors: {} };
  }
}
