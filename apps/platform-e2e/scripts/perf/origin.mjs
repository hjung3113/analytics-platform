// Single origin-guard ledger per benchmark invocation (#2897, #4443, design §7).
// Worker replies deliver `{ site, contextId, url, baseURL, attempt }` entries.
// Each entry has at most one claimant; unclaimed foreign entries are `residual`.
// A segment ending without a `close` reply records a `gap`.
// The invocation verdict is computed from the ledger alone after kill procedure K is verified.
import { foreignRequests } from '../../tests/foreign-requests.ts';

const unique = urls => [...new Set(urls)];

export const formatOriginReason = foreign => `requests to another origin (#2897): ${foreign.slice(0, 3).join(' ')}`;

export class OriginLedger {
  constructor() {
    this.entries = [];
    this.gaps = [];
  }

  /** Appends one observed request. */
  record(site, context, url, baseURL, attempt = null) {
    let foreign = false;
    try {
      foreign = foreignRequests([url], baseURL).length > 0;
    } catch {
      foreign = true;
    }
    this.entries.push({ id: this.entries.length, site, context, url, foreign, attempt, claimant: null });
  }

  /** Records a ledger gap when a worker segment ends without a `close` reply (L6). */
  addGap(gap) {
    this.gaps.push({ ...gap });
  }

  /** Returns a cursor before an attempt begins (for claiming only entries observed from this point on). */
  cursor() {
    return this.entries.length;
  }

  /**
   * Claims unclaimed entries for `(site, context)` starting at `fromIndex` under `claimant`.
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

  /**
   * Claims unclaimed entries tagged with `attemptId` for `(site, contextId)` (L5).
   * Entries observed between attempts carry `attempt: null` and remain unclaimed (residual).
   */
  claimAttempt(site, contextId, attemptId) {
    const foreign = [];
    for (const entry of this.entries) {
      if (entry.site !== site || entry.context !== contextId || entry.attempt !== attemptId || entry.claimant !== null) continue;
      entry.claimant = attemptId;
      if (entry.foreign) foreign.push(entry.url);
    }
    const deduped = unique(foreign);
    return { ok: deduped.length === 0, foreign: deduped };
  }

  /** Computes the single invocation verdict object from the ledger alone (L6). */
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
      ok: foreignEntries.length === 0 && this.gaps.length === 0,
      foreign: unique(foreignEntries.map(e => e.url)),
      residual: unique(residualEntries.map(e => e.url)),
      bySite,
      gaps: this.gaps.map(gap => ({ ...gap })),
    };
  }
}
