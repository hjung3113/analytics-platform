import { act, cleanup, render } from '@testing-library/react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { addressStateId } from '@ap/contracts';
import { getRole, setRole } from '@ap/mock-server';
import { expect, it } from 'vitest';
import { registry } from '../../menus';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { createAssembly } from '../mock-assembly';

it('clears only the mock role that departed through the adapter subscription', async () => {
  const previousRole = getRole();
  const href = '/mars/hw-time?v=1&scopeId=MEM';
  const key = (userId: string) => 'platform:address-state:v1:' + JSON.stringify([window.location.origin + '/', userId]) + ':' + addressStateId(href);
  const pending = JSON.stringify({ href, usedAt: Date.now(), acknowledgedAt: null, pending: true });
  try {
    setRole('engineer');
    const assembly = await createAssembly({ registry });
    if (!('adapter' in assembly)) throw new Error('Expected the mock adapter');
    render(<I18nProvider><PlatformProvider registry={registry} equipmentAxes={EQUIPMENT_AXES} adapter={assembly.adapter} addressMode={assembly.addressMode} addressStates={assembly.addressStates}><div /></PlatformProvider></I18nProvider>);
    localStorage.setItem(key('engineer'), pending);
    localStorage.setItem(key('admin'), pending);
    act(() => setRole('admin'));
    expect(assembly.adapter.session().user.id).toBe('admin');
    expect(localStorage.getItem(key('engineer'))).toBeNull();
    expect(localStorage.getItem(key('admin'))).toBe(pending);
  } finally {
    cleanup();
    setRole(previousRole);
    localStorage.removeItem(key('engineer'));
    localStorage.removeItem(key('admin'));
  }
});
