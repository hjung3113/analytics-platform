import { isUuid, personFallbackLabel } from '@ap/contracts';

/** At the display boundary, discard a generic entity field that echoes the option's own id. */
export function readableEntityText(value: string, id: string): string {
  const text = value.trim();
  const key = id.trim();
  const echoesId = isUuid(key) ? text.toLowerCase() === key.toLowerCase() : text === key;
  return echoesId ? '' : text;
}

/** At the display boundary, discard a directory field that echoes the person's id or is a bare UUID. */
export function readablePersonText(value: string, id: string): string {
  return personFallbackLabel({ id, displayName: value, unavailableText: '' });
}
