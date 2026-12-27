const violations: { directive: string; uri: string }[] = [];
document.addEventListener('securitypolicyviolation', event => violations.push({ directive: event.effectiveDirective, uri: event.blockedURI }));
/** Two ways to start a Worker: a built file of the same address, and code in a blob. The caller serves this page under the real CSP. */
async function answer(make: () => Worker) {
  const before = violations.length; let worker: Worker | undefined, timer = 0;
  const said = await new Promise<string>(resolve => {
    try { worker = make(); } catch (error) { resolve(`error: ${String(error)}`); return; }
    worker.onmessage = event => resolve(`ran: ${String(event.data)}`);
    worker.onerror = event => resolve(`error: ${event.message || 'did not load'}`);
    worker.postMessage(Int32Array.from([1, 2, 3]));
    timer = window.setTimeout(() => resolve('no answer in 3 s'), 3000);
  });
  clearTimeout(timer); worker?.terminate();
  // The policy's own event can come after the Worker's. Only it says that the CSP was the reason.
  await new Promise(resolve => setTimeout(resolve, 100));
  const refused = violations.slice(before).map(v => `${v.directive} ${v.uri}`);
  return refused.length && !said.startsWith('ran') ? `blocked by the CSP: ${refused.join(', ')}` : said;
}
Object.assign(window, { workers: async () => ({
  file: await answer(() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })),
  blob: await answer(() => new Worker(URL.createObjectURL(new Blob(['onmessage=()=>postMessage(1)'], { type: 'text/javascript' })))),
}) });
