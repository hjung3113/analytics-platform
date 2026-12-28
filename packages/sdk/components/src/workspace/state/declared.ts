import { isRecord } from '@ap/contracts';
import { sameStored } from './sameState';
import type { Command, WorkspaceSpec, WorkspaceState } from './types';

// «기본 배치» in a workspace with steps (#4748). One arrangement serves every step, so the declared rows of the step it is pressed at would open the other
// steps with those rows. The record therefore keeps the height mode without rows, which every v2 reader opens as the arrangement the step declares.

/** The edges panels were collapsed at, which outlive a reset. */
export function rememberedEdges(panels: WorkspaceState['panels']): Pick<WorkspaceState, 'panels'> {
  const edges = Object.entries(panels ?? {}).flatMap(([panelId, { edge }]) => edge ? [[panelId, { place: { at: 'free' as const }, edge }] as const] : []);
  return edges.length ? { panels: Object.fromEntries(edges) } : {};
}

/** What is stored of `state`: without rows while every step stands as declared. */
export function recordOf({ declared, ...state }: WorkspaceState): object {
  if (!declared) return state;
  const { version, preset, layout: { mode }, shell, maximized } = state;
  return { version, preset, layout: { mode }, ...rememberedEdges(state.panels), ...(shell ? { shell } : {}), ...(maximized ? { maximized } : {}) };
}

export type DeclaredRecord = Record<string, unknown> & { layout: Record<string, unknown> };
/** Whether a stored record leaves the arrangement to the declaration of the step that opens it. */
export const isDeclaredRecord = (input: unknown): input is DeclaredRecord =>
  isRecord(input) && isRecord(input.layout) && !Object.hasOwn(input.layout, 'root') && !Object.hasOwn(input.layout, 'rows');

/** `next`, made of `state` by `command`: a reset gives every step its declaration, and the first change after it ends that. */
export function withDeclared(state: WorkspaceState, next: WorkspaceState, command: Command, spec: WorkspaceSpec): WorkspaceState {
  if (command.type === 'reset') return next.declared || !(spec.awayIds || state.declared) ? next : { ...next, declared: true };
  if (!next.declared || command.type === 'stage' || command.type === 'measure' || command.type === 'constraints' || command.type === 'restoreRows'
    || sameStored(state, next)) return next;
  const { declared: _declared, ...changed } = next;
  return changed;
}
