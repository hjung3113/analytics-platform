// Single origin-guard ledger per benchmark invocation (#2897, #4443).
// Every context request listener appends `{ site, context, url, foreign, claimant }`.
// Each entry has at most one claimant; unclaimed foreign entries are `residual`.
// The invocation verdict is computed from the ledger alone after `browser.close()`.
import { foreignRequests } from '../../tests/origin-guard.ts';

const unique = urls => [...new Set(urls)];

export const formatOriginReason = foreign => `requests to another origin (#2897): ${foreign.slice(0, 3).join(' ')}`;

export class OriginLedger {
  constructor() {
    this.entries = [];
  }

  /** Appends one observed request. Call before any page is created in `context`. */
  record(site, context, url, baseURL) {
    let foreign = false;
    try {
      foreign = foreignRequests([url], baseURL).length > 0;
    } catch {
      foreign = true;
    }
    this.entries.push({ id: this.entries.length, site, context, url, foreign, claimant: null });
  }

  /** Returns a cursor before an attempt begins (for claiming only entries observed from this point on). */
  cursor() {
    return this.entries.length;
  }

  /**
   * Claims unclaimed entries for `(site, context)` starting at `fromIndex` under `claimant`.
   * For fresh contexts, call after `context.close()` so teardown requests belong to the attempt.
   */
  claim(site, context, fromIndex, claimant) {
    const foreign = [];
    for (let i = fromIndex; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry.site !== site || entry.context !== context || entry.claimant !== null) continue;
      entry.claimant = claimant;
      if (entry.foreign) foreign.push(entry.url);
    }
    const deduped = unique(foreign);
    return { ok: deduped.length === 0, foreign: deduped };
  }

  /** Computes the single invocation verdict object from the ledger alone. */
  verdict() {
    const foreignEntries = this.entries.filter(e => e.foreign);
    const residualEntries = foreignEntries.filter(e => e.claimant === null);
    const bySite = {};
    for (const entry of foreignEntries) {
      bySite[entry.site] ??= [];
      bySite[entry.site].push(entry.url);
    }
    for (const site of Object.keys(bySite)) bySite[site] = unique(bySite[site]);
    return {
      ok: foreignEntries.length === 0,
      foreign: unique(foreignEntries.map(e => e.url)),
      residual: unique(residualEntries.map(e => e.url)),
      bySite,
    };
  }
}
