/** Project materials use the standard document and image upload intake. */
export const PROJECT_MATERIAL_UPLOAD_PROFILE = 'default';
export const PROJECT_MATERIALS_PER_ATTACH = 10;

export interface ProjectMaterial {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  uploadedByActorId: string;
  linkedAt: string;
}

export interface ProjectMaterials {
  rows: ProjectMaterial[];
}
