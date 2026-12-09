import { isUuid } from '@ap/contracts';

/** At the display boundary, discard a directory field that echoes the person's id. */
export function readablePersonText(value: string, id: string): string {
  const text = value.trim();
  const key = id.trim();
  const echoesId = isUuid(key) ? text.toLowerCase() === key.toLowerCase() : text === key;
  return echoesId ? '' : text;
}
