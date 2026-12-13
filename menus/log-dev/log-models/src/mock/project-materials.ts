import { randomUuidV4, type FieldError, type UploadFileProfile } from '@ap/contracts';
import { MockActionInvalid, MockActionNotFound, type UploadContent } from '@ap/mock-server';
import { isUuid, PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, projectMaterialDeleteReason, reasonNamesFile, type ProjectMaterial, type ProjectMaterials } from '../endpoints';

type Params = Record<string, unknown>;
type Operation = 'projectMaterialAttach' | 'projectMaterialDelete';
type Material = { row: ProjectMaterial; projectId: string; deletion?: { eventId: string; reason: string; actorId: string; deletedAt: string } };
type Uploads = {
  readUpload?(id: string, profile?: UploadFileProfile): UploadContent | null;
  claimUploads?(ids: readonly string[]): void;
};

const materials = new Map<string, Material>();
export const seedProjectMaterial = (projectId: string, row: ProjectMaterial) => materials.set(row.id, { projectId, row });
export const resetProjectMaterials = () => materials.clear();
export const isProjectMaterialAction = (name: string): name is Operation => name === 'projectMaterialAttach' || name === 'projectMaterialDelete';

export function mockProjectMaterialActivityTimestamps(projectId: string): string[] {
  const times: string[] = [];
  for (const file of materials.values()) {
    if (file.projectId !== projectId) continue;
    times.push(file.row.linkedAt);
    if (file.deletion) times.push(file.deletion.deletedAt);
  }
  return times;
}

export function readProjectMaterials(projectId: string): ProjectMaterials {
  return { rows: [...materials.values()]
    .filter(file => file.projectId === projectId && !file.deletion)
    .map(file => file.row)
    .sort((a, b) => a.linkedAt.localeCompare(b.linkedAt) || a.id.localeCompare(b.id)) };
}

const field = (path: string[], code: string): FieldError => ({ path, code });
function uuidErrors(path: string[], value: unknown): FieldError[] {
  if (typeof value !== 'string') return [field(path, 'required')];
  return isUuid(value) ? [] : [field(path, 'malformed')];
}

export function validateProjectMaterialAction(name: Operation, input: Params): FieldError[] {
  const errors = uuidErrors(['projectId'], input.projectId);
  if (name === 'projectMaterialDelete') {
    const reason = projectMaterialDeleteReason.safeParse(input.reason);
    const reasonErrors = reason.success ? [] : reason.error.issues.map(issue => field(['reason'], issue.message));
    return [...errors, ...uuidErrors(['attachmentId'], input.attachmentId), ...reasonErrors];
  }
  const ids = input.attachmentIds;
  if (!Array.isArray(ids) || !ids.length) return [...errors, field(['attachmentIds'], 'required')];
  if (ids.length > PROJECT_MATERIALS_PER_ATTACH) errors.push(field(['attachmentIds'], 'too_many'));
  for (const [index, id] of ids.entries()) {
    errors.push(...uuidErrors(['attachmentIds', String(index)], id));
  }
  if (errors.length === 0 && new Set(ids.map(id => id.toLowerCase())).size !== ids.length) errors.push(field(['attachmentIds'], 'duplicate'));
  return errors;
}

export function writeProjectMaterials(name: Operation, input: Params, actorId: string, projectId: string | undefined, uploads: Uploads) {
  if (!projectId) throw new MockActionNotFound();
  if (name === 'projectMaterialDelete') {
    const attachmentId = String(input.attachmentId).toLowerCase();
    const file = materials.get(attachmentId);
    if (!file || file.projectId !== projectId || file.deletion) throw new MockActionNotFound();
    const reason = projectMaterialDeleteReason.parse(input.reason);
    if (reasonNamesFile(reason, file.row.name)) throw new MockActionInvalid([field(['reason'], 'contains_file_name')]);
    const eventId = randomUuidV4();
    file.deletion = { eventId, reason, actorId, deletedAt: new Date().toISOString() };
    return { data: { eventId, attachmentId }, version: null };
  }

  const linkedAt = new Date().toISOString();
  const linked = (input.attachmentIds as string[]).map((id, index): ProjectMaterial => {
    const file = uploads.readUpload?.(id.toLowerCase(), PROJECT_MATERIAL_UPLOAD_PROFILE);
    if (!file) throw new MockActionInvalid([field(['attachmentIds', String(index)], 'invalid')]);
    return { id: file.id, name: file.name, mimeType: file.mimeType, sizeBytes: file.size, uploadedByActorId: actorId, linkedAt };
  });
  const attachmentIds = linked.map(file => file.id);
  uploads.claimUploads?.(attachmentIds);
  for (const row of linked) materials.set(row.id, { projectId, row });
  return { data: { attachmentIds }, version: null };
}
