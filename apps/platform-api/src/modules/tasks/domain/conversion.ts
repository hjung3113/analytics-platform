import type {
  EntityLinkEntityType,
  EntityLinkRelationType,
  TaskRequestSourceType,
  TaskRequestStatus,
} from '@ap/feature-shared';

type LinkSource = {
  source_type: EntityLinkEntityType;
  relation_type: EntityLinkRelationType;
};

export function canConvertTaskRequest(status: TaskRequestStatus): boolean {
  return status === 'approved';
}

export function isSameTaskManagedSystem(sourceId: string, targetId: string): boolean {
  return sourceId === targetId;
}

export function isFindingTaskRequestSource(sourceType: TaskRequestSourceType): boolean {
  return sourceType === 'finding';
}

export function findRequestSourceFindingLink<Link extends LinkSource & { source_id: string }>(
  request: { source_type: TaskRequestSourceType; source_id: string },
  links: readonly Link[],
): Link | undefined {
  if (!isFindingTaskRequestSource(request.source_type)) return undefined;
  return links.find(
    (link) =>
      link.source_type === 'finding' &&
      link.source_id === request.source_id &&
      link.relation_type === 'requested_task',
  );
}

export function shouldPreserveVocLink(
  link: LinkSource,
  requiredRelation: 'evidence_of' | 'requested_task',
): boolean {
  return link.source_type === 'voc' && link.relation_type === requiredRelation;
}
