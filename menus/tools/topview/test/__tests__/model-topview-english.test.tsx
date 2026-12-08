// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { layoutRevision, validateLayout } from '@eqv/core';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import ModelTopViewBody from '../../src/model-topview-body';
import { ModelTopView } from '../../src/model-topview';

// The model profile shows this Top View inside menu-log-knowledge; in English mode its controls and notes must be English too (#3761).
const document = JSON.parse(readFileSync(resolve(process.cwd(), '../../../menus/log-dev/log-knowledge/src/mock/topview-fixture.json'), 'utf8')) as unknown;
const HANGUL = /[ㄱ-ㆎ가-힣]/;
const inEnglish = (ui: React.ReactElement) => render(<I18nProvider>{ui}</I18nProvider>);

beforeEach(() => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', storage);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ModelTopView in English mode', () => {
  it('names the zoom controls and the disclosure in English', async () => {
    const result = validateLayout(document);
    if (!result.ok) throw new Error('fixture invalid');
    const { container } = inEnglish(<ModelTopViewBody layoutId="sample-layout" revision={await layoutRevision(result.layout)} document={document} />);
    expect(screen.getByRole('status').textContent).toBe('Checking the Revision');
    await waitFor(() => expect(container.querySelector('svg')).not.toBeNull(), { timeout: 5000 });
    for (const name of ['Zoom in', 'Zoom out', 'Fit']) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.getByText('Schematic · not from measurements · not a manufacturer drawing')).toBeTruthy();
    expect(HANGUL.test(container.textContent ?? '')).toBe(false);
  });

  it('says the Revision mismatch in English', async () => {
    const { container } = inEnglish(<ModelTopViewBody layoutId="x" revision={`sha256:${'0'.repeat(64)}`} document={{ kind: 'nope' }} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Top View needs the same Revision');
    expect(HANGUL.test(container.textContent ?? '')).toBe(false);
  });

  it('says the Revision check and the loading line in English', async () => {
    const { container } = inEnglish(<ModelTopView layoutId="x" revision={`sha256:${'0'.repeat(64)}`} document={{}} />);
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    expect(HANGUL.test(container.textContent ?? '')).toBe(false);
    expect(await screen.findByRole('alert', {}, { timeout: 8000 })).toBeTruthy();
  });
});
