import { index, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { actors, workspaces } from './core.js';
import { platformSchema } from './platform.js';

export const shareSnapshots = platformSchema.table(
  'share_snapshots',
  {
    id: varchar('id', { length: 16 }).primaryKey(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
    menuId: text('menu_id').notNull(),
    href: text('href').notNull(),
    issuerId: uuid('issuer_id').notNull().references(() => actors.id),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('share_snapshots_expiry_idx').on(t.workspaceId, t.expiresAt),
    index('share_snapshots_issuer_idx').on(t.workspaceId, t.issuerId),
  ],
);
