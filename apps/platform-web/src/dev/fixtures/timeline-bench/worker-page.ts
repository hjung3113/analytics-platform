/** Two ways to start a Worker: a built file of the same address, and code in a blob. The caller serves this page under the real CSP. */
const answer = (make: () => Worker) => new Promise<string>(resolve => {
  let worker: Worker;
  try { worker = make(); } catch (error) { resolve(`blocked: ${String(error)}`); return; }
  worker.onmessage = event => { resolve(`ran: ${String(event.data)}`); worker.terminate(); };
  worker.onerror = event => { resolve(`blocked: ${event.message || 'error event'}`); worker.terminate(); };
  worker.postMessage(Int32Array.from([1, 2, 3]));
  setTimeout(() => resolve('no answer in 3 s'), 3000);
});
const violations: string[] = [];
document.addEventListener('securitypolicyviolation', event => violations.push(`${event.effectiveDirective} ${event.blockedURI}`));
Object.assign(window, { workers: async () => ({
  file: await answer(() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })),
  blob: await answer(() => new Worker(URL.createObjectURL(new Blob(['onmessage=()=>postMessage(1)'], { type: 'text/javascript' })))),
  violations,
}) });
