import { VF_DECISION_CONFLICT_CODES } from '@ap/feature-screens/operator-screens/log-lifecycle/decision-codes';
import { expect, it } from 'vitest';
import { actions } from '../endpoints';

it('declares stale-read refusals for item decisions and leaves follow-up actions on the defaults', () => {
  expect(actions.itemDecide?.invalidatesOnRefusal).toEqual({
    outcomes: ['forbidden', 'not_found'],
    codes: [...VF_DECISION_CONFLICT_CODES, 'round_closed'],
  });
  expect(actions.vfFollowupCreate?.invalidatesOnRefusal).toBeUndefined();
  expect(actions.vfFollowupCancel?.invalidatesOnRefusal).toBeUndefined();
});
