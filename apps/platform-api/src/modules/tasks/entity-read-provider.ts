import {
  type PlatformEntityReadProvider,
  nullOnEntityReadRefusal,
} from '../platform-entity-read/index.js';
import type { TasksService } from './service.js';

export function createTaskEntityReadProvider(
  tasksService: Pick<TasksService, 'getTask'>,
): PlatformEntityReadProvider {
  return {
    type: 'task',
    extraFields: ['priority', 'managedSystemId', 'dueDate'],
    async read(actor, id) {
      try {
        const t = await tasksService.getTask({ actor, taskId: id });
        return {
          type: 'task',
          id: t.id,
          displayId: t.display_id,
          title: t.title,
          status: t.status,
          priority: t.priority,
          managedSystemId: t.primary_managed_system_id,
          dueDate: t.due_date,
        };
      } catch (error) {
        return nullOnEntityReadRefusal(error);
      }
    },
  };
}
