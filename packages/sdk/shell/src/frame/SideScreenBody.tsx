import { Suspense } from 'react';
import { useHostPlatformSelector, SideScreenProvider, useTabNote } from '@ap/kernel/host';
import { LoadingBlock } from '@ap/components';
import { ScreenOutlet } from '../routing/RouteOutlet';

function NoteUnapplied() {
  useTabNote('unapplied', useHostPlatformSelector(({ queryDraft }) => queryDraft.dirty.length > 0));
  return null;
}

/** What the side screen draws, its own chunk: only a person who opened one loads it. The caller has admitted the screen (`admitPaneScreen`). */
export default function SideScreenBody({ side, label }: { side: string; label: string }) {
  const navigate = useHostPlatformSelector(platform => platform.navigate);
  return <SideScreenProvider side={side} paneLabel={label} onLeave={href => { navigate(href, { focus: 'page' }); }}>
    <NoteUnapplied />
    <Suspense fallback={<div className="p-4"><LoadingBlock rows={4} height={240} /></div>}><ScreenOutlet /></Suspense>
  </SideScreenProvider>;
}
