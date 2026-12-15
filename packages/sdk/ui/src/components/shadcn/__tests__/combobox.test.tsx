import { fireEvent, render, screen } from '@testing-library/react';
import { Combobox } from '../combobox.js';

it.each([
  ['ArrowUp', 'last', 'Gamma', 'c'],
  ['ArrowDown', 'first', 'Alpha', 'a'],
])('Combobox closed %s starts at %s enabled', (key, _edge, label, value) => {
  const onChange = vi.fn();
  render(<Combobox value={null} onChange={onChange} options={[
    { value: 'start', label: 'Disabled start', disabled: true },
    { value: 'a', label: 'Alpha' },
    { value: 'c', label: 'Gamma' },
    { value: 'end', label: 'Disabled end', disabled: true },
  ]} />);

  fireEvent.keyDown(screen.getByRole('combobox'), { key });
  const input = screen.getByRole('textbox');
  expect(input).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
  expect.soft(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: label }).id);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(value);
});

it('Combobox clears an active option when refreshed options disable it', () => {
  const onChange = vi.fn();
  const alpha = { value: 'a', label: 'Alpha' };
  const gamma = { value: 'c', label: 'Gamma' };
  const props = { value: null, onChange };
  const { rerender } = render(<Combobox {...props} options={[alpha, gamma]} />);
  fireEvent.click(screen.getByRole('combobox'));
  const input = screen.getByRole('textbox');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  const alphaOption = () => screen.getByRole('option', { name: 'Alpha' });
  expect(input).toHaveAttribute('aria-activedescendant', alphaOption().id);

  rerender(<Combobox {...props} options={[gamma, alpha]} />);
  expect(input).toHaveAttribute('aria-activedescendant', alphaOption().id);
  rerender(<Combobox {...props} options={[gamma, { ...alpha, disabled: true }]} />);
  expect(alphaOption()).toHaveAttribute('aria-disabled', 'true');
  expect.soft(input).not.toHaveAttribute('aria-activedescendant');
  fireEvent.mouseEnter(alphaOption());
  fireEvent.click(alphaOption());
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onChange).not.toHaveBeenCalled();
});

it('scrolls only the active option when refreshed options move it in a long list', () => {
  const first = { value: '1', label: 'Option 1' };
  const rest = Array.from({ length: 19 }, (_, index) => ({ value: String(index + 2), label: `Option ${index + 2}` }));
  const props = { value: null, onChange: vi.fn() };
  const scrollIntoView = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });

  try {
    const { rerender } = render(<Combobox {...props} options={[first, ...rest]} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    const input = screen.getByRole('textbox');
    const active = screen.getByRole('option', { name: first.label });
    const originalId = active.id;
    expect(input).toHaveAttribute('aria-activedescendant', originalId);
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    expect(scrollIntoView.mock.contexts[0]).toBe(active);
    scrollIntoView.mockClear();

    rerender(<Combobox {...props} options={[...rest, first]} />);

    expect(input).toHaveFocus();
    expect(active.id).not.toBe(originalId);
    expect(input).toHaveAttribute('aria-activedescendant', active.id);
    expect(document.getElementById(active.id)).toBe(active);
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    expect(scrollIntoView.mock.contexts[0]).toBe(active);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

describe('Combobox accessible labels', () => {
  it('uses its configured listbox label and empty text', () => {
    render(
      <Combobox
        options={[]}
        value={null}
        onChange={() => {}}
        placeholder="Choose an option"
        listboxLabel="Available options"
        emptyText="No matching options"
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));

    expect(screen.getByRole('listbox', { name: 'Available options' })).toBeInTheDocument();
    expect(screen.getByText('No matching options')).toBeInTheDocument();
  });
});

it('closes and clears the search when disabled while open, blocking further selection', () => {
  const onChange = vi.fn();
  const picker = (disabled: boolean) => <Combobox disabled={disabled} options={[{ value: 'release', label: 'Release' }]}
    value={null} onChange={onChange} />;
  const { rerender } = render(picker(false));
  const trigger = screen.getByRole('combobox');
  fireEvent.click(trigger);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Rel' } });
  const option = screen.getByRole('option', { name: 'Release' });

  rerender(picker(true));
  fireEvent.click(option);
  expect(onChange).not.toHaveBeenCalled();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('listbox')).toBeNull();

  rerender(picker(false));
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  expect(screen.getByRole('textbox')).toHaveValue('');
  fireEvent.click(screen.getByRole('option', { name: 'Release' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith('release');
});

describe('Combobox filterOptions (#821 fix1)', () => {
  const OPTIONS = [
    { value: 'voc-12', label: 'VOC-12 · 로그인 오류' },
    { value: 'voc-13', label: 'VOC-13 · 결제 화면이 느림' },
  ];

  it('with filterOptions={false}, an option whose label does not contain the typed text is still listed', () => {
    render(
      <Combobox
        options={OPTIONS}
        value={null}
        onChange={() => {}}
        filterOptions={false}
        listboxLabel="옵션"
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.change(screen.getByPlaceholderText('검색…'), { target: { value: ' voc-12 ' } });

    // The padded search matches no label substring; the server-searched row
    // must still be listed exactly as returned.
    expect(screen.getByRole('option', { name: 'VOC-12 · 로그인 오류' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'VOC-13 · 결제 화면이 느림' })).toBeInTheDocument();
  });

  it('defaults to client-filtering option labels by the typed search', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} listboxLabel="옵션" />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.change(screen.getByPlaceholderText('검색…'), { target: { value: ' voc-12 ' } });

    expect(screen.queryByRole('option', { name: 'VOC-12 · 로그인 오류' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: 'VOC-13 · 결제 화면이 느림' }),
    ).not.toBeInTheDocument();
  });
});

it('shows a selected label outside the current page and owns loading/more controls (#2028 SHE-17)', () => {
  const load = vi.fn();
  const view = render(<Combobox options={[]} value="saved" getLabel={() => 'Saved label'} onChange={() => {}} hasMore onLoadMore={load} moreLabel="More" loadingText="Loading" />);
  expect(screen.getByRole('combobox')).toHaveTextContent('Saved label');
  fireEvent.click(screen.getByRole('combobox'));
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  expect(load).toHaveBeenCalledOnce();
  view.rerender(<Combobox options={[]} value="saved" getLabel={() => 'Saved label'} onChange={() => {}} hasMore onLoadMore={load} loading loadingText="Loading" />);
  expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('button', { name: 'Loading' })).toBeDisabled();
});

it('keeps the selected content in the value colour while searching outside the current options', () => {
  const view = render(
    <Combobox options={[{ value: 'owner', label: '한지우' }]} value="owner" onChange={() => {}}
      selectedContent={<span>한지우</span>} />,
  );
  const trigger = screen.getByRole('combobox');
  expect(trigger).not.toHaveClass('text-text-muted');
  fireEvent.click(trigger);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '김민준' } });
  view.rerender(<Combobox options={[]} value="owner" onChange={() => {}} selectedContent={<span>한지우</span>} />);

  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(trigger).toHaveTextContent('한지우');
  expect(trigger).toHaveClass('text-text-primary');
  expect(trigger).not.toHaveClass('text-text-muted');
});

it('scrolls the active option into view as arrows move through a long list', () => {
  const options = Array.from({ length: 20 }, (_, index) => ({ value: String(index), label: `Option ${index + 1}` }));
  render(<Combobox options={options} value={null} onChange={() => {}} />);
  fireEvent.click(screen.getByRole('combobox'));
  const input = screen.getByRole('textbox');
  const last = screen.getByRole('option', { name: 'Option 20' });
  const scrollIntoView = vi.fn();
  Object.defineProperty(last, 'scrollIntoView', { value: scrollIntoView });
  for (const option of options) {
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: option.label }).id);
  }
  expect(input).toHaveFocus();
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
});

// #2215: the Enter that confirms a Korean composition is not a selection (useImeEnterGuard).
describe('Combobox IME Enter guard (#2215)', () => {
  const OPTIONS = [{ value: 'a', label: '가나' }, { value: 'b', label: '다라' }];
  function openSearch(onChange: (value: string) => void) {
    render(<Combobox options={OPTIONS} value={null} onChange={onChange} listboxLabel="옵션" />);
    fireEvent.click(screen.getByRole('combobox'));
    const search = screen.getByPlaceholderText('검색…');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    return search;
  }
  function enter(target: HTMLElement, init: { isComposing?: boolean; keyCode?: number } = {}) {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: init.isComposing === true });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    fireEvent(target, event);
  }

  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229', { keyCode: 229 }],
  ])('does not select on a composition Enter (%s), and the next plain Enter selects', (_label, init) => {
    const onChange = vi.fn();
    const search = openSearch(onChange);
    enter(search, init);
    expect(onChange).not.toHaveBeenCalled();
    enter(search);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('does not select on the Enter Safari sends right after compositionend', () => {
    const onChange = vi.fn();
    const search = openSearch(onChange);
    fireEvent.compositionStart(search);
    fireEvent.compositionEnd(search);
    enter(search);
    expect(onChange).not.toHaveBeenCalled();
    enter(search);
    expect(onChange).toHaveBeenCalledWith('a');
  });
});
