import { expect } from 'vitest';
import type { ActionResponse, ApiResponse } from '@ap/contracts';

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const okResponse = (data: unknown): ApiResponse<never> => ({
  outcome: 'ok',
  data,
  assessments: [],
  trust: null,
  correlationId: 'criteria-test',
}) as ApiResponse<never>;

export const errorResponse = (
  outcome: 'forbidden' | 'error' | 'timeout' | 'empty' | 'not_found',
  message?: string,
): ApiResponse<never> => ({
  outcome: outcome === 'not_found' ? 'error' : outcome,
  data: null,
  assessments: [],
  trust: null,
  correlationId: `criteria-${outcome}`,
  ...(outcome === 'not_found' ? { message: message ?? 'http_404' } : message ? { message } : {}),
  recovery: { retryable: outcome === 'error' || outcome === 'timeout' },
}) as unknown as ApiResponse<never>;

export const actionOk = (data: unknown = null, extra: Partial<ActionResponse<unknown>> = {}): ActionResponse<unknown> => ({
  outcome: 'ok',
  data,
  fieldErrors: [],
  correlationId: 'criteria-action',
  version: null,
  replayed: false,
  ...extra,
});

function isConcealedElement(el: Element): boolean {
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return true;
  let cur: Element | null = el;
  while (cur) {
    if (cur instanceof HTMLElement) {
      if (cur.hidden || cur.inert) return true;
      if (cur.style.display === 'none' || cur.style.visibility === 'hidden') return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function resolveIdRefText(doc: Document, raw: string | null): string {
  if (!raw) return '';
  return raw
    .trim()
    .split(/\s+/)
    .map(id => doc.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ');
}

export type SentinelCheckOptions = {
  clipboardPayloads?: readonly string[];
  exportPayloads?: readonly string[];
  ignoreInputElements?: ReadonlySet<Element>;
};

/**
 * X1 sentinel exit scanner across the entire `document.body` (including detached portals).
 * Checks visible text, accessible names/descriptions, `title`, `href`, form control values,
 * clipboard payloads, and export payloads.
 */
export function findExposedSentinels(
  sentinels: readonly string[],
  options: SentinelCheckOptions = {},
): string[] {
  const leaks: string[] = [];
  const doc = document;

  const check = (channel: string, value: string | null | undefined) => {
    if (!value) return;
    for (const sentinel of sentinels) {
      if (sentinel && value.includes(sentinel)) {
        leaks.push(`[${channel}] matched "${sentinel}" in "${value.slice(0, 140)}"`);
      }
    }
  };

  for (const el of doc.body.querySelectorAll('*')) {
    if (isConcealedElement(el)) continue;
    const tag = el.tagName.toLowerCase();

    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent?.trim();
        if (text) check(`text:${tag}`, text);
      }
    }

    check(`aria-label:${tag}`, el.getAttribute('aria-label'));
    check(`aria-description:${tag}`, el.getAttribute('aria-description'));
    check(`aria-labelledby:${tag}`, resolveIdRefText(doc, el.getAttribute('aria-labelledby')));
    check(`aria-describedby:${tag}`, resolveIdRefText(doc, el.getAttribute('aria-describedby')));
    check(`title:${tag}`, el.getAttribute('title'));
    check(`href:${tag}`, el.getAttribute('href'));
    check(`alt:${tag}`, el.getAttribute('alt'));
    check(`placeholder:${tag}`, el.getAttribute('placeholder'));

    if (!options.ignoreInputElements?.has(el)) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        check(`value:${tag}`, el.value);
      } else if (el instanceof HTMLSelectElement) {
        check(`value:${tag}`, el.value);
        check(`selectedText:${tag}`, el.selectedOptions[0]?.textContent);
      }
    }
  }

  for (const payload of options.clipboardPayloads ?? []) {
    check('clipboard', payload);
  }
  for (const payload of options.exportPayloads ?? []) {
    check('export', payload);
  }

  return leaks;
}

export function assertNoExposedSentinels(
  sentinels: readonly string[],
  options: SentinelCheckOptions = {},
): void {
  expect(findExposedSentinels(sentinels, options)).toEqual([]);
}

/**
 * Checks raw DOM (including hidden/inert subtrees) in `document.body` for retained sentinels.
 * Used when a read is `lost`, `blocked` (failure), or `gateClosed` (B3, X2, X3).
 */
export function findRawDomSentinels(sentinels: readonly string[]): string[] {
  const html = document.body.innerHTML;
  const text = document.body.textContent ?? '';
  const leaks: string[] = [];
  for (const sentinel of sentinels) {
    if (!sentinel) continue;
    if (text.includes(sentinel)) leaks.push(`[raw-text] retained "${sentinel}"`);
    else if (html.includes(sentinel)) leaks.push(`[raw-html] retained "${sentinel}"`);
  }
  return leaks;
}

export function assertNoRawDomSentinels(sentinels: readonly string[]): void {
  expect(findRawDomSentinels(sentinels)).toEqual([]);
}
