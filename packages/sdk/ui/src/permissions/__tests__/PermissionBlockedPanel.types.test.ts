import { expectTypeOf, it } from 'vitest';
import type { PermissionBlockedPanelProps } from '../../index';

it('preserves permission reads and exposes the optional role requirement', () => {
  const readPermission = (props: PermissionBlockedPanelProps) => props.missing ? props.missing.permission : '';

  expectTypeOf(readPermission).returns.toEqualTypeOf<string>();
  expectTypeOf<PermissionBlockedPanelProps['requiredRole']>().toEqualTypeOf<string | undefined>();
});
