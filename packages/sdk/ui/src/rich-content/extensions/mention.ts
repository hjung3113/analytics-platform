import { Node, mergeAttributes } from '@tiptap/core';
import { mentionLabel } from '../node-labels';

/** Stored mention attributes: only the actor id. The display name is resolved at view time. */
export interface MentionAttrs {
  actor_id: string;
}

export interface MentionOptions {
  /** Display name for an actor id; `null`/`undefined` shows the neutral fallback, never the id. */
  label: (actorId: string) => string | null | undefined;
}

export const Mention = Node.create<MentionOptions>({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addOptions() {
    return { label: () => null };
  },
  addAttributes() {
    return {
      actor_id: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-type="mention"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes({ 'data-type': 'mention', class: 'mention-chip' }, HTMLAttributes),
      mentionLabel(HTMLAttributes.actor_id, this.options.label),
    ];
  },
});
