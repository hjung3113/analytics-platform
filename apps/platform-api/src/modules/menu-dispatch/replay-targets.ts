import type { ReceiptPaths, ReplayTarget, ReplayVisibility } from './types.js';

export function noReplayTargets(reason: string) {
  return Object.assign((): readonly ReplayTarget[] => [], { reason });
}

/** Read an explicitly named field from an unknown stored receipt or nested request object. */
export function replayField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;
}

/** Keep declaration order and judge an object only once when both request and receipt name it. */
export function replayTargetsOf(...refs: readonly (readonly [kind: string, id: unknown])[]): ReplayTarget[] {
  const targets: ReplayTarget[] = [];
  for (const [kind, id] of refs) {
    if (typeof id === 'string' && !targets.some(target => target.kind === kind && target.id === id)) {
      targets.push({ kind, id });
    }
  }
  return targets;
}

export function replayVisibility(visible: boolean): ReplayVisibility {
  return visible ? 'visible' : 'missing';
}

export function replayList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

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
