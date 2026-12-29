// Filter fields of the knowledge draft list (#1198 a). Wire shape and parser are the catalog's (`parseCatalogFilters`,
// ADR-0105); only the fields differ.

import { DRAFT_ORIGINS, DRAFT_PROPOSAL_TYPES, DRAFT_STATUSES } from '@ap/feature-shared/enums';

import type { CatalogFilterFieldSpec } from '../../../lib/list-params/catalog-filters.js';

const SCALAR_OPS = ['in', 'notIn'] as const;
const enumField = (allowed: readonly string[]): CatalogFilterFieldSpec => ({
  ops: SCALAR_OPS,
  multiple: true,
  cell: 'scalar',
  values: 'enum',
  allowed,
});

export const DRAFT_FILTER_SPECS = {
  status: enumField(DRAFT_STATUSES),
  origin: enumField(DRAFT_ORIGINS),
  proposalType: enumField(DRAFT_PROPOSAL_TYPES),
  ownerModelId: { ops: SCALAR_OPS, multiple: true, cell: 'scalar', values: 'uuid' },
} as const satisfies Record<string, CatalogFilterFieldSpec>;
