/** The E2E legacy projects seed this preference before the assembly starts to exercise the v1 contract. */
export function platformAddressMode(): 'state' | 'v1' {
  try {
    if (localStorage.getItem('platform:test:address-mode') === 'v1') return 'v1';
  } catch {
    // Blocked storage does not disable the server-backed address mode.
  }
  return 'state';
}
