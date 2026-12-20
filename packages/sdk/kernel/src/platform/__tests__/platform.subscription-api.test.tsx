import { renderHook } from '@testing-library/react';
import { expect, expectTypeOf, it } from 'vitest';
import { usePlatformOptional } from '../../index';
import * as host from '../../host';

it('keeps the optional whole hooks callable with zero arguments and exposes only a selector for an optional field', () => {
  expectTypeOf<Parameters<typeof usePlatformOptional>>().toEqualTypeOf<[]>();
  expectTypeOf<Parameters<typeof host.useHostPlatformOptional>>().toEqualTypeOf<[]>();
  expect(host).not.toHaveProperty('useHostPlatformFields');
  const reader = renderHook(() => host.useHostPlatformSelectorOptional(platform => platform.session.user.id));
  expect(reader.result.current).toBeNull();
});
