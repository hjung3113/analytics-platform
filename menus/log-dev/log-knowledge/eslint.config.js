import { defineConfig } from 'eslint/config';
import { menu, featureBridgeMenuPreset } from '@ap/eslint-config';

const lifecycleAdapter = 'src/pages/MissingModelRegistration.tsx';
export default defineConfig(
  { ignores: [lifecycleAdapter], extends: [menu] },
  { files: [lifecycleAdapter], extends: [featureBridgeMenuPreset] },
);
