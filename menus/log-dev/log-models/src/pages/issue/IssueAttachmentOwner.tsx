import { useFileLinkQueue } from '@ap/components';
import { useMenuAction, usePlatform } from '@ap/kernel';
import { createContext, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ISSUE_CONTRIBUTE, validationIssueAttachFiles } from '../../endpoints';

export type IssueLinkAdmission = 'send' | 'wait' | 'discard';
type IssueAttachmentBinding = {
  issueId: string;
  link: ReturnType<typeof useFileLinkQueue>;
  generation: number;
  canPickFile(): boolean;
  publish(decision: IssueLinkAdmission): void;
};

export const IssueAttachmentContext = createContext<IssueAttachmentBinding | null | undefined>(undefined);

export function IssueAttachmentOwner({ issueId, admitRound, children }: {
  issueId: string;
  admitRound?: (() => IssueLinkAdmission) | undefined;
  children: ReactNode;
}) {
  const { can } = usePlatform();
  const [binding, setBinding] = useState<IssueAttachmentBinding | null>(null);
  const ownsLink = !!issueId && can(ISSUE_CONTRIBUTE);
  return <>
    {ownsLink && <IssueLinkSlot key={issueId} issueId={issueId} admitRound={admitRound} bind={setBinding} />}
    <IssueAttachmentContext.Provider value={ownsLink && binding?.issueId === issueId ? binding : null}>
      {children}
    </IssueAttachmentContext.Provider>
  </>;
}

// Key the queue and Kernel action together while leaving the measured presentation in place.
function IssueLinkSlot({ issueId, admitRound, bind }: {
  issueId: string;
  admitRound: (() => IssueLinkAdmission) | undefined;
  bind(binding: IssueAttachmentBinding | null): void;
}) {
  const { pending, run } = useMenuAction(validationIssueAttachFiles);
  const [admission, setAdmission] = useState<{ decision: IssueLinkAdmission; generation: number }>(
    () => ({ decision: 'wait', generation: 0 }),
  );
  const committed = useRef(admission);
  const publish = useCallback((decision: IssueLinkAdmission) => {
    const previous = committed.current;
    if (previous.decision === decision) return;
    // Expire captured callbacks even if a later read proves this same Issue again.
    const next = { decision, generation: previous.generation + (decision === 'discard' ? 1 : 0) };
    committed.current = next;
    setAdmission(next);
  }, []);

  const { generation } = admission;
  const admitLink = useCallback(() => {
    const live = committed.current;
    if (live.generation !== generation || live.decision === 'discard') return 'discard';
    return live.decision === 'send' ? admitRound?.() ?? 'send' : live.decision;
  }, [admitRound, generation]);
  const canPickFile = useCallback(() => admitLink() === 'send', [admitLink]);
  const linkFile = useCallback((id: string) => run({ issueId, attachmentIds: [id] }), [issueId, run]);
  const link = useFileLinkQueue({ linkFile, linkPending: pending, admitLink });
  useLayoutEffect(() => { bind({ issueId, generation, canPickFile, link, publish }); }, [bind, issueId, generation, canPickFile, link, publish]);
  useLayoutEffect(() => () => bind(null), [bind]);
  return null;
}
