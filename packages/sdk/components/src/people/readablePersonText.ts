import { personFallbackLabel } from '@ap/contracts';

/** At the display boundary, discard a directory field that echoes the person's id or is a bare UUID. */
export function readablePersonText(value: string, id: string): string {
  return personFallbackLabel({ id, displayName: value, unavailableText: '' });
}
