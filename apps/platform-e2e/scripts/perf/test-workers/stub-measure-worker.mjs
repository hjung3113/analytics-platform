// Real stub worker for supervisor/lifecycle tests (#4443, design §7).
// Uses the real `serve` and real `createHandlers` with real `Site`/`recordAction`
// and a fake browser + detached stand-in child process mimicking Chromium.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandlers } from '../measure.worker.mjs';
import { Site, recordAction } from '../record.mjs';
import { serve } from '../worker-host.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const STANDIN_PATH = join(here, 'standin-browser.mjs');
const FIXTURE_DIR = join(here, '..', 'fixtures');
const discreteFixture = JSON.parse(readFileSync(join(FIXTURE_DIR, 'discrete.json'), 'utf8'));

const mode = process.env.FAULT_MODE ?? 'ok';
const phase = process.env.FAULT_PHASE ?? '';
const stateFile = process.env.STATE_FILE ?? '';
const standinPidFile = process.env.STANDIN_PID_FILE ?? '';
const workerPidFile = process.env.WORKER_PID_FILE ?? '';
const markerFile = process.env.MARKER_FILE ?? '';
const origin = process.env.ORIGIN ?? 'http://app.test';
if (workerPidFile) writeFileSync(workerPidFile, `${process.pid}\n`);
const mark = label => { if (markerFile) writeFileSync(markerFile, `${label}\n`, { flag: 'a' }); };

const readCount = () => {
  if (!stateFile || !existsSync(stateFile)) return 0;
  return Number(readFileSync(stateFile, 'utf8').trim() || '0');
};
const bumpCount = () => {
  const next = readCount() + 1;
  if (stateFile) writeFileSync(stateFile, String(next));
  return next;
};

let standinChild = null;
const spawnStandin = async () => {
  const child = spawn(process.execPath, [STANDIN_PATH], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, STANDIN_PID_FILE: standinPidFile },
  });
  standinChild = child;
  // Wait briefly until PID file has recorded the stand-in (confirms it executed).
  if (standinPidFile) {
    const start = Date.now();
    while (Date.now() - start < 2_000) {
      if (existsSync(standinPidFile) && readFileSync(standinPidFile, 'utf8').includes(`${child.pid}`)) break;
      await new Promise(done => setTimeout(done, 5));
    }
  }
  return child;
};

const never = () => new Promise(() => {});
const rejectLate = label => new Promise((_resolve, reject) => {
  setTimeout(() => reject(new Error(`late rejection in ${label}`)), 600);
});

const faultFor = targetPhase => {
  if (phase !== targetPhase) return null;
  if (mode === 'hang') return never();
  if (mode === 'reject-late') return rejectLate(targetPhase);
  if (mode === 'unhandled-before') {
    Promise.reject(new Error(`unhandled before deadline in ${targetPhase}`));
    return never();
  }
  return null;
};

const makeStubActions = () => [
  {
    id: 'a.test',
    area: 'test',
    role: 'admin',
    kind: 'discrete',
    start: '/home',
    done: { role: 'dialog' },
    async setup() {
      const f = faultFor('setup');
      if (f) await f;
    },
    async input() {
      const f = faultFor('input');
      if (f) await f;
    },
  },
  {
    id: 'a.fresh',
    area: 'test',
    role: 'admin',
    kind: 'discrete',
    fresh: true,
    start: '/home',
    done: { role: 'dialog' },
    async setup() {
      const f = faultFor('setup');
      if (f) await f;
    },
    async input() {
      const f = faultFor('input');
      if (f) await f;
    },
  },
  {
    id: 'a.next',
    area: 'test',
    role: 'admin',
    kind: 'discrete',
    start: '/home',
    done: { role: 'dialog' },
    async input() {},
  },
];

const makeFakeBrowser = () => {
  let reqListeners = [];
  const createPage = () => ({
    on() {},
    off() {},
    setDefaultTimeout() {},
    url: () => origin,
    async goto() {
      const f = faultFor('prep');
      if (f) await f;
      for (const listener of reqListeners) {
        listener({ url: () => `${origin}/` });
      }
    },
    async route() {},
    async unroute() {},
    getByRole: () => ({ getByRole: () => ({ first: () => ({ async waitFor() {} }) }) }),
    locator: selector => ({
      async innerText() {
        if (selector === 'body') {
          const f = faultFor('diag');
          if (f) await f;
        }
        return 'stub page body';
      },
    }),
    waitForTimeout: ms => new Promise(done => setTimeout(done, Math.min(ms, 20))),
    async screenshot() {
      const f = faultFor('diag');
      if (f) await f;
    },
    async evaluate(fn) {
      const src = String(fn);
      if (src.includes('__perfProbe?.status')) {
        const f = faultFor('poll');
        if (f) await f;
        // Return ready status after quiet margin so clean attempts finish promptly.
        return {
          status: { t0: 0, first: 10, done: 20, lastChange: 20, closed: null },
          now: 500,
        };
      }
      if (src.includes('document.querySelector')) return 10;
      if (src.includes('__perfProbe.present')) return false;
      if (src.includes('__perfProbe.emptyRegion')) return null;
      return true;
    },
  });

  const createCdp = () => {
    const completeWaiters = [];
    const dataWaiters = [];
    return {
      on(event, fn) {
        if (event === 'Tracing.dataCollected') dataWaiters.push(fn);
      },
      once(event, fn) {
        if (event === 'Tracing.tracingComplete') completeWaiters.push(fn);
      },
      async send(method) {
        if (method === 'Tracing.start') {
          const f = faultFor('trace-start');
          if (f) await f;
          if (phase === 'diag') {
            // Throw after startTrace so catch-path failure diagnostics actually execute.
            return undefined;
          }
          return undefined;
        }
        if (method === 'Tracing.end') {
          const f = faultFor('trace-end');
          if (f) await f;
          for (const listener of dataWaiters) {
            listener({ value: discreteFixture.events });
          }
          while (completeWaiters.length) {
            const done = completeWaiters.shift();
            done({ dataLossOccurred: false });
          }
          return undefined;
        }
        return undefined;
      },
    };
  };

  return {
    version: () => '161.0.0.0',
    async newContext() {
      const ctxListeners = [];
      reqListeners = ctxListeners;
      return {
        on(event, fn) {
          if (event === 'request') ctxListeners.push(fn);
        },
        async addInitScript() {},
        async newPage() { return createPage(); },
        async newCDPSession() { return createCdp(); },
        async close() {
          const f = faultFor('fresh-close');
          if (f) await f;
          const fw = faultFor('warm-close');
          if (fw) await fw;
        },
      };
    },
    async close() {
      const f = faultFor('browser-close');
      if (f) {
        mark('browser-close-entered');
        await f;
      }
    },
  };
};

const makeRunRecord = () => async (site, action, ctx) => {
  const segCount = readCount();
  if (mode === 'hang-once' && segCount === 1 && action.id === 'a.test') {
    ctx.emitPhase?.({ attemptId: ctx.attemptId, phase: 'action-input', lastStatus: null });
    return never();
  }
  if (mode === 'hang-always') {
    ctx.emitPhase?.({ attemptId: ctx.attemptId, phase: 'waiting-t0', lastStatus: { t0: 1, first: null, done: null, lastChange: null, closed: null } });
    return never();
  }
  if (mode === 'exit' && action.id === 'a.test') {
    process.stderr.write('stub worker crashed with exit 7\n');
    process.exit(7);
  }
  if (mode === 'throw-top' && action.id === 'a.test') {
    setImmediate(() => { throw new Error('top-level uncaught boom'); });
    return never();
  }
  if (mode === 'spin' && action.id === 'a.test') {
    while (true) { /* synchronous CPU spin */ }
  }
  if (mode === 'stop-standin-hang' && action.id === 'a.test') {
    if (standinChild?.pid) process.kill(-standinChild.pid, 'SIGSTOP');
    return never();
  }
  if (mode === 'exit-orphan-standin' && action.id === 'a.test') {
    process.stderr.write('worker exiting leaving standin alive\n');
    process.exit(0);
  }
  if (phase === 'diag' && action.id === 'a.test') {
    // Wrap action.input so it throws and enters the catch-path failure diagnostics.
    const failingAction = { ...action, async input() { throw new Error('trigger diag'); } };
    return recordAction(site, failingAction, ctx);
  }
  return recordAction(site, action, ctx);
};

let siteOpenSeq = 0;
const handlers = createHandlers({
  actions: makeStubActions(),
  launch: async () => {
    bumpCount();
    await spawnStandin();
    if (mode === 'open-launch-reject') throw new Error('chromium binary missing');
    if (mode === 'open-hang-ready') {
      mark('open-entered');
      await never();
    }
    const f = faultFor('open');
    if (f) await f;
    return makeFakeBrowser();
  },
  createSite: (siteSpec, browser, options, onRequest) => {
    const site = new Site(siteSpec, browser, options, onRequest);
    const mySeq = ++siteOpenSeq;
    const origOpen = site.open.bind(site);
    site.open = async () => {
      if (mode === 'open-second-site-fail' && mySeq === 2) {
        throw new Error('second site open failed');
      }
      if (/^https?:\/\//.test(site.target)) {
        await origOpen();
        site.server = {
          async close() {
            const f = faultFor('server-close');
            if (f) await f;
          },
        };
        return;
      }
      await origOpen();
    };
    return site;
  },
  runRecord: makeRunRecord(),
  fetchReactRegion: async () => new Map(),
});

serve(handlers);
