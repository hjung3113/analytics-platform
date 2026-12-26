/**
 * The id check of the bridge, from the SDK: any version, either case, the whole string. Use it wherever a value is only tested.
 */
export { isUuid } from '@ap/contracts';

/** `isUuid` as a RegExp, for route tables (`detailPath.pattern`) and consumers that take one. No `g` flag, so `test` keeps no state. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
