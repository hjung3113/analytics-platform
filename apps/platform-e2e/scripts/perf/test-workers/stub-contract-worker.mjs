// Real stub worker for trace-contract lifecycle tests (#4443, design §7, F14).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContractHandlers } from '../trace-contract.worker.mjs';
import { serve } from '../worker-host.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const STANDIN_PATH = join(here, 'standin-browser.mjs');
const FIXTURE_DIR = join(here, '..', 'fixtures');
const fixtures = {
  discrete: JSON.parse(readFileSync(join(FIXTURE_DIR, 'discrete.json'), 'utf8')),
  window: JSON.parse(readFileSync(join(FIXTURE_DIR, 'window.json'), 'utf8')),
  continuous: JSON.parse(readFileSync(join(FIXTURE_DIR, 'continuous.json'), 'utf8')),
  nav: JSON.parse(readFileSync(join(FIXTURE_DIR, 'nav.json'), 'utf8')),
};

const mode = process.env.FAULT_MODE ?? 'ok';
const standinPidFile = process.env.STANDIN_PID_FILE ?? '';
const workerPidFile = process.env.WORKER_PID_FILE ?? '';
const markerFile = process.env.MARKER_FILE ?? '';
if (workerPidFile) writeFileSync(workerPidFile, `${process.pid}\n`);
const mark = label => { if (markerFile) writeFileSync(markerFile, `${label}\n`, { flag: 'a' }); };
const never = () => new Promise(() => {});

const spawnStandin = async () => {
  const child = spawn(process.execPath, [STANDIN_PATH], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, STANDIN_PID_FILE: standinPidFile },
  });
  if (standinPidFile) {
    const start = Date.now();
    while (Date.now() - start < 2_000) {
      if (existsSync(standinPidFile) && readFileSync(standinPidFile, 'utf8').includes(`${child.pid}`)) break;
      await new Promise(done => setTimeout(done, 5));
    }
  }
  return child;
};

let currentScenario = 'discrete';
const handlers = createContractHandlers({
  startServer: async () => ({
    url: 'http://127.0.0.1:0',
    async close() {
      if (mode === 'hang-server-close') await never();
    },
  }),
  launch: async () => {
    await spawnStandin();
    if (mode === 'open-hang-ready') {
      mark('open-entered');
      await never();
    }
    return {
      version: () => 'fake-chromium',
      async newContext() {
        return {
          async addInitScript() {},
          async newPage() {
            return {
              async goto() {},
              async waitForTimeout() {},
              async click() {},
              async evaluate() {},
            };
          },
          async newCDPSession() { return {}; },
          async close() {
            if (mode === 'hang-context-close' && currentScenario === 'discrete') {
              await never();
            }
          },
        };
      },
      async close() {
        if (mode === 'hang-browser-close') {
          mark('browser-close-entered');
          await never();
        }
      },
    };
  },
  sessionFactory: () => ({
    async init() {},
    async startTrace() {},
    async stopTrace() {
      const fx = fixtures[currentScenario];
      const events = mode === 'bad-check' && currentScenario === 'discrete'
        ? fx.events.filter(e => e.name !== 'ap:stop')
        : fx.events;
      return {
        events,
        dataLossOccurred: false,
        traceEndMs: fx.meta.traceEndMs ?? 1,
        eventCount: events.length,
      };
    },
  }),
});

const wrappedHandlers = {
  open: handlers.open,
  async scenario(args, ctx) {
    currentScenario = args.scenario;
    return handlers.scenario(args, ctx);
  },
  close: handlers.close,
};

serve(wrappedHandlers);
