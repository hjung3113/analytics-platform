// Feature path map (node). The one place the tools learn where the screen apps and packages live; keep in step with
// paths.sh. Values are repository-root relative. The repository root is two levels above this file (ops/platform-api/).
// Feature documents follow platform subject ownership (#1101); historical prototype lint coverage is retained.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FEATURE_OPS = 'ops/platform-api';
export const FEATURE_BACKEND = 'apps/platform-api';
export const FEATURE_FRONTEND = 'packages/feature/screens';
// The platform assembly that serves the feature screens in real mode (ADR-0097); app-preview.py previews it.
export const PLATFORM_FRONTEND = 'apps/platform-web';
export const FEATURE_SHARED = 'packages/feature/shared';
// The feature UI primitives (the former @ap/feature-ui package, merged in #2211) are a subtree of the screens package; the path is kept for the import rules that scope to it.
export const FEATURE_UI = `${FEATURE_FRONTEND}/src/ui`;
export const FEATURE_DOCS = [
  'docs/product/features',
  'docs/architecture/platform-api',
  'docs/design/features',
  'docs/design/history/feedbackops-prototype',
  'docs/user-guide/features',
  'docs/user-guide/history/feedbackops',
  'docs/adr/history/feedbackops',
  'docs/integration/history/feedbackops-local-development.md',
  'docs/integration/feature-code-index.md',
  'docs/agents/feature-implementation.md',
];
export const FEATURE_PACKAGE_DIRS = [FEATURE_BACKEND, FEATURE_FRONTEND, FEATURE_SHARED];
// Where Biome looks: the tool package itself, the moved architecture gates (#4464) and the docs (design-prototype .jsx is Biome-checked).
// platform-api and feature-shared lint with ESLint since #1102 a, feature-screens (with src/ui) since #1102 b (their `lint` scripts).
export const FEATURE_BIOME_SCOPE = [FEATURE_OPS, 'tooling/architecture', ...FEATURE_DOCS];

// FEATURE_PATHS_REPO_ROOT is for the fixture tests only (they build a throwaway tree laid out by this map).
export const REPO_ROOT = process.env.FEATURE_PATHS_REPO_ROOT
  ? resolve(process.env.FEATURE_PATHS_REPO_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OPS_ROOT = join(REPO_ROOT, FEATURE_OPS);
export const featurePath = (...segments) => join(REPO_ROOT, ...segments);
