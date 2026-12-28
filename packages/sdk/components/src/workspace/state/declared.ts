import { isRecord } from '@ap/contracts';
import { isEdge } from './migrate';
import { sameStored, sameValue } from './sameState';
import type { Command, WorkspaceSpec, WorkspaceState } from './types';

// «기본 배치» in a workspace with steps (#4748). One arrangement serves every step, so the declared rows of the step it is pressed at would open the other
// steps with those rows. The record therefore keeps the height mode without rows, which every v2 reader opens as the arrangement the step declares.

/** The edges panels were collapsed at, which outlive a reset. */
export function rememberedEdges(panels: WorkspaceState['panels']): Pick<WorkspaceState, 'panels'> {
  const edges = Object.entries(panels ?? {}).flatMap(([panelId, { edge }]) => edge ? [[panelId, { place: { at: 'free' as const }, edge }] as const] : []);
  return edges.length ? { panels: Object.fromEntries(edges) } : {};
}

/** What is stored of `state`: without rows, and with the preset the reset was made with, while every step stands as declared. */
export function recordOf({ declared, ...state }: WorkspaceState): object {
  if (declared === undefined) return state;
  const { version, layout: { mode }, shell, maximized } = state;
  return { version, preset: declared, layout: { mode }, ...rememberedEdges(state.panels), ...(shell ? { shell } : {}), ...(maximized ? { maximized } : {}) };
}
/** Whether both leave the same to store. Two that stand as declared can show different rows, each those of its step. */
export const sameRecord = (left: WorkspaceState, right: WorkspaceState): boolean =>
  left.declared !== undefined && right.declared !== undefined ? sameValue(recordOf(left), recordOf(right)) : sameStored(left, right);

export type DeclaredRecord = Record<string, unknown> & { preset: string; layout: { mode: unknown } };
const KEYS = new Set(['version', 'preset', 'layout', 'panels', 'shell', 'maximized']);
/** Whether `input` is what `recordOf` writes for a reset. One that lost its rows but still puts a panel away is repaired as any other. */
export const isDeclaredRecord = (input: unknown): input is DeclaredRecord =>
  isRecord(input) && Object.keys(input).every(key => KEYS.has(key)) && typeof input.preset === 'string' && isRecord(input.layout) && Object.keys(input.layout).join() === 'mode' && (input.layout.mode === 'fit' || input.layout.mode === 'stack')
  && (input.panels === undefined || (isRecord(input.panels) && Object.values(input.panels).every(intent =>
    isRecord(intent) && Object.keys(intent).length === 2 && isEdge(intent.edge) && isRecord(intent.place) && intent.place.at === 'free')));

export function arrangedOnly({ declared: _declared, ...state }: WorkspaceState): WorkspaceState { return state; }

/**
 * `next`, made of `state` by `command`: with steps, a reset gives every one of them its declaration, and the first change after it ends that.
 * A panel that is deleted is no such change: the menu declares the steps without it.
 */
export function withDeclared(state: WorkspaceState, next: WorkspaceState, command: Command, spec: WorkspaceSpec): WorkspaceState {
  if (command.type === 'reset') return spec.awayIds ? next.declared === next.preset ? next : { ...next, declared: next.preset } : next.declared === undefined ? next : arrangedOnly(next);
  if (next.declared === undefined || command.type === 'stage' || command.type === 'measure' || command.type === 'constraints' || command.type === 'restoreRows' || command.type === 'delete'
    || sameStored(state, next)) return next;
  return arrangedOnly(next);
}
