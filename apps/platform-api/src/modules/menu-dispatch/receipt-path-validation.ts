/** Dispatcher-internal receipt checks: every string path of a recorded or replayed `ok` answer must be declared. Not a module surface. */
import type { ReceiptPaths } from './types.js';

// Receipt versions also use UUID:ordinal (for example a Top View link version).
const uuid = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::[0-9]+)?$/i;

export function isReceiptPathKey(key: string): boolean {
  return key.length > 0 && !/[.[\]]/.test(key);
}

export function receiptProblems(paths: ReceiptPaths, data: unknown, version: string | null): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();

  function walk(value: unknown, path: string): void {
    if (typeof value === 'string') {
      const id = uuid.exec(value)?.[1];
      if (id) ids.add(id);
      if (paths.targets?.includes(path) || Object.hasOwn(paths.metadata ?? {}, path)) return;
      if (!paths.fixed?.includes(path) || id) {
        const separator = path && !path.startsWith('[]') ? '.' : '';
        problems.push(`receipt${separator}${path}`);
      }
    } else if (Array.isArray(value)) {
      for (const entry of value) walk(entry, `${path}[]`);
    } else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (isReceiptPathKey(key)) walk(entry, path ? `${path}.${key}` : key);
        else {
          const separator = path && !path.startsWith('[]') ? '.' : '';
          problems.push(`receipt${separator}${path}[${JSON.stringify(key)}]`);
        }
      }
    }
  }

  walk(data, '');
  const versionId = uuid.exec(version ?? '')?.[1];
  if (versionId && !ids.has(versionId)) problems.push('version');
  return problems;
}
