export type ActorDirectoryState = 'pending' | 'ready' | 'failed';

export function classifyActorDirectory(query: {
  isError?: boolean | undefined;
  isPending?: boolean | undefined;
  status?: string | undefined;
}): ActorDirectoryState {
  if (query.isError === true || query.status === 'error') return 'failed';
  if (query.isPending === true || query.status === 'pending') return 'pending';
  return 'ready';
}
