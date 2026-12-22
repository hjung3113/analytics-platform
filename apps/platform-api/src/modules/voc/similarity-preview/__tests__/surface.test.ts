import { randomUUID } from 'node:crypto';

import { expect, it } from 'vitest';

import { VOC_SIMILARITY_PREVIEW_MAX_TEXT_BYTES } from '../constants.js';
import { createSimilarityPreviewService } from '../service.js';

it('judges the draft by the voc-description surface', async () => {
  // Only that surface accepts an uploaded image. The oversized text stops the draft right after the sanitizer, before
  // the service reads any of its dependencies.
  const doc = {
    type: 'doc',
    content: [
      { type: 'image', attrs: { id: randomUUID() } },
      { type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(VOC_SIMILARITY_PREVIEW_MAX_TEXT_BYTES + 1) }] },
    ],
  };
  const service = createSimilarityPreviewService({} as Parameters<typeof createSimilarityPreviewService>[0]);
  const draft = { primary_managed_system_id: randomUUID(), title: 'Draft', description_rich_content: doc };
  await expect(
    service.preview({ actor: {}, key: 'k', input: draft } as unknown as Parameters<typeof service.preview>[0]),
  ).rejects.toMatchObject({
    code: 'validation.failed',
    detail: { fields: [{ path: ['description_rich_content'], code: 'too_big' }] },
  });
});
