// Minimal in-page probe (#4443): records only what the page alone knows as `performance.mark('ap:...')`.
// Everything temporal (frames, commits, tasks, timers, network, layout shifts) comes from the Chromium trace.
// Keeps an empty rAF loop while armed so every mark has a following main-thread Commit.
// No per-frame forced layout reads (`stamp`), no MessageChannel paint stamps, no `setTimeout` wrapper.
export const QUIET_MS = 300;

/**
 * Keeps the first script errors of a document for a page without the `Runtime` domain: uncaught errors, unhandled
 * rejections and `console.error`. In-page code: every constant lives inside this function.
 */
export function installErrorLog() {
  const log = [];
  const add = parts => {
    if (log.length >= 5) return;
    // A value that cannot become a string must not break the page's own call.
    try { log.push(parts.map(String).join(' ').slice(0, 200)); } catch { log.push('unprintable error'); }
  };
  window.__perfErrors = log;
  window.addEventListener('error', event => add([event.error ?? event.message]));
  window.addEventListener('unhandledrejection', event => add([event.reason]));
  const consoleError = console.error;
  console.error = (...args) => { add(args); consoleError.apply(console, args); };
}

export function installProbe() {
  // The app states its own facts as `platform:` marks only on a page that asked before it loaded.
  window.__platformObserve = true;
  // In-page code: cannot read module scope, so every constant lives inside this function.
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'mousemove', 'input', 'popstate', 'touchstart'];
  const CONTROL = 'button,a,input,select,textarea,label,summary,[role="button"],[role="option"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="tab"],[role="switch"],[role="checkbox"],[role="radio"],[role="combobox"]';
  const NAV_MARK = 'ap-perf-nav';
  const ROLES = {
    heading: 'h1,h2,h3,h4,h5,h6,[role="heading"]',
    button: 'button,[role="button"]',
    link: 'a[href],[role="link"]',
    tab: '[role="tab"]',
    dialog: 'dialog,[role="dialog"]',
    row: '[role="row"]',
    columnheader: '[role="columnheader"]',
    option: '[role="option"]',
    menuitem: '[role="menuitem"]',
    menuitemradio: '[role="menuitemradio"]',
    menuitemcheckbox: '[role="menuitemcheckbox"]',
    tabpanel: '[role="tabpanel"]',
    checkbox: 'input[type="checkbox"],[role="checkbox"]',
    radio: 'input[type="radio"],[role="radio"]',
    combobox: 'input[list],select,[role="combobox"]',
    switch: '[role="switch"]',
    region: '[role="region"]',
    navigation: 'nav,[role="navigation"]',
    alert: '[role="alert"]',
    status: '[role="status"]',
  };

  const nameOf = element => {
    const labelled = element.getAttribute('aria-labelledby');
    if (labelled) return labelled.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
    const label = element.getAttribute('aria-label');
    if (label) return label.replace(/\s+/g, ' ').trim();
    if (element.labels?.length) return element.labels[0].textContent.replace(/\s+/g, ' ').trim();
    return (typeof element.value === 'string' ? element.value : element.textContent ?? '').replace(/\s+/g, ' ').trim();
  };

  const matches = (element, spec) => {
    if (!element.isConnected || !element.getClientRects().length) return false;
    if (getComputedStyle(element).visibility === 'hidden') return false;
    if (spec.level && element.tagName !== 'H' + spec.level && element.getAttribute('aria-level') !== String(spec.level)) return false;
    if (spec.text && !(element.textContent ?? '').includes(spec.text)) return false;
    if (spec.name !== undefined) {
      const name = nameOf(element);
      const pattern = typeof spec.name === 'string' && /^\/.*\/[a-z]*$/.test(spec.name)
        ? new RegExp(spec.name.slice(1, spec.name.lastIndexOf('/')), spec.name.slice(spec.name.lastIndexOf('/') + 1))
        : null;
      const wanted = pattern ? pattern.test(name) : spec.name instanceof RegExp ? spec.name.test(name) : spec.exact ? name === spec.name : name.includes(spec.name);
      if (!wanted) return false;
    }
    for (const [key, value] of Object.entries(spec.attr ?? {})) {
      const got = element.getAttribute(key);
      if (value instanceof RegExp ? !value.test(got ?? '') : got !== value) return false;
    }
    return true;
  };

  const heading = (level, scoped) => `${scoped}h${level}, ${scoped}[role="heading"][aria-level="${level}"]`;

  /** True when the observable is on screen now. Keys are AND-ed; `any` ORs; `gone` negates. */
  const present = spec => {
    if (!spec) return false;
    if (spec.any) return spec.any.some(present);
    if (spec.gone) return !present(spec.gone);
    if (spec.path && location.pathname !== spec.path) return false;
    if (spec.pathStart && !location.pathname.startsWith(spec.pathStart)) return false;
    if (spec.query && !location.search.includes(spec.query)) return false;
    if (spec.hash && location.hash !== spec.hash) return false;
    const scopes = spec.scope ? [...document.querySelectorAll(spec.scope)] : null;
    const query = selector => (scopes ? scopes.flatMap(node => [...node.querySelectorAll(selector)]) : document.querySelectorAll(selector));
    let elements;
    if (spec.css) elements = query(spec.css);
    else if (spec.role === 'heading' && spec.level) elements = query(heading(spec.level, spec.scope || spec.scoped === false ? '' : 'main '));
    else if (spec.role) elements = query(ROLES[spec.role] ?? `[role="${spec.role}"]`);
    else if (spec.text !== undefined || spec.name !== undefined) elements = document.querySelectorAll('main *');
    else return Boolean(spec.path || spec.pathStart || spec.query);
    let hits = 0;
    for (const element of elements) if (matches(element, spec)) hits += 1;
    if (spec.count !== undefined && hits !== spec.count) return false;
    if (spec.min !== undefined && hits < spec.min) return false;
    if (spec.max !== undefined && hits > spec.max) return false;
    return hits > 0;
  };

  /**
   * The first data region on screen that holds no data, in words; `null` when there is none. Such a region is a table without one
   * row under its header, or what the app draws in place of data: its notice (an icon before a title), a panel's own empty, failed or
   * refused state, a grouped notice, or a loading block. Every region counts, so a table under an open dialog does too.
   */
  const emptyRegion = () => {
    const seen = selector => [...document.querySelectorAll(selector)].filter(element => matches(element, {}));
    const words = element => (nameOf(element) || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    // Only the row's own `aria-hidden` counts: an open menu hides the whole app behind it that way.
    const isRow = row => !row.closest('thead') && !row.matches('[aria-hidden="true"]') && !row.querySelector('[role="columnheader"]');
    const table = seen('table,[role="table"],[role="grid"],[role="treegrid"]').find(element => ![...element.querySelectorAll('tr,[role="row"]')].some(isRow));
    if (table) return `table «${words(table)}» without a row`;
    const [notice] = seen([
      ':is([role="status"],[role="alert"]):has(> div:first-child > span:first-child > svg)',
      '[aria-busy="false"] > [role="group"]:has(> span)',
      '[data-widget-state]',
      '[role="status"][aria-busy="true"]',
    ].join());
    return notice ? `notice «${words(notice)}» in place of data` : null;
  };

  let armed = null;
  let rafId = null;
  const observedResize = new WeakSet();
  const initialResizeSeen = new WeakSet();
  const inOrigin = node => {
    if (!armed?.origin) return false;
    for (let el = node; el && el !== document; el = el.parentElement) {
      if (armed.origin.contains(el)) return true;
    }
    return false;
  };

  const pumpRaf = () => {
    if (!armed) { rafId = null; return; }
    rafId = requestAnimationFrame(pumpRaf);
  };
  const startRaf = () => {
    if (rafId === null) rafId = requestAnimationFrame(pumpRaf);
  };

  const checkObservables = ({ relevantChange }) => {
    if (!armed || armed.t0 === null || armed.closed !== null) return;
    if (relevantChange && armed.first === null && armed.firstSpec === undefined) {
      armed.first = performance.now();
      performance.mark('ap:first');
    }
    if (armed.first === null && armed.firstSpec !== undefined && present(armed.firstSpec)) {
      armed.first = performance.now();
      performance.mark('ap:first');
    }
    if (armed.done === null && armed.doneSpec && armed.doneSpec !== 'settle' && present(armed.doneSpec)) {
      armed.done = performance.now();
      performance.mark('ap:done');
    }
  };

  const recordChange = () => {
    if (!armed || armed.t0 === null || armed.closed !== null) return;
    armed.lastChange = performance.now();
    performance.mark('ap:change');
  };

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(entries => {
      if (!armed || armed.t0 === null || armed.closed !== null) return;
      let resized = false;
      for (const entry of entries) {
        if (!initialResizeSeen.has(entry.target)) {
          initialResizeSeen.add(entry.target);
          continue;
        }
        resized = true;
      }
      if (!resized) return;
      recordChange();
      checkObservables({ relevantChange: true });
    })
    : null;

  const ensureResizeTargets = () => {
    if (!resizeObserver) return;
    for (const el of [document.documentElement, document.querySelector('main')]) {
      if (el && !observedResize.has(el)) {
        observedResize.add(el);
        resizeObserver.observe(el);
      }
    }
  };

  const mutationObserver = new MutationObserver(records => {
    if (!armed) return;
    if (armed.nav) ensureResizeTargets();
    if (armed.t0 === null || armed.closed !== null) return;
    let relevant = false;
    let any = false;
    for (const record of records) {
      any = true;
      if (!armed.nav && inOrigin(record.target)) continue;
      if (!armed.nav && record.target.closest?.('[role="tooltip"]')) continue;
      const inMain = Boolean(record.target.closest?.('main'));
      if (!armed.nav || inMain) relevant = true;
    }
    if (relevant) recordChange();
    // Run `present()` only after a change (including a flip on the clicked control itself for explicit `done`).
    if (any) checkObservables({ relevantChange: relevant });
  });
  mutationObserver.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const onInput = event => {
    if (!armed || armed.t0 !== null || event.isTrusted === false) return;
    if (event.type === 'mousemove' && !armed.hover) return;
    armed.t0 = performance.now();
    performance.mark('ap:t0');
    const target = event.target;
    armed.origin = event.type === 'popstate' || !(target instanceof Element) ? null : (target.closest(CONTROL) ?? target);
    startRaf();
    ensureResizeTargets();
  };
  for (const type of INPUTS) window.addEventListener(type, onInput, true);

  const probe = {
    present,
    emptyRegion,
    arm({ done = null, first = undefined, nav = false, anywhere = false, hover = false } = {}) {
      armed = {
        t0: nav ? 0 : null,
        first: null,
        done: null,
        lastChange: null,
        closed: null,
        doneSpec: done,
        firstSpec: first,
        nav,
        anywhere,
        hover,
        origin: null,
      };
      if (nav) {
        performance.mark('ap:t0', { startTime: 0 });
      }
      startRaf();
      ensureResizeTargets();
      return true;
    },
    markInput() {
      if (armed && armed.t0 === null) {
        armed.t0 = performance.now();
        performance.mark('ap:t0');
        startRaf();
        ensureResizeTargets();
      }
      return armed?.t0 ?? null;
    },
    markDone() {
      if (armed && armed.closed === null) {
        armed.closed = performance.now();
        performance.mark('ap:closed');
      }
      return armed?.closed ?? null;
    },
    endContinuous() {
      if (armed && armed.closed === null) {
        armed.closed = performance.now();
        performance.mark('ap:closed');
      }
      return armed?.closed ?? null;
    },
    disarm() {
      armed = null;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    /** Five-number status read solely by `awaitStop` to choose when to stop tracing. */
    status() {
      if (!armed) return null;
      return {
        t0: armed.t0,
        first: armed.first,
        done: armed.done,
        lastChange: armed.lastChange,
        closed: armed.closed,
      };
    },
  };

  window.__perfProbe = probe;

  // A document load the harness announced: arm immediately at navigation start (startTime: 0).
  if (window.name === NAV_MARK) {
    window.name = '';
    try {
      const spec = JSON.parse(sessionStorage.getItem(NAV_MARK) ?? 'null');
      if (spec) probe.arm({ ...spec, nav: true });
    } catch {
      /* analyzer reports missing ap:t0 */
    }
  }
}
