import type { VocDetailEnvelope } from '@ap/feature-shared';
import { expectTypeOf, it } from 'vitest';

import type { VocFollowUp } from '../../entity-links/ports.js';

// The VOC detail returns the Entity Links answer as it is, so an assignable but different shape would put a field on the
// wire that the schema does not promise, or lose one it does. The typecheck judges this; the run cannot fail.
it('the VOC follow-up of Entity Links is exactly `linked_execution` of the VOC detail', () => {
  expectTypeOf<VocFollowUp>().toEqualTypeOf<VocDetailEnvelope['linked_execution']>();
});
