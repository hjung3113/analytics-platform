// Dependency-free same-origin request classifier shared by the E2E fixture and perf supervisor (#2897, #4443).
// Contains NO Playwright import so the benchmark supervisor stays Playwright-free (design §7, C13).

/** Schemes the browser serves without leaving the page, so they are not requests to another origin. */
const LOCAL_SCHEMES: ReadonlySet<string> = new Set(['data:', 'blob:', 'about:']);

/** Requests whose origin is not `baseURL`'s, in the order made. */
export function foreignRequests(urls: readonly string[], baseURL: string): string[] {
  const origin = new URL(baseURL).origin;
  return urls.filter(raw => {
    const url = new URL(raw);
    return !LOCAL_SCHEMES.has(url.protocol) && url.origin !== origin;
  });
}
