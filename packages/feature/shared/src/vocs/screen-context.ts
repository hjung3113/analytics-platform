import { z } from 'zod';

import { unsafeText } from '../core/text-safety.js';

// Bounds from what packages/sdk/shell/src/voc/vocContext.ts can really produce (#4694): at most 24 items, a 19-character
// label and a 54-character screen name today. A value has no short limit: a page value is a part of the address (one table's
// column filters alone take up to 2,400 characters), so value and path share the bound of the addresses the platform already
// stores (`SHARE_SNAPSHOT_HREF_MAX_BYTES`; runtime code here cannot import `@ap/contracts`, the test holds them equal).
// Over a bound the request is refused, never cut or dropped.
export const VOC_SCREEN_CONTEXT_MAX_ITEMS = 50;
export const VOC_SCREEN_CONTEXT_SCREEN_MAX_LENGTH = 200;
export const VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH = 100;
export const VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH = 64 * 1024;
export const VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH = VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH;
// Page values come from the address (at most 64 Ki), the other values are short labels, so real screens stay well below,
// and in 3-byte text values and address still leave room for the description under 1 MiB.
export const VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH = 2 * VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH;

const FIXED_ORIGIN = 'https://screen-context.invalid';
// Reject C0/DEL/C1 control characters (including \t, \n, \r, \0 which browsers strip before resolving URLs).
// eslint-disable-next-line no-control-regex -- explicit security check rejecting control chars in relative paths
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * An address of this app without its origin. The pathname starts with one `/` and holds no `//` or `\`, written, percent-encoded
 * or left after its dot segments are resolved, so a browser never reads another host out of it. A query value may hold them.
 */
export function isSafeVocScreenPath(path: string): boolean {
  if (path.length > VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH || path !== path.trim()) return false;
  if (CONTROL_CHAR_RE.test(path) || unsafeText(path) || path.includes('#')) return false;
  const [pathname = ''] = path.split('?');
  try {
    const resolved = new URL(path, FIXED_ORIGIN);
    return resolved.origin === FIXED_ORIGIN
      && [pathname, decodeURIComponent(pathname), resolved.pathname]
        .every((form) => form.startsWith('/') && !form.includes('//') && !form.includes('\\'));
  } catch {
    return false;
  }
}

const plainText = (min: number, max: number) =>
  z.string().min(min).max(max).refine((text) => !unsafeText(text), {
    message: 'text must not contain NUL or an unpaired surrogate',
  });

export const vocScreenContextItemSchema = z
  .object({
    label: plainText(1, VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH),
    value: plainText(0, VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH),
  })
  .strict();
export type VocScreenContextItem = z.infer<typeof vocScreenContextItemSchema>;

export const vocScreenContextPathSchema = z
  .string()
  .max(VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH)
  .refine(isSafeVocScreenPath, {
    message: 'path must be a relative path starting with a single / without origin or control characters',
  });

export const vocScreenContextSchema = z
  .object({
    screen: plainText(1, VOC_SCREEN_CONTEXT_SCREEN_MAX_LENGTH).nullable(),
    items: z
      .array(vocScreenContextItemSchema)
      .max(VOC_SCREEN_CONTEXT_MAX_ITEMS)
      .refine(
        (items) =>
          items.reduce((sum, item) => sum + item.value.length, 0) <=
          VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH,
        {
          message: `total length of item values must be at most ${VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH}`,
        },
      ),
    path: vocScreenContextPathSchema.nullable(),
  })
  .strict();
export type VocScreenContext = z.infer<typeof vocScreenContextSchema>;
