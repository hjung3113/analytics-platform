import { menuPermission } from '@ap/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { CommandPalette } from '@ap/shell';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

/** The real app registry in the real palette: a menu renamed in #3688 still answers to the name people used to type (UX3-1). */
function Open() {
  const { setPaletteOpen } = useHostPlatform();
  return <button type="button" onClick={() => setPaletteOpen(true)}>open palette</button>;
}

function search(query: string, { canReview = true } = {}) {
  const session = testSession(['platform:view', ...(canReview ? [menuPermission('lifecycle:item-decide')] : [])]);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} equipmentAxes={EQUIPMENT_AXES}><Open /><CommandPalette /></PlatformProvider></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'open palette' }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: query } });
  return screen.queryAllByRole('option').map(option => option.id);
}

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('palette search by the former names of renamed log-dev menus', () => {
  it.each([
    ['작업 시작판', 'palette-log-start-board'],
    ['Start board', 'palette-log-start-board'],
    ['Model stages', 'palette-log-models'],
    ['검증 실행 요청', 'palette-log-validation-requests'],
    ['내 로그 검증 대기', 'palette-log-my-queue'],
    ['My log validation queue', 'palette-log-my-queue'],
    ['로그 검증 결함 큐', 'palette-log-defects'],
    ['Log validation defects', 'palette-log-defects'],
    ['결함 큐', 'palette-log-defects'],
    ['Defect queue', 'palette-log-defects'],
    ['내 검증 대기', 'palette-log-my-queue'],
    ['My VF review queue', 'palette-log-my-queue'],
    ['검증 요청', 'palette-log-validation-requests'],
  ])('finds the renamed menu for «%s»', (query, id) => {
    expect(search(query)).toContain(id);
  });

  it('omits the review queue from search without the decision capability', () => {
    expect(search('내 로그 검증 대기', { canReview: false })).not.toContain('palette-log-my-queue');
  });
});
