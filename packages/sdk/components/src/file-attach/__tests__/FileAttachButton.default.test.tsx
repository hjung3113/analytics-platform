import type { UploadFileResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileAttachButton } from '../FileAttachButton';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const menu = testMenu();
const space = testSpace();
const registry = createRegistry({ spaces: [space], groups: [{ id: menu.group, space: space.id, icon: menu.icon, label: menu.label }], menus: [menu] });
const receipt = { version: null, fieldErrors: [], replayed: false, correlationId: 'baseline' };
const stored = { ...receipt, outcome: 'ok', data: { id: 'stored', name: 'file.zip', size: 4, mimeType: 'application/zip' } } as const;

it.each(['pick', '429 then success', 'type_mismatch', 'invalid_archive'])('preserves the default drop zone DOM for %s', async scenario => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  let finish!: (response: UploadFileResponse) => void;
  const adapter = testAdapter({ uploadFile: vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(stored) });
  const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <FileAttachButton profile="log-archive" accept={['.zip']} dropZone={{}} onUploaded={() => {}}>
      {({ button, rows }) => <section>{button}{rows}</section>}
    </FileAttachButton>
  </PlatformProvider></I18nProvider>);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['data'], 'file.zip')] } });
  const dom = () => container.innerHTML
    .replace(/_[\p{L}\p{N}]+_\d+_/gu, '[react-id]')
    .replace(/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/gi, '[row-id]');
  const states = [dom()];
  if (scenario === '429 then success') {
    await act(async () => finish({ ...receipt, outcome: 'error', data: null, capacity: { reason: 'rate_limit', retryAfterSeconds: 1 } }));
    states.push(dom());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    states.push(dom());
  } else if (scenario !== 'pick') {
    await act(async () => finish({ ...receipt, outcome: 'invalid', data: null, fieldErrors: [{ path: ['file'], code: scenario }] }));
    states.push(dom());
  }
  expect(states.join('\n')).toMatchSnapshot();
});
