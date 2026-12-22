// `logExplorer.evidenceHandoff` (#1474 X-h, design log-explorer §5.2): hands body-free evidence locations of the caller's own
// investigation to a validation Round or a knowledge draft. Right: `explorer.handoff` (workspace-scoped, menu permission
// `explorer:handoff`) plus the receiver's own capability, which the receiver judges again. The explorer never writes receiver
// tables: it calls the receiver's barrel service inside this action's transaction, so any refusal (a `MenuActionInvalidError`
// from the receiver, a Source refusal here) rolls everything back: the investigation is unchanged and no audit row exists.
//
// Source half of the `unresolved` judgment is the explorer's (receivers do not know the Source): per ref one guarded
// `getWindow(before 0, after 0)`. `ok` = resolved, `source_absent` = unresolved; anything else (denied, unsupported, error, timeout,
// no port configured) refuses `['refs'] source_unavailable` — an unknown state is never stored as «원본 없음». The window body is
// discarded at once: nothing from it is stored, returned or audited. Pointers only.

import type { SourceSampleSet } from '@ap/contract-schemas';
import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import type { Tx } from '../../db/tx.js';
import { viewerOf } from '../log-knowledge/index.js';
import { createAuditService } from '../core/audit/audit-service.js';
import {
  type UntypedActionHandlerResult,
  type FieldError,
  type MenuActionDeclaration,
  MenuActionInvalidError,
} from '../menu-dispatch/types.js';
import { applyAdminModuleBypass } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import { LOG_EXPLORER_AUDIT_EVENTS } from './audit-events.js';
import type { HandoffDeps, InvestigationDeps } from './deps.js';
import { addEvidence, type EvidenceRef, storedEvidence } from './domain/evidence.js';
import {
  type HandoffInput,
  hashMismatchOf,
  parseHandoff,
  selectStoredRefs,
} from './domain/handoff.js';
import { EXPLORER_INVESTIGATE_PERMISSION } from './investigation-actions.js';
import { type InvestigationRow, patchInvestigation } from './repositories/investigation-write.js';

export const EXPLORER_HANDOFF_PERMISSION = 'explorer.handoff';
export const EXPLORER_HANDOFF_MENU_PERMISSION = 'explorer:handoff';
export const EXPLORER_HANDOFF_INPUT_KEYS = ['id', 'refs', 'target', 'add'] as const;

export { HANDOFF_SOURCE_TOTAL_MS } from './handoff-source.js';
import { resolveHandoffRefs } from './handoff-source.js';

const invalid = (...errors: FieldError[]) => new MenuActionInvalidError(errors);

type SampleLike = SourceSampleSet;

/** What the investigation actions share with the handoff: the locked-own-row helpers and the declaration base. */
export interface HandoffShared {
  base: (id: string, inputKeys: readonly string[], permission: string) => MenuActionDeclaration['spec'];
  currentVersion: (tx: Tx, actor: PlatformActor, input: Record<string, unknown>) => Promise<string | null>;
  open: (tx: Tx, actor: PlatformActor, id: string) => Promise<InvestigationRow>;
}

export function evidenceHandoffAction(deps: InvestigationDeps, handoff: HandoffDeps, shared: HandoffShared): MenuActionDeclaration {
  const audit = createAuditService(LOG_EXPLORER_AUDIT_EVENTS);

  const sampleSetOf = async (tx: Tx, row: InvestigationRow, actor: PlatformActor): Promise<SampleLike> => {
    const set =
      row.origin === 'round' && row.roundId !== null
        ? await deps.lifecycleRead.getRoundSampleSet(tx, row.workspaceId, row.roundId, viewerOf(actor))
        : (row.sampleSet as SampleLike | null);
    if (!set) throw invalid({ path: ['roundId'], code: 'not_found' });
    return set;
  };

  const holdsHandoff = async (actor: PlatformActor, tx: Tx) =>
    applyAdminModuleBypass(
      actor.role_level,
      EXPLORER_HANDOFF_PERMISSION,
      await deps.checkService.checkCapability(actor, EXPLORER_HANDOFF_PERMISSION, { workspace_id: actor.workspace_id }, { tx }),
    ).allow;
  const holdsInvestigate = async (actor: PlatformActor, tx: Tx) =>
    applyAdminModuleBypass(
      actor.role_level,
      EXPLORER_INVESTIGATE_PERMISSION,
      await deps.checkService.checkCapability(actor, EXPLORER_INVESTIGATE_PERMISSION, { workspace_id: actor.workspace_id }, { tx }),
    ).allow;
  const needsInvestigate = (input: Record<string, unknown> | undefined) => input?.add !== undefined;
  /** The selected receiver's own right, read from the raw input without throwing; an unknown or missing kind is `undefined`. */
  const holdsReceiver = async (actor: PlatformActor, tx: Tx, input: Record<string, unknown> | undefined) => {
    const target: unknown = input?.target;
    const kind = typeof target === 'object' && target !== null ? (target as { kind?: unknown }).kind : undefined;
    if (kind === 'round') return handoff.roundIntake.canAttach(tx, actor);
    if (kind === 'knowledgeDraft') return handoff.draftIntake.canIntake(tx, actor);
    return undefined;
  };

  return {
    receiptPaths: { targets: ['targetId'], fixed: ['draftVersion', 'targetKind'] },
    replayTargets(input, receipt) {
      const target = input.target;
      const owner = replayField(target, 'owner');
      const receiptKind = replayField(receipt, 'targetKind');
      return replayTargetsOf(
        ['explorer.investigation', input.id],
        ['explorer.round', replayField(target, 'roundId')],
        ['knowledge.model', replayField(owner, 'modelId')],
        ['knowledge.software', replayField(owner, 'softwareId')],
        ['explorer.draft', replayField(target, 'draftId')],
        ['explorer.round', receiptKind === 'round' ? replayField(receipt, 'targetId') : undefined],
        ['explorer.draft', receiptKind === 'knowledgeDraft' ? replayField(receipt, 'targetId') : undefined],
      );
    },
    spec: shared.base('evidenceHandoff', EXPLORER_HANDOFF_INPUT_KEYS, EXPLORER_HANDOFF_MENU_PERMISSION),
    // Judged before an idempotency replay too, so `explorer.investigate` (when `add` is sent) and the receiver's right are
    // part of it: read from the raw input without throwing (an unknown or missing kind adds nothing; `validate` refuses it later).
    authorize: async (actor, tx, input) => {
      if (!(await holdsHandoff(actor, tx))) return false;
      if (needsInvestigate(input) && !(await holdsInvestigate(actor, tx))) return false;
      return (await holdsReceiver(actor, tx, input)) ?? true;
    },
    // At commit (#3431) the rights answer as they do inside `handle`: explorer rights lost are `forbidden`, the receiver's
    // right lost is the receiver's refusal `target/forbidden`.
    authorizeAtCommit: async (actor, tx, input) => {
      if (!(await holdsHandoff(actor, tx))) return false;
      if (needsInvestigate(input) && !(await holdsInvestigate(actor, tx))) return false;
      if ((await holdsReceiver(actor, tx, input)) === false) throw invalid({ path: ['target'], code: 'forbidden' });
      return true;
    },
    validate: (input) => {
      const parsed = parseHandoff(input);
      return parsed.ok ? [] : parsed.errors;
    },
    currentVersion: shared.currentVersion,
    async handle(tx, actor, input): Promise<UntypedActionHandlerResult> {
      const parsed = parseHandoff(input);
      if (!parsed.ok) throw new Error('action evidenceHandoff: validate passed but parse failed');
      const request: HandoffInput = parsed.value;
      const row = await shared.open(tx, actor, request.id);

      let refs: EvidenceRef[];
      let nextEvidence: EvidenceRef[] | null = null;
      if (request.add) {
        const added = addEvidence(storedEvidence(row.evidence), request.add);
        if (!added.ok) throw invalid({ path: ['add'], code: added.code });
        nextEvidence = added.evidence;
        refs = [request.add];
      } else {
        const selected = selectStoredRefs(request.refs, storedEvidence(row.evidence));
        if (!selected.ok) throw new MenuActionInvalidError(selected.errors);
        refs = selected.value;
      }

      // The receiver's right is a plain refusal before any Source work (the receiver judges it again inside).
      const target = request.target;
      const holds = target.kind === 'round' ? await handoff.roundIntake.canAttach(tx, actor) : await handoff.draftIntake.canIntake(tx, actor);
      if (!holds) throw invalid({ path: ['target'], code: 'forbidden' });

      const sample = await sampleSetOf(tx, row, actor);
      const resolved = await resolveHandoffRefs(handoff, actor, sample.sourceOwner, refs, tx, undefined, row.origin === 'round' ? sample : undefined);
      const resolvedCount = resolved.filter(Boolean).length;
      const origin = { kind: 'log_explorer' as const, id: row.id };
      const common = { refCount: refs.length, resolvedCount, unresolvedCount: refs.length - resolvedCount };

      let data: Record<string, unknown>;
      let detail: Record<string, unknown>;
      if (target.kind === 'round') {
        const result = await handoff.roundIntake.attach(tx, actor, {
          roundId: target.roundId,
          refs: refs.map((ref, i) => ({ ...ref, sourceResolved: resolved[i] ?? false })),
          origin,
        });
        data = { targetKind: 'round', targetId: target.roundId, handedOff: result.attached, alreadyAttached: result.alreadyAttached, byStatus: result.byStatus };
        detail = {
          targetKind: 'round',
          targetId: target.roundId,
          ...common,
          attached: result.attached,
          alreadyAttached: result.alreadyAttached,
          match: result.byStatus.match,
          hashMismatch: result.byStatus.hash_mismatch,
          unresolved: result.byStatus.unresolved,
        };
      } else {
        const pointers = refs.map((ref, i) => ({
          ...ref,
          sourceResolved: resolved[i] ?? false,
          hashMismatch: hashMismatchOf(ref, sample.files),
        }));
        const hashMismatchCount = pointers.filter((p) => p.hashMismatch).length;
        const result =
          target.mode === 'create'
            ? await handoff.draftIntake.create(tx, actor, {
                owner: target.owner,
                title: target.title,
                observation: target.observation,
                refs: pointers,
                sourceOwner: sample.sourceOwner,
                origin,
              })
            : await handoff.draftIntake.append(tx, actor, {
                draftId: target.draftId,
                expectedVersion: target.draftExpectedVersion,
                refs: pointers,
                sourceOwner: sample.sourceOwner,
                origin,
              });
        data = { targetKind: 'knowledgeDraft', targetId: result.draftId, handedOff: refs.length, draftVersion: result.version };
        detail = { targetKind: 'knowledgeDraft', targetId: result.draftId, ...common, hashMismatchCount };
      }

      let version = String(row.rowVersion);
      if (nextEvidence) {
        version = String(await patchInvestigation(tx, actor.workspace_id, row.id, { evidence: nextEvidence }));
        await audit.record(tx, {
          workspace_id: actor.workspace_id,
          actor_id: actor.actor_id,
          event_type: 'explorer.evidence.added',
          subject_type: 'investigation',
          subject_id: row.id,
          summary: 'log investigation evidence added',
          detail: { evidenceCount: nextEvidence.length, noteLength: 0 },
        });
      }
      await audit.record(tx, {
        workspace_id: actor.workspace_id,
        actor_id: actor.actor_id,
        event_type: 'explorer.evidence_handed_off',
        subject_type: 'investigation',
        subject_id: row.id,
        summary: 'log investigation evidence locations handed off',
        detail,
      });
      // When `add` is absent the investigation row is unchanged and the current version is returned; with `add` the bumped version is returned.
      if (!request.add) return { data, version };
      return {
        data,
        version,
        async beforeCommit(freshActor, tx) {
          if (row.origin === 'round') {
            const currentSample = await sampleSetOf(tx, row, freshActor);
            if (currentSample.sourceOwner !== sample.sourceOwner) throw invalid({ path: ['refs'], code: 'source_unavailable' });
          }
          if (!(await handoff.sourceOwnerAccess.allows(freshActor, sample.sourceOwner, { tx }))) {
            throw invalid({ path: ['refs'], code: 'source_forbidden' });
          }
        },
      };
    },
  };
}
