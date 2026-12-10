import type { FieldError } from '@ap/contracts';

const DELETE_REASON_MAX = 500;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@.]+/u;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const fold = (text: string) => text.normalize('NFC').toLowerCase();

export const scrubFileDeleteReason = (text: string) => text.replace(/[\x01-\x08\x0B-\x1F\x7F-\x9F]/gu, '').trim();

export function mockFileDeleteReasonErrors(value: unknown): FieldError[] {
  const errors: FieldError[] = [];
  const field = (code: string) => ({ path: ['reason'], code });
  if (typeof value !== 'string' || value.includes('\0') || LONE_SURROGATE.test(value)) return [field('malformed')];
  const reason = scrubFileDeleteReason(value);
  if (reason === '') errors.push(field('required'));
  if ([...reason].length > DELETE_REASON_MAX) errors.push(field('too_long'));
  if (EMAIL.test(reason)) errors.push(field('contains_email'));
  return errors;
}

export function mockReasonNamesFile(value: string, fileName: string): boolean {
  const reason = fold(value);
  const name = fold(fileName);
  const dot = name.lastIndexOf('.');
  return [name, dot > 0 ? name.slice(0, dot) : name].some(part => [...part].length >= 2 && reason.includes(part));
}
