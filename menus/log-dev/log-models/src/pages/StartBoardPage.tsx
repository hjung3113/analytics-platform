import { useId, useState, type ReactNode } from 'react';
import { Panel, PlatformPage, QueryView } from '@ap/components';
import { formatNumber, isUuid, menuPermission } from '@ap/contracts';
import { formatModelLabel, isClosedProjectStage, MODEL_SEARCH_MAX_LENGTH, projectText, STAGE_TEXT, STATE_TEXT } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { PlatformLink, useI18n, useMenuQuery, usePlatform, useScopeValidationId } from '@ap/kernel';
import { Button, EmptyState, FormField, Input, useImeEnterGuard } from '@ap/ui';
import { ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../endpoints';
import { lifecycleMessages, startBoardText as text } from '../messages';
import { BoardProjectStatus, BoardReviewStatus, modelPickerParams, models, MODEL_PICKER_PAGE_SIZE, type ModelsQuery } from './StartBoardStatus';
import { MissingModelRegistration } from './MissingModelRegistration';
import { registrationText } from './registration.messages';

const CATALOG_MANAGE = menuPermission('knowledge:catalog-manage');
const emptyText = { register: { all: text.noModels, search: text.noModelMatch }, upload: { all: text.noProjects, search: text.noProjectMatch } };

function Action({ label, reason, href, onClick, controls }: {
  label: string;
  reason?: string;
  href?: string;
  onClick?: () => void;
  controls?: { id: string; expanded: boolean };
}) {
  const reasonId = useId();
  return <div>
    {href && !reason
      ? <Button asChild variant="primary"><PlatformLink href={href}>{label}</PlatformLink></Button>
      : <Button type="button" variant="primary" onClick={onClick} disabled={!!reason}
          aria-describedby={reason ? reasonId : undefined} aria-controls={controls?.id} aria-expanded={controls?.expanded}>{label}</Button>}
    <p id={reasonId} className="min-h-5 pt-1 t-caption text-text-secondary">{reason}</p>
  </div>;
}

function TaskCard({ description, children, status }: { description: string; children: ReactNode; status?: ReactNode }) {
  return <Panel className="h-full" bodyClassName="flex h-full flex-col justify-between gap-4">
    <p className="t-body text-text-secondary">{description}</p>
    <div>
      {children}
      <div className="min-h-16">{status}</div>
    </div>
  </Panel>;
}

function ModelPicker({ task, firstUploadPage }: { task: 'register'; firstUploadPage?: never } | { task: 'upload'; firstUploadPage: ModelsQuery }) {
  const { tx, lang } = useI18n();
  const { linkTo } = usePlatform();
  const [draft, setDraft] = useState('');
  const [page, setPage] = useState({ q: '', index: 0 });
  const ime = useImeEnterGuard();
  const upload = task === 'upload';
  const title = tx(upload ? text.uploadPicker : text.registerPicker);
  const reuseFirstPage = firstUploadPage !== undefined && page.index === 0 && !page.q;
  const currentPage = useMenuQuery(models, modelPickerParams(page, { upload }), { enabled: !reuseFirstPage });
  const result = reuseFirstPage ? firstUploadPage : currentPage;
  const empty = tx(emptyText[task][page.q ? 'search' : 'all']);
  const registration = upload && page.q ? <MissingModelRegistration /> : undefined;
  return <Panel title={title}>
    <form className="mb-4" role="search" onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
      onSubmit={event => { event.preventDefault(); setPage({ q: draft.trim(), index: 0 }); }}>
      <FormField label={tx(text.search)} action={<Button type="submit" variant="secondary">{tx(text.searchSubmit)}</Button>}>
        {control => <Input {...control} type="search" maxLength={MODEL_SEARCH_MAX_LENGTH} value={draft} onChange={event => setDraft(event.target.value)} />}
      </FormField>
    </form>
    <QueryView query={result} emptyText={empty} emptyAction={registration} compact>{(data, _, { stale }) => {
      if (data.rows.length === 0) return <EmptyState title={empty} action={!stale && data.total === 0 ? registration : undefined} />;
      return <>
        <ul className="divide-y divide-border-subtle">
          {data.rows.map(row => {
            const project = row.project && !isClosedProjectStage(row.project.stage) ? row.project : null;
            let href: string | undefined;
            if (project && isUuid(project.projectId)) {
              href = linkTo('log-model-project', { params: { projectId: project.projectId }, page: upload ? { stage: 'logs' } : undefined, returnTo: true });
            }
            if (!project && !upload && isUuid(row.id) && row.active !== false) {
              href = linkTo('log-models', { page: { register: row.id }, returnTo: true });
            }
            const name = `${formatModelLabel(row.code, row.name)} · ${row.vendorName}`;
            const stage = project && Object.hasOwn(STAGE_TEXT, project.stage) ? STAGE_TEXT[project.stage] : undefined;
            const latestRound = project?.latestRound;
            const uploadBlocked = upload && latestRound?.status === 'open'
              ? tx(text.uploadOpenRound(formatNumber(latestRound.seq, lang))) : undefined;
            const validation = Object.hasOwn(STATE_TEXT, row.validation) ? STATE_TEXT[row.validation] : undefined;
            return <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              {href ? <Button asChild variant="link"><PlatformLink href={href}>{name}</PlatformLink></Button> : <span>{name}</span>}
              <span className="t-caption text-text-secondary">{[!upload && project && tx(text.inProgress), stage && tx(stage), row.active === false && tx(text.inactiveModel), validation && tx(validation), uploadBlocked].filter(Boolean).join(' · ')}</span>
            </li>;
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <span role="status">{tx(text.modelCount(formatNumber(data.total, lang)))}</span>
          <Button type="button" variant="secondary" disabled={page.index === 0}
            onClick={() => setPage(current => ({ ...current, index: current.index - 1 }))}>{tx(registrationText.back)}</Button>
          <Button type="button" variant="secondary" disabled={(page.index + 1) * MODEL_PICKER_PAGE_SIZE >= data.total}
            onClick={() => setPage(current => ({ ...current, index: current.index + 1 }))}>{tx(registrationText.next)}</Button>
        </div>
      </>;
    }}</QueryView>
  </Panel>;
}

export function RegistrationEntry() {
  const { tx } = useI18n();
  const { can, resolveLink, setPage } = usePlatform();
  const destination = resolveLink('log-knowledge-catalog', { page: { tab: 'model', focus: 'new-project-model' }, returnTo: true });
  const pickerKey = usePickerKey();
  const reason = can(CATALOG_MANAGE) && destination.allowed ? undefined : tx(text.catalogDenied);
  return <PlatformPage title={tx(registrationText.title)}
    secondaryActions={<Button type="button" variant="secondary" onClick={() => setPage({ register: null }, { focus: 'page' })}>{tx(registrationText.cancel)}</Button>}>
    {can(PROJECT_MANAGE) ? <div className="grid gap-4">
      <ModelPicker key={pickerKey} task="register" />
      <Panel><Action label={tx(text.createCatalogModel)} href={destination.href ?? undefined} reason={reason} /></Panel>
    </div> : <p role="status">{tx(projectText.projectPermission)}</p>}
  </PlatformPage>;
}

function StartActions() {
  const { tx } = useI18n();
  const { can, linkTo, resolveLink } = usePlatform();
  const [choosing, setChoosing] = useState(false);
  const chooserId = useId();
  const review = resolveLink('log-my-queue');
  const canUpload = can(ROUND_MANAGE);
  const canReview = can(ITEM_DECIDE) && review.allowed;
  const firstUploadPage = useMenuQuery(models, modelPickerParams({ q: '', index: 0 }, { upload: true }), { enabled: canUpload });
  return <>
    <div className="grid auto-rows-fr grid-cols-1 items-stretch gap-4 md:grid-cols-3">
      <TaskCard description={tx(text.registrationDescription)}>
        <Action label={tx(text.register)} href={linkTo('log-models', { page: { register: 'new' }, returnTo: true })}
          reason={can(PROJECT_MANAGE) ? undefined : tx(projectText.projectPermission)} />
      </TaskCard>
      <TaskCard description={tx(text.uploadDescription)} status={canUpload && <BoardProjectStatus query={firstUploadPage} />}>
        <Action label={tx(text.upload)} onClick={() => setChoosing(value => !value)}
          controls={{ id: chooserId, expanded: canUpload && choosing }} reason={canUpload ? undefined : tx(projectText.roundPermission)} />
      </TaskCard>
      <TaskCard description={tx(text.reviewDescription)} status={canReview && <BoardReviewStatus />}>
        <Action label={tx(text.review)} href={review.href ?? undefined}
          reason={canReview ? undefined : tx(text.reviewDenied)} />
      </TaskCard>
    </div>
    <div id={chooserId} hidden={!canUpload || !choosing}>{canUpload && choosing && <ModelPicker task="upload" firstUploadPage={firstUploadPage} />}</div>
  </>;
}

function usePickerKey() {
  const { user, revision, global } = usePlatform();
  const scopeValidation = useScopeValidationId();
  return JSON.stringify([user.id, revision, global.scopeId, scopeValidation]);
}

export default function StartBoardPage() {
  const { tx } = useI18n();
  const pickerKey = usePickerKey();
  return <PlatformPage title={tx(lifecycleMessages.startBoard)}>
    <div className="grid gap-4 break-keep">
      <StartActions key={pickerKey} />
    </div>
  </PlatformPage>;
}
