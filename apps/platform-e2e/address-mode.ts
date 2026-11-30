/** Origin-scoped storage for projects whose existing assertions cover the v1 browser address. */
export const legacyAddressOrigin = (origin: string) => ({
  origin,
  localStorage: [{ name: 'platform:test:address-mode', value: 'v1' }],
});
