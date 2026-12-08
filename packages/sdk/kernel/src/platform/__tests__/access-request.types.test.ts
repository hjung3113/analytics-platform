import { expectTypeOf, it } from 'vitest';
import type { AccessRequestState } from '../../index';

it('preserves permission reads and exposes the optional role requirement', () => {
  const readPermission = (state: AccessRequestState) => state.missing ? state.missing.permission : '';

  expectTypeOf(readPermission).returns.toEqualTypeOf<string>();
  expectTypeOf<AccessRequestState['requiredRole']>().toEqualTypeOf<string | undefined>();
});
