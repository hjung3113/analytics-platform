import { DetailDrawer } from '@ap/components';
import { assertSubject, type SubjectHandle } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { ComponentProps, ReactNode } from 'react';

type DrawerProps = ComponentProps<typeof DetailDrawer>;
export type LifecycleDrawerProps = Extract<DrawerProps, { tabs: unknown }>;

type LifecycleDrawerBinding =
  | { subject: SubjectHandle<unknown>; fallbackTitle: ReactNode; draft?: false }
  | { draft: true };

export function LifecycleDetailDrawer(parts: LifecycleDrawerProps & LifecycleDrawerBinding) {
  if (parts.draft) {
    const { draft: _draft, ...content } = parts;
    return <DetailDrawer {...content} copyPage={null} />;
  }
  const { subject, fallbackTitle, draft: _draft, id, title, subtitle, fullPageHref, copyPage, headerActions, context, footer, tabs, ...shell } = parts;
  assertSubject(subject);
  return <DetailDrawer {...shell} identity={subject.key}
    {...(subject.isHeld ? { id, fullPageHref, subtitle, headerActions, context, footer } : {})}
    title={subject.isHeld ? title : fallbackTitle} copyPage={subject.isHeld ? copyPage : null}
    tabs={tabs.map(tab => {
      if (tab.regions) return { ...tab, regions: { ...tab.regions, reading: subject.keepsHeldOutput } };
      return tab;
    })} />;
}
