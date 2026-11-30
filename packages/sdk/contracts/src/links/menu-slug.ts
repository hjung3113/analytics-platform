/** The canonical route segment derived from a menu ID (ADR-0093). */
export const menuSlug = (id: string): string => id.replace(/:/g, '-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
