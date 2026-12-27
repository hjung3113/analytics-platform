/** Sums the bars of an interval, to prove that a same-address Worker file runs. */
self.onmessage = (event: MessageEvent<Int32Array>) => { let sum = 0; for (const v of event.data) sum += v; self.postMessage(sum); };
