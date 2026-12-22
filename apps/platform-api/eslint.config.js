import { featureServerPreset } from '@ap/eslint-config';

export default [
  ...featureServerPreset,
  // `tsconfig.json` excludes the core entry to keep it out of the emitted `dist/` (its source is still in the deployed
  // package), so the project service cannot open it. Its own project types it instead and the type-aware rules keep
  // running on it.
  {
    files: ['src/entrypoints/core.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: './tsconfig.core.json', tsconfigRootDir: import.meta.dirname },
    },
  },
];
