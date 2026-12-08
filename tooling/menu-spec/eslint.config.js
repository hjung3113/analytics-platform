import { tooling } from '@ap/eslint-config';

const [toolingLayer] = tooling;
export default [...tooling, { ...toolingLayer, files: ['menu-spec-status.mjs'] }];
