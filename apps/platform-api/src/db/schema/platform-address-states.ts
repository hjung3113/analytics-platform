import { index, primaryKey, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { workspaces } from './core.js';
import { platformSchema } from './platform.js';

export const addressStates = platformSchema.table(
  'address_states',
  {
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    id: varchar('id', { length: 16 }).notNull(),
    menuId: text('menu_id').notNull(),
    href: text('href').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    index('address_states_expiry_idx').on(t.workspaceId, t.lastUsedAt),
  ],
);
