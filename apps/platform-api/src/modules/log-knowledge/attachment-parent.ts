// The `knowledge_item` attachment parent (#3808 f): who may read a 지식 Item file. Read right = the right to read the Item
// itself: `platform:view` and the Item exists in the actor's workspace and is visible to the actor (`visibleItemSql`, the
// rule of `itemDetail`). An archived Item's files stay readable by its readers, as its detail does. Another workspace's
// Item, a hidden Item, an unknown id and a missing `platform:view` all answer `permission.denied`; nothing here consults
// VOC, Round or issue rights. `recordRead` writes one body-free `attachment_read` audit row; the Attachments read gate
// `admitRead` calls it once per read, after `assertCanRead` and before any byte leaves (ATT-12); this module never calls it. The
// write right (`knowledge.item.publish`) is the `itemAttachFiles` action's.

import { sql } from 'drizzle-orm';

import { HttpError } from '../../lib/errors.js';
import type { AttachmentParentReader } from '../attachments/index.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogKnowledgeDeps } from './deps.js';
import { viewerOf, visibleItemSql } from './repositories/access-visibility.js';

const audit = createAuditService();

export function knowledgeItemAttachmentParent(deps: Pick<LogKnowledgeDeps, 'db' | 'checkService'>): AttachmentParentReader {
  const denied = () => new HttpError('permission.denied', 'attachment not accessible to caller');
  return {
    kind: 'knowledge_item',
    async assertCanRead({ actor, row }) {
      if (!row.parent_id) throw denied();
      if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view'))) throw denied();
      const { rows } = await deps.db.execute<{ visible: boolean }>(
        sql`select ${visibleItemSql(viewerOf(actor), sql`${row.parent_id}::uuid`)} as visible`,
      );
      if (rows[0]?.visible !== true) throw denied();
    },
    // Ids and the way of reading only: the filename can hold PII (ATT-04) and the bytes never enter audit.
    async recordRead({ actor, attachmentId, row, via }) {
      if (!row.parent_id) throw denied();
      const entry = {
        workspace_id: actor.workspace_id,
        actor_id: actor.actor_id,
        event_type: 'attachment_read',
        subject_type: 'attachment',
        subject_id: attachmentId,
        summary: 'attachment read',
        detail: { attachment_id: attachmentId, parent_kind: 'knowledge_item', parent_id: row.parent_id, via },
      } as const;
      // Its own transaction, committed before any byte is served: a read is recorded even if the transfer then fails.
      await deps.db.transaction((own) => audit.record(own, entry));
    },
  };
}
