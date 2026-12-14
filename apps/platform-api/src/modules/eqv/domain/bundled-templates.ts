// The EV Templates the package ships, as the rows `eqv.bundledTemplates` answers (#1658 Sample Window·Fleet PR). `@eqv/core` owns the id list
// (`BUNDLED_TEMPLATE_IDS`); the documents are a generated copy (`bundled-templates-data.ts`) that `__tests__/bundled-templates.test.ts`
// keeps equal to the asset files. Parsed once: the rows are never modified.
import { BUNDLED_TEMPLATE_IDS, type TemplateDocument } from '@eqv/core';

import { BUNDLED_TEMPLATE_JSON } from './bundled-templates-data.js';

function buildBundledTemplateRows() {
  return [...BUNDLED_TEMPLATE_IDS].sort().map((templateId) => {
    const json = BUNDLED_TEMPLATE_JSON[templateId];
    if (json === undefined) throw new Error(`bundled template ${templateId} has no document`);
    // Generated from packages/eqv/assets/templates/*.template.json and verified against layoutDocumentSchema in bundled-templates.test.ts.
    const document = JSON.parse(json) as TemplateDocument;
    return { templateId, name: String(document.name), document };
  });
}

export type BundledTemplateRow = ReturnType<typeof buildBundledTemplateRows>[number];

let rows: ReturnType<typeof buildBundledTemplateRows> | null = null;

export function bundledTemplateRows() {
  rows ??= buildBundledTemplateRows();
  return rows;
}
