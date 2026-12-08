import { AlertTriangle, Plus } from 'lucide-react';
import { PlatformLink, useMenuQuery, useI18n, usePlatform, type PageProps } from '@ap/kernel';
import { PlatformPage, QueryView, ReturnLink, StateMessage } from '@ap/components';
import { Button } from '@ap/ui';
import { CATALOG_MANAGE_PERMISSION, modelProfileEndpoint, type ModelProfileData } from '../../endpoints';
import { softwareTabPage } from './modelPresentation';
import { commonMessages as k, modelsMessages as m } from '../../messages';
import { ModelItems } from './ModelItems';
import { EmptyNote, ModelMeta, ModelSummary, Section, SoftwareTable } from './ProfileParts';
import { TopViewSection } from './TopViewSection';

const SECTIONS = [['summary', m.summary], ['software', k.swVersion], ['items', m.commonItems], ['topview', { ko: 'Top View', en: 'Top View' }]] as const;
const anchor = (id: string) => `model-profile-${id}`;

function SectionNav() {
  const { tx } = useI18n();
  return <nav aria-label={tx(m.sectionNav)} data-canvas-band="" className="sticky top-[var(--page-sticky-offset,0px)] z-10 -mx-1 flex gap-1 bg-surface-canvas px-1 py-1">
    {SECTIONS.map(([id, label]) => <Button key={id} type="button" size="sm" variant="ghost" onClick={() => document.getElementById(anchor(id))?.scrollIntoView?.({ block: 'start' })}>{tx(label)}</Button>)}
  </nav>;
}

function Sections({ profile, modelId, canEdit }: { profile: ModelProfileData; modelId: string; canEdit: boolean }) {
  const { linkTo } = usePlatform();
  const { tx } = useI18n();
  const addSoftware = canEdit ? <Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('log-knowledge-catalog', { page: softwareTabPage(modelId) })}><Plus className="size-3.5" aria-hidden />{tx(m.addSw)}</PlatformLink></Button> : null;
  const { softwareVersions, truncated } = profile;
  return <div className="grid gap-3">
    <SectionNav />
    <Section id={anchor('summary')} title={tx(m.summary)}><ModelSummary model={profile.model} /></Section>
    <Section id={anchor('software')} title={tx(k.swVersion)} count={softwareVersions.length}>
      {softwareVersions.length === 0 ? <EmptyNote text={tx(m.swEmpty)} action={addSoftware} /> : <div className="grid gap-2">
        <SoftwareTable versions={softwareVersions} />
        {truncated && <p className="text-xs text-text-muted">{tx(m.listNote)}</p>}
      </div>}
    </Section>
    <Section id={anchor('spec')} title={tx(m.spec)}>
      <Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('log-knowledge-spec', { params: { modelId }, returnTo: true })}>{tx(m.viewSpec)}</PlatformLink></Button>
    </Section>
    <Section id={anchor('items')} title={tx(m.commonItems)}><ModelItems modelId={modelId} active={profile.model.active} /></Section>
    <Section id={anchor('topview')} title="Top View"><TopViewSection modelId={modelId} canEdit={canEdit} /></Section>
  </div>;
}

/**
 * 모델 공통 프로파일 (#1197 s1, owner-confirmed variant A): the sections of one model stacked in reading order under a section nav. The path names
 * the model (`modelId`); the crumb names its 설비사. The read answers `null` for an unknown id, shown as a not-found state.
 */
export default function ModelProfile({ params }: PageProps) {
  const modelId = params.modelId ?? '';
  const { can, linkTo } = usePlatform();
  const { tx } = useI18n();
  const query = useMenuQuery(modelProfileEndpoint, { modelId });
  const profile = query.response?.outcome === 'ok' ? query.response.data : null;
  const canEdit = can(CATALOG_MANAGE_PERMISSION);
  return <PlatformPage title={profile?.model.name} crumbs={profile ? [{ label: profile.model.vendor.name }] : []} secondaryActions={<ReturnLink />}
    primaryAction={profile && canEdit && <Button asChild variant="secondary" size="sm"><PlatformLink href={linkTo('log-knowledge-catalog', { page: softwareTabPage(modelId) })}><Plus className="size-3.5" aria-hidden />{tx(m.addSw)}</PlatformLink></Button>}>
    <div className="grid gap-3">
      {profile && <ModelMeta model={profile.model} />}
      <QueryView widgetName={tx(m.profile)} query={query}>{data => data
        ? <Sections profile={data} modelId={modelId} canEdit={canEdit} />
        : <StateMessage icon={<AlertTriangle className="size-4" aria-hidden />} title={tx(k.notFoundTitle)} body={tx(m.notFoundBody)}
          action={<Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('log-knowledge-models')}>{tx(m.toBrowser)}</PlatformLink></Button>} />}
      </QueryView>
    </div>
  </PlatformPage>;
}
