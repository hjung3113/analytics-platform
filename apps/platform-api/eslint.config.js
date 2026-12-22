import { featureServerPreset } from '@ap/eslint-config';

export default [
  ...featureServerPreset,
  // `tsconfig.json` leaves the core entry out of the release image, so the project service cannot open it. Its own
  // project types it instead and the type-aware rules keep running on it.
  {
    files: ['src/entrypoints/core.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: './tsconfig.core.json', tsconfigRootDir: import.meta.dirname },
    },
  },
];
