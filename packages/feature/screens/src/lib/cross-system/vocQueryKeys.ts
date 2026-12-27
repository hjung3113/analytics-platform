export type VocConversationKind = 'public_update' | 'reporter_reply' | 'internal_comment';

export function normalizeVocId(id: string): string {
  return id.toLowerCase();
}

export function vocDetailQueryKey<T extends string | null | undefined>(id: T): readonly ['voc', T] {
  return ['voc', (typeof id === 'string' ? normalizeVocId(id) : id) as T] as const;
}

export function vocPublicQueryKey(id: string): readonly ['voc-public', string] {
  return ['voc-public', normalizeVocId(id)] as const;
}

export function vocConversationPrefixKey(id: string): readonly ['voc-conversation', string] {
  return ['voc-conversation', normalizeVocId(id)] as const;
}

export function vocConversationQueryKey(
  id: string,
  kind?: VocConversationKind,
): readonly ['voc-conversation', string, VocConversationKind | undefined] {
  return ['voc-conversation', normalizeVocId(id), kind] as const;
}
