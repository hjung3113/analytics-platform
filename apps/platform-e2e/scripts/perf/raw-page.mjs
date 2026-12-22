// The page of a first or repeat open (#4443): Playwright does not own it, so the DevTools `Runtime` domain stays off.
// Playwright enables `Runtime` on every page it owns, which makes V8 parse the start module a second time. It detaches from
// a page whose browser context it did not create, so this context is created through the browser-level CDP session of the
// same guarded browser. `Runtime.evaluate` works without `Runtime.enable`: never add that command here
// (`launch.live.mjs` fails on it).
//
// | state   | event                                                        | next    |
// |---------|--------------------------------------------------------------|---------|
// | -       | `open`: context, target, attach, setup commands              | open    |
// | -       | a setup command fails                                        | closed  |
// | open    | blank page, (repeat) first load and settle, `ap-perf-nav` set | ready   |
// | ready   | `Tracing.start`, then navigate, then status polls            | tracing |
// | tracing | stop condition met, `Tracing.end`, `tracingComplete`         | stopped |
// | open, ready, tracing | command error or timeout: diagnostics are read  | failed  |
// | any     | page crash or lost session: every open and later command and the wait for `tracingComplete` reject | lost |
// | stopped, failed, lost | `close`: context disposed, session detached (a trace still running ends with it) | closed |
// | any     | no reply to a command without a limit, no `tracingComplete`, worker killed: the supervisor's deadline and K end the browser | killed |
import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { LOCALE, VIEWPORT } from './conditions.mjs';

const POLL_MS = 25;
const sleep = ms => new Promise(done => setTimeout(done, ms));
const callOf = (fn, arg) => `(${fn})(${arg === undefined ? '' : JSON.stringify(arg)})`;

export class RawPage {
  #root;
  #events = new EventEmitter();
  #pending = new Map();
  #nextId = 1;
  #contextId = null;
  #sessionId = null;
  #loaderId = null;
  #lost = null;
  #rootClosed = false;
  #errors = [];

  constructor(root, onRequest) {
    this.#root = root;
    root.on('close', () => { this.#rootClosed = true; this.#lose('session lost: the browser-level session closed'); });
    root.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
      if (sessionId === this.#sessionId) this.#receive(JSON.parse(message));
    });
    root.on('Target.detachedFromTarget', ({ sessionId }) => {
      if (sessionId === this.#sessionId) this.#lose('session lost: the page target detached');
    });
    this.on('Inspector.targetCrashed', () => this.#lose('page crashed'));
    this.on('Page.frameNavigated', ({ frame }) => { if (!frame.parentId) this.#loaderId = frame.loaderId; });
    this.on('Log.entryAdded', ({ entry }) => { if (entry.level === 'error') this.#errors.push(entry.text.slice(0, 200)); });
    // A redirect is one more event with the new URL. Playwright reports no data: URL either.
    this.on('Network.requestWillBeSent', ({ request }) => { if (!request.url.startsWith('data:')) onRequest?.(request.url); });
  }

  /** Opens a page in a new context. `initScripts` are `[function, argument]` pairs that run before any page script. */
  static async open(browser, { initScripts = [], onRequest = null } = {}) {
    const page = new RawPage(await browser.newBrowserCDPSession(), onRequest);
    try {
      await page.#attach(initScripts);
      return page;
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  async #attach(initScripts) {
    ({ browserContextId: this.#contextId } = await this.#root.send('Target.createBrowserContext', { disposeOnDetach: true }));
    const { targetId } = await this.#root.send('Target.createTarget', { url: 'about:blank', browserContextId: this.#contextId, ...VIEWPORT });
    // Playwright's public session cannot address a flattened child session, so page commands travel as nested messages.
    ({ sessionId: this.#sessionId } = await this.#root.send('Target.attachToTarget', { targetId, flatten: false }));
    await this.send('Page.enable');
    await this.send('Network.enable');
    await this.send('Log.enable');
    // The same page conditions Playwright sets for `newContext({ viewport, locale })`.
    await this.send('Emulation.setDeviceMetricsOverride', {
      ...VIEWPORT, screenWidth: VIEWPORT.width, screenHeight: VIEWPORT.height, deviceScaleFactor: 1, mobile: false,
    });
    await this.send('Emulation.setLocaleOverride', { locale: LOCALE });
    await this.send('Emulation.setUserAgentOverride', { userAgent: '', acceptLanguage: LOCALE });
    await this.send('Emulation.setEmulatedMedia', {
      media: '', features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    for (const [fn, arg] of initScripts) await this.send('Page.addScriptToEvaluateOnNewDocument', { source: callOf(fn, arg) });
  }

  #receive({ id, result, error, method, params }) {
    if (id === undefined) { this.#events.emit(method, params); return; }
    const command = this.#pending.get(id);
    this.#pending.delete(id);
    if (error) command?.reject(new Error(`${command.method}: ${error.message}`));
    else command?.resolve(result);
  }

  #lose(reason) {
    this.#lost ??= new Error(reason);
    for (const { reject } of this.#pending.values()) reject(this.#lost);
    this.#pending.clear();
    this.#events.emit('lost', this.#lost);
  }

  on(event, listener) { this.#events.on(event, listener); }
  once(event, listener) { this.#events.once(event, listener); }
  /** Calls `listener` with the reason when the page or its session is lost, for a wait that no command carries. */
  onLost(listener) { this.once('lost', listener); }

  /** Sends one page command. With `timeout` the command itself expires; without one the supervisor's deadline is the limit. */
  send(method, params = {}, { timeout = null } = {}) {
    if (this.#lost) return Promise.reject(this.#lost);
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const timer = timeout === null ? null : setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method}: Timeout ${timeout}ms exceeded`));
      }, timeout);
      const settle = done => value => { clearTimeout(timer); done(value); };
      const command = { method, resolve: settle(resolve), reject: settle(reject) };
      this.#pending.set(id, command);
      this.#root.send('Target.sendMessageToTarget', { sessionId: this.#sessionId, message: JSON.stringify({ id, method, params }) })
        .catch(error => { this.#pending.delete(id); command.reject(error); });
    });
  }

  async #until(ready, timeout, what) {
    const deadline = Date.now() + timeout;
    while (!await ready()) {
      if (this.#lost) throw this.#lost;
      if (Date.now() >= deadline) throw new Error(`${what}: Timeout ${timeout}ms exceeded`);
      await sleep(POLL_MS);
    }
  }

  async goto(url, { waitUntil = 'load', timeout = 30_000 } = {}) {
    const { loaderId, errorText } = await this.send('Page.navigate', { url }, { timeout });
    if (errorText) throw new Error(`page.goto: ${errorText} at ${url}`);
    await this.#until(() => this.#loaderId === loaderId, timeout, `page.goto ${url}`);
    if (waitUntil === 'commit') return;
    await this.#until(() => this.evaluate(() => document.readyState === 'complete', undefined, { timeout }), timeout, `page.goto ${url} (load)`);
  }

  async evaluate(fn, arg, { timeout = null } = {}) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression: callOf(fn, arg), returnByValue: true }, { timeout });
    if (exceptionDetails) throw new Error(`page.evaluate: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  }

  waitForTimeout(ms) { return sleep(ms); }

  url() { return this.evaluate(() => location.href); }

  async screenshot({ path, timeout }) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' }, { timeout });
    await writeFile(path, Buffer.from(data, 'base64'));
  }

  /** Loads an empty same-origin document at `url` without asking the site for it. */
  async openBlank(url, html) {
    this.once('Fetch.requestPaused', ({ requestId }) => {
      this.send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from(html).toString('base64'),
      }).catch(() => { /* the navigation below fails with the reason */ });
    });
    await this.send('Fetch.enable', { patterns: [{ urlPattern: url }] });
    await this.goto(url);
    await this.send('Fetch.disable');
  }

  /** The message starts like Playwright's, because `shouldRetry` classifies a locator failure by it. */
  waitForHeading(timeout) {
    return this.#until(
      () => this.evaluate(() => window.__perfProbe.present({ role: 'heading', level: 1 }), undefined, { timeout }),
      timeout, 'locator.waitFor (main heading)',
    );
  }

  bodyText(timeout) { return this.evaluate(() => document.body.innerText, undefined, { timeout }); }

  /**
   * What `installErrorLog` saw in the current document (nothing when the page does not answer), then browser log errors:
   * the record keeps the first few, and on a production build every refused data request is a log error.
   */
  async pageErrors(timeout) {
    const inPage = await this.evaluate(() => window.__perfErrors ?? [], undefined, { timeout }).catch(() => []);
    return [...inPage, ...this.#errors];
  }

  /** Disposes the context (which closes the page and ends a running trace) and detaches the browser-level session. */
  async close() {
    try {
      if (this.#contextId) await this.#root.send('Target.disposeBrowserContext', { browserContextId: this.#contextId });
      await this.#root.detach();
    } catch (error) {
      // A closed browser took the context with it; the reason is already on the failed command.
      if (!this.#rootClosed) throw error;
    }
  }
}
