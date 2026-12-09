import type { RowReference as ContractRowReference, RowReferenceRead as ContractRowReferenceRead } from '@ap/contracts';
import { expectTypeOf, it } from 'vitest';

import type { RowReference, RowReferenceRead } from '../row-reference.js';

// The feature boundary permits the SDK import in tests. Typecheck pins the production copy.
it('matches the SDK write and read citation types', () => {
  expectTypeOf<RowReference>().toEqualTypeOf<ContractRowReference>();
  expectTypeOf<RowReferenceRead>().toEqualTypeOf<ContractRowReferenceRead>();
});
