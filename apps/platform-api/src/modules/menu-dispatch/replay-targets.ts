import type { ReplayTarget, ReplayVisibility } from './types.js';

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
