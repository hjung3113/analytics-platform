import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { useFormSurface } from '@ap/ui';
import { useFormSurfaceDraft } from '../../index';

afterEach(cleanup);

function DraftForm({ ready }: { ready: boolean }) {
  const [value, setValue, draft] = useFormSurfaceDraft('record:version', '', { ready });
  const surface = useFormSurface({ values: value, defaults: '', draft, onSubmit: () => {} });
  return (
    <form {...surface.formProps}>
      {surface.draftNotice}
      <textarea aria-label="Body" value={value} onChange={event => setValue(event.target.value)} />
    </form>
  );
}

function DraftGeneration({ ready }: { ready: boolean }) {
  const { revision } = usePlatform();
  return <DraftForm key={revision} ready={ready} />;
}

it('shows a carried draft only after access is ready and lets the person discard it', () => {
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ subscribe: listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } });
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [testMenu()],
  });
  const tree = (ready: boolean) => (
    <StrictMode><I18nProvider><PlatformProvider {...{ adapter, registry }}>
      <DraftGeneration ready={ready} />
    </PlatformProvider></I18nProvider></StrictMode>
  );
  const view = render(tree(true));
  fireEvent.change(screen.getByRole('textbox', { name: 'Body' }), { target: { value: 'unfinished body' } });
  view.rerender(tree(false));
  act(() => { for (const listener of listeners) listener(); });
  expect(screen.getByRole('textbox', { name: 'Body' })).toHaveValue('');
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(tree(true));
  expect(screen.getByRole('textbox', { name: 'Body' })).toHaveValue('unfinished body');
  expect(screen.getByRole('status')).toHaveTextContent('이전에 작성하던 내용을 불러왔습니다.');
  fireEvent.click(screen.getByRole('button', { name: '버리기' }));
  expect(screen.getByRole('textbox', { name: 'Body' })).toHaveValue('');
  expect(screen.queryByRole('status')).toBeNull();
});
