import { isRecord, type AddressStateStore } from '@ap/contracts';
import { createMockAddressStateServer } from '@ap/mock-server';

declare const __AP_MOCK_ADDRESS_MIDDLEWARE__: boolean;

export const MOCK_ADDRESS_STATE_PATH = '__mock/address-states';
export type MockAddressCommand = { op: 'put'; href: string; id?: string } | { op: 'open'; id: string };
const workspaceId = 'mock';
const standaloneServer = createMockAddressStateServer();

export function mockAddressStates(userId: () => string): AddressStateStore {
  // Tests and static mock builds have no Vite middleware. The Kernel's local tier covers reloads there.
  if (!__AP_MOCK_ADDRESS_MIDDLEWARE__) return standaloneServer.connect(() => ({ workspaceId, userId: userId() }));

  const endpoint = import.meta.env.BASE_URL + MOCK_ADDRESS_STATE_PATH;
  async function send<T>(command: MockAddressCommand, signal?: AbortSignal): Promise<T> {
    const response = await fetch(endpoint, {
      method: 'POST',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Mock-Actor': userId() },
      body: JSON.stringify(command),
      signal,
    });
    if (!response.ok) throw new Error('Mock address state request failed');
    const result: unknown = await response.json();
    if (!isRecord(result) || typeof result.ok !== 'boolean'
      || (result.ok ? !isRecord(result.value) : typeof result.reason !== 'string')) {
      throw new Error('Invalid mock address state response');
    }
    return result as T;
  }
  return {
    put: (href, options) => send({ op: 'put', href, id: options?.id }, options?.signal),
    open: (id, signal) => send({ op: 'open', id }, signal),
  };
}
