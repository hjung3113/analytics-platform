// In-page measurement probe, installed with `context.addInitScript(installProbe)` so it exists from the first document.
// Every time is on the page's own clock (rAF timestamps, `performance.now()`), so protocol time is never counted.
//
// One window runs from the first user input after `arm` (or from document start for `nav`) to `done`:
// - `first`: the frame that first painted a change answering the input — the `first` observable when the action names one,
//   else the first frame with a change outside the control the input touched (`origin`);
// - `done`: the frame where the `done` observable was first seen; `'settle'` means the last frame that painted a change in
//   `main` before `QUIET_MS` without one;
// - the frame timestamps between input and done give `longest` (largest gap between two frames minus the idle frame interval)
//   and, for continuous gestures, the frame-time median and 95th percentile.
// The rAF callback that sees a change runs before that frame's style, layout and paint, and its timestamp is the frame's start, which
// can even precede the input whose handler held the thread. Each frame observation pairs its rAF start (`at`) with its painted
// time (`paint`, filled by the first task after frame `i` rendered, or `null` until observed).
export const QUIET_MS = 300;

export function installProbe() {
  // In-page code: it runs in the page and cannot read module scope, so every constant it uses lives inside this function.
  const INPUTS = ['pointerdown', 'keydown', 'wheel', 'mousemove', 'input', 'popstate', 'touchstart'];
  const CONTROL = 'button,a,input,select,textarea,label,summary,[role="button"],[role="option"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="tab"],[role="switch"],[role="checkbox"],[role="radio"],[role="combobox"]';
  /** `window.name` the harness sets before a document load it wants measured from navigation start. */
  const NAV_MARK = 'ap-perf-nav';
  const ROLES = { heading: 'h1,h2,h3,h4,h5,h6,[role="heading"]', button: 'button,[role="button"]', link: 'a[href],[role="link"]', tab: '[role="tab"]', dialog: 'dialog,[role="dialog"]', row: '[role="row"]', columnheader: '[role="columnheader"]', option: '[role="option"]', menuitem: '[role="menuitem"]', menuitemradio: '[role="menuitemradio"]', menuitemcheckbox: '[role="menuitemcheckbox"]', tabpanel: '[role="tabpanel"]', checkbox: 'input[type="checkbox"],[role="checkbox"]', radio: 'input[type="radio"],[role="radio"]', combobox: 'input[list],select,[role="combobox"]', switch: '[role="switch"]', region: '[role="region"]', navigation: 'nav,[role="navigation"]', alert: '[role="alert"]', status: '[role="status"]' };
  const QUIET_MS = 300;
  const probe = { armed: null, QUIET_MS };
  window.__perfProbe = probe;
  const timers = [];
  // Timers of MIN_TIMER_MS and more with start and fire time. The mock adapter waits with `setTimeout`, so its artificial wait shows here.
  const originalSetTimeout = window.setTimeout;
  window.setTimeout = function (fn, ms, ...rest) {
    if (!(ms >= 40) || typeof fn !== 'function') return originalSetTimeout.call(this, fn, ms, ...rest);
    const entry = { ms: Number(ms), start: performance.now(), fire: null, cancelled: false };
    timers.push(entry);
    if (timers.length > 3000) timers.splice(0, 1000);
    const id = originalSetTimeout.call(this, function (...args) { entry.fire = performance.now(); return fn.apply(this, args); }, ms, ...rest);
    entry.id = id;
    return id;
  };
  const originalClearTimeout = window.clearTimeout;
  window.clearTimeout = function (id) { const entry = timers.findLast(timer => timer.id === id); if (entry) entry.cancelled = true; return originalClearTimeout.call(this, id); };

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
      // A name given as "/pattern/flags" (observables cross the protocol as JSON) is a match; otherwise text, exact or contained.
      const pattern = typeof spec.name === 'string' && /^\/.*\/[a-z]*$/.test(spec.name) ? new RegExp(spec.name.slice(1, spec.name.lastIndexOf('/')), spec.name.slice(spec.name.lastIndexOf('/') + 1)) : null;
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
  /** True when the observable is on screen now. Keys are AND-ed; `any` ORs observables; `name` may be "text", "exact text" with `exact`, or "/pattern/flags". */
  const present = spec => {
    if (!spec) return false;
    if (spec.any) return spec.any.some(present);
    // `gone`: true once the observable is off screen (a dialog that closed).
    if (spec.gone) return !present(spec.gone);
    if (spec.path && location.pathname !== spec.path) return false;
    if (spec.pathStart && !location.pathname.startsWith(spec.pathStart)) return false;
    if (spec.query && !location.search.includes(spec.query)) return false;
    if (spec.hash && location.hash !== spec.hash) return false;
    let elements;
    // `scope` narrows to descendants of a CSS selector: `{ scope: '[data-dock-panel="trend"]', role: 'button', name: '확대' }`.
    const scopes = spec.scope ? [...document.querySelectorAll(spec.scope)] : null;
    const query = selector => scopes ? scopes.flatMap(node => [...node.querySelectorAll(selector)]) : document.querySelectorAll(selector);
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
    if (spec.count !== undefined) return hits === spec.count;
    return hits > 0;
  };

  const observations = [];
  const afterPaint = new MessageChannel();
  let epoch = 0; // a window's frames restart at 0: a late message of the window before must not write into this one
  afterPaint.port1.onmessage = ({ data }) => {
    if (data.epoch === epoch && observations[data.index]) observations[data.index].paint = performance.now();
  };
  const idleGaps = [];
  let previousFrame = null;
  let pending = null; // a change seen since the previous frame: `{ at, inMain }`
  let lastStamp = '';
  let armed = null;
  const root = () => document.documentElement;
  const inOrigin = node => { for (let el = node; el && el !== document; el = el.parentElement) if (armed.origin && armed.origin.contains(el)) return true; return false; };
  const stamp = () => { const box = document.querySelector('main') ?? document.body; return box ? box.offsetWidth + 'x' + box.offsetHeight + ':' + root()?.clientWidth + ':' + root()?.scrollHeight : ''; };
  const observer = new MutationObserver(records => {
    if (!armed) return;
    for (const record of records) {
      // A style flip on the control itself is not an answer, and neither is the tooltip that hovering the control raises.
      if (!armed.nav && inOrigin(record.target)) continue;
      if (!armed.nav && record.target.closest?.('[role="tooltip"]')) continue;
      const inMain = Boolean(record.target.closest?.('main'));
      pending = { ...(pending ?? { at: performance.now() }), inMain: pending?.inMain || inMain };
    }
  });
  // `document`, not its root element: an init script runs before the page has an `<html>`.
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const tick = now => {
    if (!armed && previousFrame !== null) { idleGaps.push(now - previousFrame); if (idleGaps.length > 240) idleGaps.shift(); }
    previousFrame = now;
    if (armed) {
      const index = observations.length;
      observations.push({ at: now, paint: null, changed: false });
      afterPaint.port2.postMessage({ epoch, index });
      const next = stamp();
      if (next !== lastStamp && (armed.t0 !== null || armed.nav)) pending = { ...(pending ?? { at: now }), inMain: armed.nav || pending?.inMain || false };
      lastStamp = next;
      if (pending) {
        armed.changes += 1;
        observations[index].changed = true;
        // Outside a document load the first answer may be a dialog or a shell change, not necessarily inside `main`.
        if (armed.firstFrame === null && armed.t0 !== null && armed.firstSpec === undefined && (pending.inMain || !armed.nav)) {
          armed.firstFrame = index;
          armed.first = now;
        }
        // Outside a document load a dialog or a shell change is part of the screen's final state too.
        if (pending.inMain || !armed.nav) {
          armed.lastChangeFrame = index;
          armed.lastChange = now;
        }
        pending = null;
      }
      // With a named first observable (a screen's heading), the first answer is the first frame that shows it.
      if (armed && armed.firstFrame === null && armed.t0 !== null && armed.firstSpec !== undefined && present(armed.firstSpec)) {
        armed.firstFrame = index;
        armed.first = now;
      }
      if (armed.t0 !== null && armed.doneFrame === null && armed.closed === null) {
        // A document load is quiet while its scripts download: the final state only counts once the screen's first answer is up.
        if (armed.doneSpec === 'settle') {
          if (armed.firstFrame !== null && armed.lastChangeFrame !== null && now - armed.lastChange >= QUIET_MS) {
            armed.doneFrame = armed.lastChangeFrame;
            armed.done = armed.lastChange;
          }
        } else if (present(armed.doneSpec)) {
          armed.doneFrame = index;
          armed.done = now;
        }
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  const onInput = event => {
    if (!armed) return;
    // The last input the page saw while a window was open, kept for the record when the window never started.
    probe.lastInput = { type: event.type, trusted: event.isTrusted, hover: armed.hover, accepted: armed.t0 === null && (event.type !== 'mousemove' || armed.hover) };
    if (armed.t0 !== null || event.isTrusted === false) return;
    // A pointer passing over a control is not a click's start; only a hover gesture counts the move itself.
    if (event.type === 'mousemove' && !armed.hover) return;
    // The page clock, read in the handler that runs as the event is dispatched: a synthesized event's `timeStamp`
    // (Playwright, CDP) is not on the page's clock.
    armed.t0 = performance.now();
    const target = event.target;
    armed.origin = event.type === 'popstate' || !(target instanceof Element) ? null : target.closest(CONTROL) ?? target;
    armed.inputType = event.type;
  };
  for (const type of INPUTS) window.addEventListener(type, onInput, true);

  Object.assign(probe, {
    present,
    /** Starts a window. `done` is an observable, `'settle'`, or absent for a continuous gesture; `first` names the first painted answer; `nav` measures a document load from its start; `anywhere` counts shell changes too. */
    arm({ done = null, first = undefined, nav = false, anywhere = false, hover = false } = {}) {
      observations.length = 0;
      epoch += 1;
      lastStamp = stamp();
      pending = null;
      armed = {
        t0: nav ? 0 : null,
        first: null,
        firstFrame: null,
        done: null,
        doneFrame: null,
        doneSpec: done,
        firstSpec: first,
        nav,
        anywhere,
        hover,
        origin: null,
        lastChange: null,
        lastChangeFrame: null,
        changes: 0,
        inputType: null,
        closed: null,
      };
      probe.armed = armed;
      probe.lastInput = null;
      return true;
    },
    /** Input time for a gesture the harness drives programmatically (no trusted event). */
    markInput(type = 'script') { if (armed && armed.t0 === null) { armed.t0 = performance.now(); armed.inputType = type; } return armed?.t0 ?? null; },
    /** Ends the window from outside the page (an observable the browser, not the page, reports, such as a download). */
    markDone() {
      if (armed && armed.done === null && armed.closed === null) {
        const now = performance.now();
        armed.closed = now;
        armed.done = now;
      }
      return armed?.done ?? null;
    },
    /** Ends a continuous gesture: frames are taken from the input to this call. */
    endContinuous() { if (armed) { armed.closed = performance.now(); armed.done = armed.t0; } return armed?.closed ?? null; },
    snapshot() {
      return armed ? {
        ...armed,
        lastInput: probe.lastInput ?? null,
        observations: observations.map(obs => ({ at: obs.at, paint: obs.paint, changed: obs.changed })),
        timers: armed.t0 === null ? [] : timers.filter(timer => !timer.cancelled && timer.start >= armed.t0 - 50).map(timer => ({ ms: timer.ms, start: timer.start, fire: timer.fire })),
      } : null;
    },
    /** Median gap between two frames while nothing was measured: the display interval, subtracted from a stop. */
    get idleGap() { const sorted = idleGaps.slice().sort((a, b) => a - b); return sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : 16.7; },
  });
  // A document load the harness announced: the window starts at navigation start, before any app script ran.
  if (window.name === NAV_MARK) {
    window.name = '';
    try { const spec = JSON.parse(sessionStorage.getItem(NAV_MARK) ?? 'null'); if (spec) probe.arm({ ...spec, nav: true }); } catch { /* no window: the harness reports the missing measurement */ }
  }
}
