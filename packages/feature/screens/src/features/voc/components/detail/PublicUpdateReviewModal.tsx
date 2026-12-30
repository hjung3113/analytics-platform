import { fromConfirmed } from '../../../../lib/query/use-read';
import {
  usePublicUpdateReviewCandidates,
  useResolvePublicUpdateReviewCandidate,
} from '../../hooks/usePublicUpdateReviewCandidates';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { REPORTER_STATUS_LABELS } from '../../../../lib/copy/reporter-status-labels';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useHostSeam } from '../../../../lib/host/host-seam';
import type { ReporterFacingStatusEnum, VocDetailEnvelope } from '@ap/feature-shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  useFormSurface,
} from '@ap/ui';
import { useEffect, useState } from 'react';

const STATUSES: ReporterFacingStatusEnum[] = [
  'received',
  'reviewing',
  'assigned',
  'progress',
  'prep',
  'resolved',
  'reopened',
  'closed',
];

const NO_STATUS = '__none__';

export function PublicUpdateReviewModal({
  voc,
  open,
  onOpenChange,
}: {
  voc: VocDetailEnvelope;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const candidates = usePublicUpdateReviewCandidates(voc.id, open);
  const resolve = useResolvePublicUpdateReviewCandidate(voc.id);
  const { notifyError, notifySuccess } = useHostSeam();
  const [candidateId, setCandidateId] = useState('');
  const [status, setStatus] = useState<ReporterFacingStatusEnum | ''>('');
  const [message, setMessage] = useState('');
  const [dismissalReason, setDismissalReason] = useState('');
  const reviewCandidates = candidates.data?.items ?? [];

  const target = fromConfirmed({ candidates }, ({ candidates: confirmed }) =>
    confirmed.items.find((item) => item.id === candidateId)?.id);

  const resetForm = () => {
    setCandidateId('');
    setStatus('');
    setMessage('');
    setDismissalReason('');
  };

  const items = candidates.data?.items;
  const chosenIsListed = open && items?.some((item) => item.id === candidateId) === true;
  // The draft belongs to this opening and the chosen candidate. A re-read that still lists the candidate keeps it.
  useEffect(() => {
    if (chosenIsListed) return;
    setCandidateId(open ? (items?.[0]?.id ?? '') : '');
    setStatus('');
    setMessage('');
    setDismissalReason('');
  }, [open, items, chosenIsListed]);

  const close = () => {
    if (!resolve.isPending) {
      resetForm();
      onOpenChange(false);
    }
  };
  const dirty =
    open &&
    (message.trim().length > 0 || dismissalReason.trim().length > 0 || status !== '');
  const surface = useFormSurface({
    values: { candidateId, status, message, dismissalReason },
    dirty,
    active: open,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onClose: close,
    onRouteDiscard: close,
  });
  const apply = () => {
    if (!target || !status || !message.trim()) return;
    resolve.mutate(
      {
        target,
        body: { action: 'apply', public_update: {
          skip_public_update: false,
          body_rich_content: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: message.trim() }] }],
          },
          next_reporter_facing_status: status,
        } },
      },
      {
        onSuccess: () => {
          surface.markSaved();
          notifySuccess('담당자 답변 검토를 적용했습니다.');
          resetForm();
          onOpenChange(false);
        },
        onError: (error) => notifyError(mapUnknownError(error).message),
      },
    );
  };
  const dismiss = () => {
    if (!target || !dismissalReason.trim()) return;
    resolve.mutate(
      { target, body: { action: 'dismiss', dismissal_reason: dismissalReason.trim() } },
      {
        onSuccess: () => {
          surface.markSaved();
          notifySuccess('검토 후보를 해제했습니다.');
          resetForm();
          onOpenChange(false);
        },
        onError: (error) => notifyError(mapUnknownError(error).message),
      },
    );
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            if (!resolve.isPending) surface.requestExit();
          } else {
            onOpenChange(true);
          }
        }}
      >
      <DialogContent data-testid="public-update-review-modal">
        <DialogHeader>
          <DialogTitle>담당자 답변 리뷰</DialogTitle>
          <DialogDescription>
            Task 상태를 자동 반영하지 않습니다. 공개 상태를 직접 선택하세요.
          </DialogDescription>
        </DialogHeader>
        {candidates.isLoading ? (
          <p className="text-sm text-text-muted">후보를 불러오는 중…</p>
        ) : candidates.isError ? (
          <div className="grid gap-2" role="alert">
            <p className="text-sm text-text-danger">후보 목록을 불러오지 못했습니다.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void candidates.refetch();
              }}
            >
              다시 시도
            </Button>
          </div>
        ) : reviewCandidates.length === 0 ? (
          <p className="text-sm text-text-muted">검토할 후보가 없습니다.</p>
        ) : (
          <fieldset disabled={resolve.isPending} className="grid min-w-0 gap-3">
            <div className="text-sm">
              <label htmlFor="public-update-candidate">후보</label>
              <Select value={candidateId} onValueChange={setCandidateId}>
                <SelectTrigger
                  id="public-update-candidate"
                  aria-label="후보"
                  className="mt-1 w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {reviewCandidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      배포된 Task 후보 · <FeatureTimestamp at={candidate.created_at} notation="list" />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <FormField id="public-update-review-message" label="담당자 답변">
              {(control) => (
                <Textarea
                  {...control}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              )}
            </FormField>
            <div className="text-sm">
              <label htmlFor="public-update-reporter-status">{GLOSSARY.reporterFacingStatus}</label>
              <Select
                value={status || NO_STATUS}
                onValueChange={(value) =>
                  setStatus(value === NO_STATUS ? '' : (value as ReporterFacingStatusEnum))
                }
              >
                <SelectTrigger
                  id="public-update-reporter-status"
                  aria-label={GLOSSARY.reporterFacingStatus}
                  className="mt-1 w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_STATUS}>상태 선택</SelectItem>
                  {STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {REPORTER_STATUS_LABELS[value]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <FormField id="public-update-review-dismissal-reason" label={GLOSSARY.dismissReason}>
              {(control) => (
                <Input
                  {...control}
                  value={dismissalReason}
                  onChange={(e) => setDismissalReason(e.target.value)}
                />
              )}
            </FormField>
          </fieldset>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={dismiss}
            disabled={!target || !dismissalReason.trim() || resolve.isPending}
          >
            {GLOSSARY.dismiss}
          </Button>
          <Button
            onClick={apply}
            disabled={!target || !status || !message.trim() || resolve.isPending}
          >
            {GLOSSARY.applyPublicUpdate}
          </Button>
          <Button variant="secondary" onClick={() => { if (!resolve.isPending) surface.requestExit(); }} disabled={resolve.isPending}>
            {GLOSSARY.cancel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {surface.confirmation}
    </>
  );
}
