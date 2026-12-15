import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { fireEvent, within } from '@testing-library/dom';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n, useUnsavedGuard, type PlatformLocation } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { testAdapter, testMenu, testScreen, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '@ap/shell';
import { Button, writeLocalStorage } from '@ap/ui';
import { COMMAND_PALETTE_WORLD, type CommandPaletteSample } from 'virtual:state-designs';
import { useSampleReach } from './StateCollection';
import { PALETTE_PREVIEW_COPY } from './stateCollection.messages';

function createHost(accountId: string) {
  const world = COMMAND_PALETTE_WORLD;
  const space = spaceId(world.spaceId);
  const registry = createRegistry({
    spaces: [testSpace({ id: space, homeMenuId: world.homeMenuId })],
    groups: world.groups.map(({ id, label, space: owner }) => ({
      id: groupId(id), label, icon: House, space: owner === null ? null : spaceId(owner),
    })),
    menus: world.menus.map(({ id, path, group, label, implemented }) =>
      testMenu({ id, path, label, group: groupId(group), component: implemented ? testScreen : undefined }),
    ),
  });
  const session = testSession(['platform:view'], { user: { id: accountId, name: '분석가' } });
  const memory = testAdapter({ session: () => session });
  const adapter = {
    ...memory,
    async readPreferences(signal?: AbortSignal) {
      const response = await memory.readPreferences(signal);
      // A synthetic account has no legacy preferences to migrate from this browser.
      return response.data
        ? { ...response, data: { ...response.data, importedAt: '2026-01-01T00:00:00Z' } }
        : response;
    },
  };
  let address: string = world.startAddress;
  const location: PlatformLocation = {
    read: () => address,
    push: url => { address = url; },
    replace: url => { address = url; },
    href: url => url,
    absoluteUrl: url => new URL(url, window.location.origin).href,
  };
  return { adapter, registry, location };
}

function assertNever(step: never): never {
  throw new Error(`Unhandled palette reach step: ${JSON.stringify(step)}`);
}

function PaletteSample({ sample }: { sample: CommandPaletteSample }) {
  const { setPaletteOpen } = useHostPlatform();
  const { t } = useI18n();
  const [dirty, setDirty] = useState(sample.blockLeave ?? false);
  useUnsavedGuard(dirty, { onDiscard: () => setDirty(false) });
  const reach = useSampleReach(sample.steps, async (step, signal) => {
    const getInput = () => within(document.body).findByRole('combobox', { name: t('paletteName') });
    switch (step.kind) {
      case 'open':
        setPaletteOpen(true);
        break;
      case 'query': {
        const input = await getInput();
        if (!signal.aborted) fireEvent.change(input, { target: { value: step.value } });
        break;
      }
      case 'key': {
        const input = await getInput();
        if (!signal.aborted) fireEvent.keyDown(input, { key: step.key });
        break;
      }
      case 'composing-enter': {
        const input = await getInput();
        if (!signal.aborted) fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
        break;
      }
      default:
        assertNever(step);
    }
  });
  return <div className="contents" data-sample-reach={reach.status}>{reach.status === 'failed' && <p role="alert">{reach.error}</p>}</div>;
}

function PreviewAddress() {
  const { pathname } = useHostPlatform();
  return <p className="t-mono flex min-h-12 items-center px-3" data-preview-path={pathname}>{PALETTE_PREVIEW_COPY.address} {pathname}</p>;
}

function PreviewHost({ accountId, children }: { accountId: string; children: ReactNode }) {
  const [host] = useState(() => createHost(accountId));
  useLayoutEffect(() => {
    const title = document.title;
    return () => { document.title = title; };
  }, []);
  return <I18nProvider><PlatformProvider {...host} serverPreferences>{children}</PlatformProvider></I18nProvider>;
}

const shellLayoutAccount = 'storybook-shell-layout';

export function AppShellHostPreview({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    // On the Storybook origin, clear the legacy source before AppShell can migrate it.
    writeLocalStorage('platform:sidebar-collapsed', null);
    writeLocalStorage(`platform:sidebar-collapsed:v1:${shellLayoutAccount}:`, 'false');
    setReady(true);
  }, []);
  return ready ? <PreviewHost accountId={shellLayoutAccount}><AppShell>{children}</AppShell></PreviewHost> : null;
}

export function CommandPaletteHostPreview({ sample, close }: { sample: CommandPaletteSample; close: () => void }) {
  useEffect(() => {
    // The shell chrome is visible behind the sample. Its sidebar shortcut also needs to stay inactive.
    const suppressSidebarShortcut = (event: KeyboardEvent) => {
      if (event.key === '[' && !(event.target instanceof HTMLInputElement)) event.stopPropagation();
    };
    window.addEventListener('keydown', suppressSidebarShortcut, true);
    return () => window.removeEventListener('keydown', suppressSidebarShortcut, true);
  }, []);
  return (
    <>
      <div className="fixed inset-0 z-40 grid grid-rows-[auto_minmax(0,1fr)] bg-surface-canvas">
        <PreviewHost accountId="storybook-palette">
          <PreviewAddress />
          <div className="relative border-t border-border-subtle">
            <div inert className="h-full"><AppShell>{null}</AppShell></div>
            <PaletteSample sample={sample} />
          </div>
        </PreviewHost>
      </div>
      {/* Keep the preview control above the product dialogs and interactive during their body pointer lock. */}
      <Button className="pointer-events-auto fixed top-2 right-2 z-[80]" type="button" size="sm" variant="secondary" onClick={close}>
        {PALETTE_PREVIEW_COPY.close}
      </Button>
    </>
  );
}
