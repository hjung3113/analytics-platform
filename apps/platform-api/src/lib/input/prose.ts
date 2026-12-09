import { z } from 'zod';

import { cleanText } from '../secret-text.js';

// Same normalisation as opinion-input: title is one line; prose keeps LF and TAB.
function clean(value: string, oneLine: boolean): string {
  return [...value].filter((c) => {
    const n = c.codePointAt(0) ?? 0;
    return !(n < 32 || (n >= 127 && n <= 159)) || (!oneLine && (n === 9 || n === 10));
  }).join('').trim();
}
export function prose(max: number, required: boolean, oneLine = false) {
  return z.string().transform((raw, ctx) => {
    const { text: value, secret } = cleanText(raw, (s) => clean(s, oneLine));
    if (secret) ctx.addIssue({ code: 'custom', message: 'secret_detected' });
    if ([...value].length > max) ctx.addIssue({ code: 'custom', message: 'too_long' });
    if (required && value.length === 0) ctx.addIssue({ code: 'custom', message: 'required' });
    return value;
  });
}
