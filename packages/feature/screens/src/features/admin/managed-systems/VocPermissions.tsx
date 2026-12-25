import { Button, StatusBadge } from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostNotice } from '../../../lib/host/host-seam';
import { adminSessionQuery, useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';
import { VocBulkConfirm } from './VocBulkConfirm';
import { VocPermissionEditor } from './VocPermissionEditor';
import { sameVocSetting, useVocPermissions, vocSettingLabel, type VocMode, type VocSetting } from './useVocPermissions';

export type SystemPermissionRow = { key: string; id: string; name: string; kind: string; platform: boolean; archived: boolean };

/** The host's row with what the saved settings say about it. */
export type SystemVocRow<R extends SystemPermissionRow = SystemPermissionRow> = R & {
  /** The saved mode; null while it is unknown. */
  mode: VocMode | null;
  /** «모두», «지정 N명» or «확인 필요»: `voc` as text. */
  vocText: string;
  /** Sort value: unknown, everyone, then by the number of chosen people. */
  vocRank: number;
  /** The cell: setting, who can register, and an unsaved draft. */
  voc: ReactNode;
  /** Why a bulk change leaves this row out; null when it can be selected. */
  lockReason: string | null;
};

/** What the host puts into its table and the bar at the bottom of the card. */
export type SystemVocListParts<R extends SystemPermissionRow = SystemPermissionRow> = {
  rows: SystemVocRow<R>[];
  /** While the settings are not known: why, and the way to read them again. */
  status: ReactNode;
  openId: string | null;
  onOpen: (id: string) => void;
  /** The answer to a save whose drawer is closed. */
  notice: string | null;
  bulk: ReturnType<typeof useVocPermissions>['batch'] & {
    actions: { mode: VocMode; label: string }[];
    /** Opens the one confirmation and answers it. */
    confirm: (mode: VocMode, ids: readonly string[], hiddenCount: number) => Promise<boolean>;
    onLeaveDuringWait: (succeeded: number, failures: readonly { label: string }[]) => void;
  };
};
type Props<R extends SystemPermissionRow> = {
  rows: readonly R[];
  fallback: ReactNode;
  renderList: (parts: SystemVocListParts<R>) => ReactNode;
  renderDetail: (parts: ClosableDetailParts) => ReactNode;
};

const ACTIONS: SystemVocListParts['bulk']['actions'] = [{ mode: 'open', label: '모두로' }, { mode: 'restricted', label: '지정한 사람만으로' }];

/** System connections keep their existing read gate; editing uses the console's server-side admin gate. */
export function SystemVocPermissions<R extends SystemPermissionRow>(props: Props<R>) {
  const client = useQueryClient();
  const admin = useWorkspaceAdmin();
  const session = adminSessionQuery(client);
  // Keep the connections view mounted after revocation so it can mark the settings unknown.
  const [openedSession, setOpenedSession] = useState<typeof session>();
  if (admin.allowed && session !== openedSession) setOpenedSession(session);
  if (!admin.allowed && (openedSession === undefined || openedSession !== session)) return props.fallback;
  return <VocPermissionsBody {...props} />;
}

function VocCell({ setting, hasDraft }: { setting: VocSetting | null; hasDraft: boolean }) {
  if (setting === null) return <StatusBadge tone="neutral">확인 필요</StatusBadge>;
  const adminOnly = setting.mode === 'restricted' && setting.people.length === 0;
  return <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
    <StatusBadge className="shrink-0" tone={adminOnly ? 'warning' : setting.mode === 'restricted' ? 'info' : 'neutral'}>{vocSettingLabel(setting)}</StatusBadge>
    {adminOnly && <span className="truncate text-xs text-text-warning-label" title="Admin만 등록 가능">Admin만 등록 가능</span>}
    {/* The drawer says what the draft holds; here only the words above give way in a narrow card. */}
    {hasDraft && <StatusBadge className="shrink-0" tone="warning" dot>미저장</StatusBadge>}
  </span>;
}

type Question = { mode: VocMode; ids: readonly string[]; hiddenCount: number; answer: (yes: boolean) => void };

function VocPermissionsBody<R extends SystemPermissionRow>({ rows, renderList, renderDetail }: Props<R>) {
  const state = useVocPermissions();
  const { notify } = useHostNotice();
  const [openId, setOpenId] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const { ready, known, saved, drafts, busy } = state;
  const listRows = useMemo(() => rows.map((row): SystemVocRow<R> => {
    const setting = ready && known(row.id) ? saved(row.id, row.platform) : null;
    const draft = drafts[row.id];
    return {
      ...row,
      mode: setting?.mode ?? null,
      vocText: setting ? vocSettingLabel(setting) : '확인 필요',
      vocRank: setting === null ? -1 : setting.mode === 'open' ? 0 : 1 + setting.people.length,
      voc: <VocCell setting={setting} hasDraft={setting !== null && draft !== undefined && !sameVocSetting(draft, setting)} />,
      lockReason: row.platform ? '플랫폼은 항상 모두 · 일괄 변경 제외'
        : row.archived ? '보관된 시스템 · 일괄 변경 제외'
        // A failed read in the middle of a run must not drop the waiting rows unreported: the run refuses each by name.
        : setting === null && !busy ? 'VOC 등록 설정을 확인한 뒤 선택할 수 있습니다' : null,
    };
  }), [rows, ready, known, saved, drafts, busy]);
  const confirm = useCallback((mode: VocMode, ids: readonly string[], hiddenCount: number) => new Promise<boolean>(resolve => {
    setQuestion({ mode, ids, hiddenCount, answer: yes => { setQuestion(null); resolve(yes); } });
  }), []);
  const open = rows.find(row => row.id === openId);
  const noticeRow = state.notice && state.notice.id !== open?.id ? rows.find(row => row.id === state.notice?.id) : undefined;
  return <>
    {renderList({
      rows: listRows,
      status: ready ? null : <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
        <span>{state.denied ? ADMIN_PERMISSIONS_COPY.denied : state.systems.isPending || state.grants.isPending ? 'VOC 등록 설정을 불러오는 중…' : 'VOC 등록 설정을 불러오지 못했습니다.'}</span>
        <Button variant="subtle" size="sm" onClick={() => void state.refresh()}>설정 다시 불러오기</Button>
      </div>,
      openId: open?.id ?? null,
      onOpen: setOpenId,
      notice: noticeRow && state.notice ? `${noticeRow.name} · ${state.notice.text}` : null,
      bulk: {
        ...state.batch, actions: ACTIONS, confirm,
        onLeaveDuringWait: (succeeded, failures) => notify({
          tone: failures.length > 0 ? 'warning' : 'success',
          message: `VOC 등록 일괄 변경 · ${succeeded}개 완료 · ${failures.length}개 실패`,
        }),
      },
    })}
    {question && <VocBulkConfirm mode={question.mode} hiddenCount={question.hiddenCount} blocked={busy || !ready} onAnswer={question.answer}
      systems={listRows.filter(row => question.ids.includes(row.id)).map(row => {
        const setting = saved(row.id);
        const draft = drafts[row.id];
        return { id: row.id, name: row.name, mode: setting.mode, people: setting.people.length, draft: draft !== undefined && !sameVocSetting(draft, setting) };
      })} />}
    {open && renderDetail({ id: open.id, title: open.name, subtitle: 'VOC 등록 권한', body: <VocPermissionEditor key={open.id} row={open} state={state} />, requestClose: () => setOpenId(null) })}
  </>;
}
