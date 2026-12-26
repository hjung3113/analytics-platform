import { Button, Callout, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ap/ui';
import { TriangleAlert } from 'lucide-react';
import { useId, useRef, type ReactNode } from 'react';
import { vocModeLabel, type VocMode } from './useVocPermissions';

export type VocBulkSystem = { id: string; name: string; mode: VocMode; people: number; draft: boolean };
type Props = {
  mode: VocMode;
  /** The selected systems with their saved settings as they stand now. */
  systems: readonly VocBulkSystem[];
  hiddenCount: number;
  /** The settings are being saved or are unknown. */
  blocked: boolean;
  onAnswer: (approvedIds: readonly string[] | false) => void;
};

const NAMES_SHOWN = 3;
/** A few names in the line; the full list opens in place and scrolls. */
function Names({ systems, before, children }: { systems: readonly VocBulkSystem[]; before?: string; children?: ReactNode }) {
  const names = systems.map(system => system.name);
  if (names.length <= NAMES_SHOWN) return <>{before}{names.join(', ')}{children}</>;
  return <details>
    <summary className="cursor-pointer">{before}{names.slice(0, NAMES_SHOWN).join(', ')} 외 {names.length - NAMES_SHOWN}개{children}</summary>
    <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5">{systems.map(system => <li key={system.id}>{system.name}</li>)}</ul>
  </details>;
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return <><dt className="whitespace-nowrap text-text-secondary">{term}</dt><dd>{children}</dd></>;
}

/** The one question before a bulk change of the VOC creation mode: what changes, what stays, and who can register afterwards. */
export function VocBulkConfirm({ mode, systems, hiddenCount, blocked, onAnswer }: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const changing = systems.filter(system => system.mode !== mode);
  const same = systems.filter(system => system.mode === mode);
  const drafts = changing.filter(system => system.draft);
  const noDirectPeople = mode === 'restricted' ? changing.filter(system => system.people === 0) : [];
  return <Dialog open onOpenChange={open => { if (!open) onAnswer(false); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto break-keep wrap-anywhere" onOpenAutoFocus={event => { event.preventDefault(); cancel.current?.focus(); }}>
      <DialogHeader>
        <DialogTitle>VOC 등록을 «{vocModeLabel(mode)}»{mode === 'open' ? '로' : '으로'} 변경</DialogTitle>
        <DialogDescription>{systems.length}개 선택{hiddenCount > 0 && ` · 필터로 숨겨진 ${hiddenCount}개 포함`}</DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        {changing.length > 0 && <Fact term={`변경 ${changing.length}개`}><Names systems={changing} /></Fact>}
        {same.length > 0 && <Fact term={`이미 같은 설정 ${same.length}개`}><Names systems={same} /></Fact>}
        <Fact term="지정한 사람">그대로 유지</Fact>
        {drafts.length > 0 && <Fact term={`미저장 초안 ${drafts.length}개`}><Names systems={drafts}>: 저장된 설정에서 바꿉니다. 초안에 적은 내용은 적용하지 않고 남겨 둡니다.</Names></Fact>}
      </dl>
      {noDirectPeople.length > 0 && <Callout tone="amber" icon={<TriangleAlert className="size-4" aria-hidden />}>
        <Names systems={noDirectPeople} before={`${noDirectPeople.length}개는 직접 지정한 사람이 없음: `} />
        <p className="mt-1 text-xs">Admin은 별도 지정 없이 등록할 수 있습니다. 전체 부여·명시적 거부는 별도로 적용됩니다.</p>
      </Callout>}
      {changing.length === 0 && <p id={reasonId} className="text-sm text-text-secondary">선택한 시스템이 이미 같은 설정입니다. 변경할 시스템이 없습니다.</p>}
      <DialogFooter>
        <Button ref={cancel} variant="secondary" onClick={() => onAnswer(false)}>취소</Button>
        <Button disabled={blocked || changing.length === 0} aria-describedby={changing.length === 0 ? reasonId : undefined} onClick={() => onAnswer(changing.map(system => system.id))}>{changing.length}개 시스템에 적용</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
