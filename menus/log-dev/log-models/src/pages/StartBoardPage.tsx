import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import { Panel, PlatformPage } from '@ap/components';
import { formatNumber, isUuid, menuPermission } from '@ap/contracts';
import { formatModelLabel, isClosedProjectStage, MODEL_SEARCH_MAX_LENGTH, ReadView, evaluateSubject, proveRead, projectText, STAGE_TEXT, type Model } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { PlatformLink, useI18n, usePlatform, useScopeValidationId } from '@ap/kernel';
import { Button, EmptyState, FormField, Input, useImeEnterGuard } from '@ap/ui';
import { PROJECT_MANAGE } from '../endpoints';
import { lifecycleMessages, startBoardText as text } from '../messages';
import { BoardLists, modelPickerParams, MODEL_PICKER_PAGE_SIZE, visibleRoundValidation } from './StartBoardStatus';
import { adapterEpoch, protectedLifecycleApi } from './lifecycleApi';
import { registrationText } from './registration.messages';

const CATALOG_MANAGE = menuPermission('knowledge:catalog-manage');
const catalogTarget = { page: { tab: 'model', focus: 'new-project-model' }, returnTo: true } as const;

function ModelPicker() {
  const { tx, lang } = useI18n();
  const { linkTo } = usePlatform();
  const [draft, setDraft] = useState('');
  const [page, setPage] = useState({ q: '', index: 0 });
  const ime = useImeEnterGuard();
  const result = protectedLifecycleApi.useRead<{ rows: Model[]; total: number }>('models', modelPickerParams(page, { projectsOnly: false }), true, 'registration-picker');
  const subject = evaluateSubject(result.protection?.key ?? 'registration-picker', proveRead(result, data => Array.isArray(data?.rows) ? data : null));
  const empty = tx(page.q ? text.noModelMatch : text.noModels);
  return <Panel title={tx(text.registerPicker)}>
    <form className="mb-4" role="search" onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
      onSubmit={event => { event.preventDefault(); setPage({ q: draft.trim(), index: 0 }); }}>
      <FormField label={tx(text.search)} action={<Button type="submit" variant="secondary">{tx(text.searchSubmit)}</Button>}>
        {control => <Input {...control} type="search" maxLength={MODEL_SEARCH_MAX_LENGTH} value={draft} onChange={event => setDraft(event.target.value)} />}
      </FormField>
    </form>
    <ReadView query={result} empty={empty}>{() => {
      const data = subject.value;
      if (!data) return <EmptyState title={empty} />;
      if (data.rows.length === 0) return <EmptyState title={empty} />;
      return <>
        <ul className="divide-y divide-border-subtle">
          {data.rows.map(row => {
            const project = row.project && !isClosedProjectStage(row.project.stage) ? row.project : null;
            let href: string | undefined;
            if (project && isUuid(project.projectId)) {
              href = linkTo('log-model-project', { params: { projectId: project.projectId }, returnTo: true });
            }
            if (!project && isUuid(row.id) && row.active !== false) {
              href = linkTo('log-models', { page: { register: row.id }, returnTo: true });
            }
            const name = `${formatModelLabel(row.code, row.name)} · ${row.vendorName}`;
            const stage = project && Object.hasOwn(STAGE_TEXT, project.stage) ? STAGE_TEXT[project.stage] : undefined;
            const validation = visibleRoundValidation(row);
            return <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              {href ? <Button asChild variant="link"><PlatformLink href={href}>{name}</PlatformLink></Button> : <span>{name}</span>}
              <span className="t-caption text-text-secondary">{[project && tx(text.inProgress), stage && tx(stage), row.active === false && tx(text.inactiveModel), validation && tx(validation)].filter(Boolean).join(' · ')}</span>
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
    }}</ReadView>
  </Panel>;
}

export function RegistrationEntry() {
  const { tx } = useI18n();
  const { can, resolveLink, setPage } = usePlatform();
  const destination = resolveLink('log-knowledge-catalog', catalogTarget);
  const pickerKey = usePickerKey();
  const canCatalog = can(CATALOG_MANAGE);
  const canCreate = canCatalog && destination.allowed;
  const reasonId = useId();
  return <PlatformPage title={tx(registrationText.title)}
    secondaryActions={<Button type="button" variant="secondary" onClick={() => setPage({ register: null }, { focus: 'page' })}>{tx(registrationText.cancel)}</Button>}>
    {can(PROJECT_MANAGE) ? <div className="grid gap-4">
      <ModelPicker key={pickerKey} />
      {destination.kind !== 'none' && (!canCatalog || destination.allowed) && <Panel>{canCreate
        ? <Button asChild><PlatformLink href={destination.href}>{tx(text.createCatalogModel)}</PlatformLink></Button>
        : <><Button type="button" disabled aria-describedby={reasonId}>{tx(text.createCatalogModel)}</Button>
          <p id={reasonId} className="mt-1 t-caption text-text-secondary">{tx(text.catalogDenied)}</p></>}</Panel>}
    </div> : <p role="status">{tx(projectText.projectPermission)}</p>}
  </PlatformPage>;
}

function usePickerKey() {
  const { adapter, user, revision, global } = usePlatform();
  const scopeValidation = useScopeValidationId();
  return JSON.stringify([adapterEpoch(adapter), user.id, revision, global.scopeId, scopeValidation]);
}

export default function StartBoardPage() {
  const { tx } = useI18n();
  const { can, resolveLink } = usePlatform();
  const pickerKey = usePickerKey();
  const modelList = resolveLink('log-models');
  const existing = resolveLink('log-models', { page: { register: 'new' }, returnTo: true });
  const catalog = resolveLink('log-knowledge-catalog', catalogTarget);
  const canRegister = can(PROJECT_MANAGE);
  const canCatalog = can(CATALOG_MANAGE);
  const canCreate = canRegister && canCatalog && catalog.allowed;
  const canStart = canRegister && existing.allowed;
  const startAction = canStart
    ? <Button asChild variant="secondary" size="sm"><PlatformLink href={existing.href}>{tx(text.existingModel)}</PlatformLink></Button>
    : modelList.allowed && <Button asChild variant="secondary" size="sm"><PlatformLink href={modelList.href}>{tx(text.viewModels)}</PlatformLink></Button>;

  return <PlatformPage density="compact" title={tx(lifecycleMessages.startBoard)}
    primaryAction={<>
      {startAction}
      {canCreate && <Button asChild variant="primary" size="sm"><PlatformLink href={catalog.href}>
        <Plus className="size-4" aria-hidden />{tx(text.newModel)}
      </PlatformLink></Button>}
    </>}>
    <BoardLists key={pickerKey} canRegister={canRegister} canCatalog={canCatalog} canCreate={canCreate} />
  </PlatformPage>;
}
