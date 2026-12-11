// The `knowledge_item` attachment parent (#3808 f): who may read a 지식 Item file. Read right = the right to read the Item
// itself: `platform:view` and the Item exists in the actor's workspace and is visible to the actor (`visibleItemSql`, the
// rule of `itemDetail`). An archived Item's files stay readable by its readers, as its detail does. Another workspace's
// Item, a hidden Item, an unknown id and a missing `platform:view` all answer `permission.denied`; nothing here consults
// VOC, Round or issue rights. `recordRead` writes one body-free `attachment_read` audit row; the Attachments read gate
// `admitRead` calls it once per read, after `assertCanRead` and before any byte leaves (ATT-12); this module never calls it. The
// write right (`knowledge.item.publish`) is the `itemAttachFiles` action's.

import { sql } from 'drizzle-orm';

import { HttpError } from '../../lib/errors.js';
import { type AttachmentParentReader, recordAttachmentRead } from '../attachments/index.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogKnowledgeDeps } from './deps.js';
import { viewerOf, visibleItemSql } from './repositories/access-visibility.js';

export function knowledgeItemAttachmentParent(deps: Pick<LogKnowledgeDeps, 'db' | 'checkService'>): AttachmentParentReader {
  const denied = () => new HttpError('permission.denied', 'attachment not accessible to caller');
  return {
    kind: 'knowledge_item',
    async assertCanRead({ actor, row, tx }) {
      if (!row.parent_id) throw denied();
      if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view', ...(tx ? [{ tx }] as const : [])))) throw denied();
      const { rows } = await (tx ?? deps.db).execute<{ visible: boolean }>(
        sql`select ${visibleItemSql(viewerOf(actor), sql`${row.parent_id}::uuid`)} as visible`,
      );
      if (rows[0]?.visible !== true) throw denied();
    },
    // The Attachments module's one writer: ids and the way of reading only, never the file name (ATT-04, ATT-12).
    recordRead: (input) => recordAttachmentRead(deps.db, 'knowledge_item', input),
  };
}
