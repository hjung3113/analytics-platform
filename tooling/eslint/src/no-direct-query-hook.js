import { PACKAGE_PREFIX } from './prefix.js';

// #5016: Direct TanStack Query read hooks bypass the shared content-read / check-read contract.
// Use `useContentQuery` / `useContentInfiniteQuery` / `useContentQueries` for screen content,
// or `useCheckQuery` / `useCheckInfiniteQuery` / `useCheckQueries` for permission/eligibility/candidate checks.
const BANNED_IMPORTS = new Set(['useQuery', 'useInfiniteQuery', 'useQueries']);
const BRIDGE_CORE = `${PACKAGE_PREFIX}feature-screens/global-screens/core`;

function isBannedName(name) {
  return BANNED_IMPORTS.has(name) || name.startsWith('useSuspense');
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'forbid importing TanStack Query read hooks directly; use the shared content/check read hooks',
    },
    messages: {
      directHook:
        `Do not import '{{name}}' from '@tanstack/react-query' directly (#5016). Use useContentQuery/useContentInfiniteQuery/useContentQueries for screen content or useCheckQuery/useCheckInfiniteQuery/useCheckQueries for checks (lib/query/use-read.ts or ${BRIDGE_CORE}).`,
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        if (node.source.value !== '@tanstack/react-query') return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') continue;
          if (specifier.importKind === 'type') continue;
          const importedName = specifier.imported.type === 'Identifier'
            ? specifier.imported.name
            : String(specifier.imported.value);
          if (isBannedName(importedName)) {
            context.report({ node: specifier, messageId: 'directHook', data: { name: importedName } });
          }
        }
      },
    };
  },
};
