import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRegistry, I18nProvider, PlatformProvider, useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useLeaveRequest } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testMenu, testScreen, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { CommandPalette } from '../CommandPalette';
import {
  COMMAND_PALETTE_WORLD,
  commandPaletteMeaningDetails,
  commandPaletteStates,
  type CommandPaletteRenderedId,
  type CommandPaletteSample,
} from '../commandPalette.design';

const registry = createRegistry({
  spaces: [
    testSpace({ id: spaceId(COMMAND_PALETTE_WORLD.spaceId), label: { ko: 'MARS', en: 'MARS' }, homeMenuId: COMMAND_PALETTE_WORLD.homeMenuId }),
  ],
  groups: COMMAND_PALETTE_WORLD.groups.map(({ id, label, space }) => ({
    id: groupId(id), label, icon: House, space: space === null ? null : spaceId(space),
  })),
  menus: COMMAND_PALETTE_WORLD.menus.map(({ id, path, group, label, implemented }) =>
    testMenu({ id, path, label, group: groupId(group), component: implemented ? testScreen : undefined }),
  ),
});

const storage = memoryStorage();
beforeEach(() => {
  storage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('localStorage', storage);
  window.history.replaceState(null, '', COMMAND_PALETTE_WORLD.startAddress);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function OpenButton() {
  const { setPaletteOpen } = useHostPlatform();
  return <button type="button" onClick={() => setPaletteOpen(true)}>open palette</button>;
}

function DirtyGuard({ active }: { active: boolean }) {
  useUnsavedGuard(active);
  const request = useLeaveRequest();
  return request && <output data-testid="leave-request">{request.via} · {request.destination?.ko}</output>;
}

function mountPalette({ steps, blockLeave }: CommandPaletteSample) {
  const session = testSession(['platform:view', 'notice:view']);
  const forbidden = { outcome: 'forbidden' as const, data: null, assessments: [], trust: null, correlationId: 'fixture' };
  const adapter = testAdapter({
    session: () => session,
    getEntity: async () => forbidden,
    listAnnotations: async () => forbidden,
  });
  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <OpenButton />
        {blockLeave && <DirtyGuard active />}
        <CommandPalette />
      </PlatformProvider>
    </I18nProvider>,
  );
  const input = () => screen.getByRole('combobox', { name: '메뉴 검색' });
  for (const step of steps) {
    switch (step.kind) {
      case 'open':
        fireEvent.click(screen.getByRole('button', { name: 'open palette' }));
        break;
      case 'query':
        fireEvent.change(input(), { target: { value: step.value } });
        break;
      case 'key':
        fireEvent.keyDown(input(), { key: step.key });
        break;
      case 'composing-enter':
        fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
        break;
      default:
        assertNever(step);
    }
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled CommandPalette state: ${String(value)}`);
}

describe('CommandPalette state definitions (#4132)', () => {
  it('documents the palette-specific meanings', () => {
    expect(commandPaletteMeaningDetails.selection.trim().length).toBeGreaterThan(0);
    expect(commandPaletteMeaningDetails.focus.trim().length).toBeGreaterThan(0);
    expect(commandPaletteMeaningDetails.valuePreservation.trim().length).toBeGreaterThan(0);
  });

  for (const [state, design] of Object.entries(commandPaletteStates)) {
    if ('reason' in design) {
      it(`${state} documents why CommandPalette does not draw it`, () => {
        expect(design.reason.trim().length).toBeGreaterThan(0);
      });
      continue;
    }

    it(state, () => {
      const id = state as CommandPaletteRenderedId;
      const { sample } = design;
      const initialPath = window.location.pathname;
      mountPalette(sample);

      switch (id) {
        case 'closed-empty': {
          expect(screen.queryByRole('dialog')).toBeNull();
          expect(screen.queryByRole('listbox')).toBeNull();
          break;
        }
        case 'open-idle': {
          const search = screen.getByRole('combobox', { name: '메뉴 검색' });
          expect(search).toHaveFocus();
          expect(search).toHaveClass('popup-search-field', 'rounded-md');
          const options = screen.getAllByRole('option');
          expect(options[0]).toHaveAttribute('aria-selected', 'true');
          expect(options[0]).toHaveClass('bg-accent-primary-soft', 'forced-active-outline');
          expect(search).toHaveAttribute('aria-activedescendant', options[0]!.id);
          const overlay = document.querySelector<HTMLElement>('[data-state="open"][class*="inset-0"]');
          expect(overlay).toHaveClass('bg-accent-primary/16');
          break;
        }
        case 'open-filtering': {
          const options = screen.getAllByRole('option');
          expect(options).toHaveLength(1);
          expect(options[0]).toHaveTextContent('설비');
          expect(options[0]).toHaveAttribute('aria-selected', 'true');
          expect(window.location.pathname).toBe(initialPath);
          break;
        }
        case 'option-active': {
          const search = screen.getByRole('combobox', { name: '메뉴 검색' });
          const options = screen.getAllByRole('option');
          expect(search).toHaveFocus();
          expect(options[1]).toHaveAttribute('aria-selected', 'true');
          expect(options[1]).toHaveClass('bg-accent-primary-soft', 'forced-active-outline');
          expect(search).toHaveAttribute('aria-activedescendant', options[1]!.id);
          expect(options[0]).toHaveAttribute('aria-selected', 'false');
          expect(options[1]?.querySelector('.lucide-corner-down-left')).toBeInTheDocument();
          expect(options[0]?.querySelector('.lucide-corner-down-left')).toBeNull();
          break;
        }
        case 'open-empty': {
          expect(screen.queryAllByRole('option')).toHaveLength(0);
          expect(screen.getByRole('listbox')).toHaveTextContent('일치하는 메뉴가 없습니다');
          break;
        }
        case 'open-ime-composing': {
          expect(screen.getByRole('dialog')).toBeInTheDocument();
          expect(window.location.pathname).toBe(initialPath);
          break;
        }
        case 'open-suggested': {
          expect(screen.getByRole('listbox')).toHaveTextContent('이 메뉴를 찾으셨나요');
          expect(screen.getByRole('option', { name: /설비/ })).toBeInTheDocument();
          break;
        }
        case 'option-planned': {
          const plannedHeading = document.getElementById('palette-heading-@planned');
          expect(plannedHeading).toBeInTheDocument();
          const plannedGroup = plannedHeading!.nextElementSibling as HTMLElement;
          const plannedOption = within(plannedGroup).getByRole('option', { name: /공지/ });
          expect(plannedOption).toHaveTextContent('예정');
          fireEvent.mouseEnter(plannedOption);
          expect(plannedOption).toHaveAttribute('aria-selected', 'true');
          fireEvent.keyDown(screen.getByRole('combobox', { name: '메뉴 검색' }), { key: 'Enter' });
          expect(window.location.pathname).toBe('/notices');
          expect(screen.queryByRole('dialog')).toBeNull();
          break;
        }
        case 'close-button': {
          const closeButton = screen.getByRole('button', { name: '닫기' });
          expect(closeButton).toHaveClass('forced-focus-outline', 'focus-visible:ring-focus-ring', 'hover:bg-surface-row-hover');
          fireEvent.click(closeButton);
          expect(screen.queryByRole('dialog')).toBeNull();
          break;
        }
        case 'leave-guarded': {
          const input = screen.getByRole('combobox', { name: '메뉴 검색' });
          const candidate = screen.getByRole('option', { name: /설비/ });
          expect(screen.getByTestId('leave-request')).toHaveTextContent('palette · 설비');

          fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
          expect(screen.getByRole('dialog')).toBeInTheDocument();
          expect(input).toHaveValue('설비');
          expect(input).toHaveAttribute('aria-activedescendant', candidate.id);
          expect(candidate).toHaveAttribute('aria-selected', 'true');
          expect(window.location.pathname).toBe(initialPath);
          break;
        }
        default:
          assertNever(id);
      }
    });
  }
});
