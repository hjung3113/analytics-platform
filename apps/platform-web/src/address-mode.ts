import type { AddressMode } from '@ap/contracts';

declare const __AP_E2E_LEGACY_ADDRESS__: boolean;

/** Vite enables v1 only for the legacy Playwright dev servers and mock preview build. */
export function platformAddressMode(): AddressMode {
  return __AP_E2E_LEGACY_ADDRESS__ ? 'v1' : 'state';
}
