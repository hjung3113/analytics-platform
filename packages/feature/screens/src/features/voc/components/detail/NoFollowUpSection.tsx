import { VOC_NO_FOLLOW_UP as copy } from '../../../../lib/copy/voc';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import type { VocFollowUpState } from '@ap/feature-shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Textarea,
  personFallbackLabel,
  useFormSurface,
} from '@ap/ui';
import { useVocNoFollowUpController } from './useVocNoFollowUpController';

type NoFollowUpActor = { display_name?: string | null; email?: string | null };

function resolveNoFollowUpActor(
  actorId: string,
  {
    actorNames,
    actorsById,
    actorDirectoryState,
  }: {
    actorNames: ReadonlyMap<string, string>;
    actorsById?: ReadonlyMap<string, NoFollowUpActor> | undefined;
    actorDirectoryState?: ActorDirectoryState | undefined;
  },
): string {
  switch (actorDirectoryState) {
    case 'failed':
      return personFallbackLabel({ id: actorId });
    case 'pending':
      return personFallbackLabel({ id: actorId, displayName: actorNames.get(actorId), pending: true });
    case 'ready':
    case undefined: {
      const directoryActor = actorsById?.get(actorId);
      const carriedName = personFallbackLabel({
        id: actorId,
        displayName: actorNames.get(actorId),
        unavailableText: '',
      });
      return personFallbackLabel({
        id: actorId,
        displayName: carriedName || directoryActor?.display_name,
        email: directoryActor?.email,
      });
    }
  }
}

export function NoFollowUpSection({
  vocId,
  state,
  canTriage,
  actorNames,
  actorsById,
  actorDirectoryState,
}: {
  vocId: string;
  state: VocFollowUpState | undefined;
  canTriage: boolean;
  actorNames: Map<string, string>;
  actorsById?: ReadonlyMap<string, NoFollowUpActor> | undefined;
  actorDirectoryState?: ActorDirectoryState | undefined;
}) {
  const controller = useVocNoFollowUpController(vocId);
  const dialogOpen = Boolean(state && canTriage && state.can_record && controller.draft !== null);
  const surface = useFormSurface({
    values: { reason: controller.draft?.reason ?? '' },
    dirty: dialogOpen && (controller.draft?.reason.trim().length ?? 0) > 0,
    active: dialogOpen,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onClose: controller.cancel,
    onRouteDiscard: controller.cancel,
  });
  if (!state || (!state.decision && !(canTriage && state.can_record))) return null;
  return (
    <section className="flex flex-col gap-2 py-3" aria-label={copy.current}>
      {state.decision && (
        <>
          <h3 className="text-sm font-medium">{copy.current}</h3>
          <p className="whitespace-pre-wrap text-sm">{state.decision.reason}</p>
          <p className="text-xs text-text-secondary">
            <span>
              {resolveNoFollowUpActor(state.decision.actor_id, {
                actorNames,
                actorsById,
                actorDirectoryState,
              })}
            </span>
            {' · '}
            <FeatureTimestamp at={state.decision.decided_at} notation="summary" />
          </p>
        </>
      )}
      {canTriage && state.can_record && (
        <Button variant="secondary" size="sm" onClick={controller.open}>
          {copy.record}
        </Button>
      )}
      {canTriage && state.can_withdraw && (
        <Button
          variant="secondary"
          size="sm"
          disabled={controller.pending}
          onClick={() => void controller.submit('withdraw')}
        >
          {copy.withdraw}
        </Button>
      )}
      {controller.error && (
        <p role="alert" className="text-sm text-text-danger">
          {copy.error}
        </p>
      )}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) surface.requestExit();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy.record}</DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>
          <label htmlFor="voc-no-follow-up-reason">{copy.reason}</label>
          <Textarea
            id="voc-no-follow-up-reason"
            required
            maxLength={2000}
            value={controller.draft?.reason ?? ''}
            disabled={controller.pending}
            aria-invalid={!!controller.draft?.reason && !controller.draft.reason.trim()}
            onChange={(e) => controller.changeReason(e.target.value)}
          />
          {controller.error && (
            <p role="alert" className="text-sm text-text-danger">
              {copy.error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => surface.requestExit()}
            >
              {copy.cancel}
            </Button>
            <Button
              variant="primary"
              data-testid="voc-no-follow-up-submit"
              disabled={
                controller.pending ||
                !controller.draft?.reason.trim() ||
                controller.draft.reason.length > 2000
              }
              onClick={() => {
                void controller.submit('record').then((ok) => {
                  if (ok) surface.markSaved();
                });
              }}
            >
              {copy.submit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {surface.confirmation}
    </section>
  );
}
