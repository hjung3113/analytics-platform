import { MODULE_EVENT_KINDS } from './item-vocabulary.js';

export const CONCEPT_KINDS = MODULE_EVENT_KINDS;
export const CONCEPT_RELATIONS = ['equivalent', 'related'] as const;
export const CONCEPT_REVIEW_STATES = ['proposed', 'confirmed', 'rejected'] as const;
export const CONCEPT_ORIGINS = ['human', 'similarity'] as const;
