import { hostModuleDir, shell } from '@ap/eslint-config';

// The fixture module (ADR-0053) is a directory, not a package: it sees only @ap/contracts and @ap/ui and stays inside its root.
// Design files are excluded from tsconfig.build.json and never shipped; commandPalette.design.ts extends @ap/ui's unexported searchPopup.design.ts.
export default [
  ...shell,
  ...hostModuleDir('src/__fixtures__/module-fixture'),
  {
    files: ['src/routing/commandPalette.design.ts'],
    rules: { 'ap/no-relative-package-escape': 'off' },
  },
];
