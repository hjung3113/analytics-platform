import { DetailDrawer } from '@ap/components';
import { assertSubject, type SubjectHandle } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { ComponentProps, ReactNode } from 'react';

type DrawerProps = ComponentProps<typeof DetailDrawer>;
export type LifecycleDrawerProps = Extract<DrawerProps, { tabs: unknown }>;

/** The legacy entry keeps the original SDK defaults for owners awaiting migration. */
export function LegacyLifecycleDrawer(props: DrawerProps) {
  return <DetailDrawer {...props} />;
}

export function ProtectedLifecycleDrawer({
  subject, fallbackTitle, ...parts
}: LifecycleDrawerProps & { subject: SubjectHandle<unknown>; fallbackTitle: ReactNode }) {
  assertSubject(subject);
  const { id, title, subtitle, fullPageHref, copyPage, headerActions, context, footer, tabs, ...shell } = parts;
  return <DetailDrawer {...shell} identity={subject.key}
    {...(subject.isHeld ? { id, fullPageHref, subtitle, headerActions, context, footer } : {})}
    title={subject.isHeld ? title : fallbackTitle} copyPage={subject.isHeld ? copyPage : null}
    tabs={tabs.map(tab => tab.regions ? {
      ...tab, regions: { ...tab.regions, reading: subject.keepsHeldOutput },
    } : tab)} />;
}
