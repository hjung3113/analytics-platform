import { PACKAGE_PREFIX } from './prefix.js';

// #5016: Direct TanStack Query read hooks bypass the shared content-read / check-read contract.
// Use `useContentQuery` / `useContentInfiniteQuery` / `useContentQueries` for screen content,
// or `useCheckQuery` / `useCheckInfiniteQuery` / `useCheckQueries` for checks.
const BANNED_IMPORTS = new Set(['useQuery', 'useInfiniteQuery', 'useQueries']);
const BRIDGE_CORE = `${PACKAGE_PREFIX}feature-screens/global-screens/core`;
const SOURCE = '@tanstack/react-query';

function isBannedName(name) {
  return typeof name === 'string' && (BANNED_IMPORTS.has(name) || name.startsWith('useSuspense'));
}

function getStaticPropertyName(node, computed) {
  if (!computed) {
    return node.type === 'Identifier' ? node.name : null;
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

function resolveVariable(scope, name) {
  let current = scope;
  while (current) {
    const found = current.set.get(name);
    if (found) return found;
    current = current.upper;
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'forbid importing or re-exporting TanStack Query read hooks directly; use the shared content/check read hooks',
    },
    messages: {
      directHook:
        `Do not import or re-export '{{name}}' from '@tanstack/react-query' directly (#5016). Use useContentQuery/useContentInfiniteQuery/useContentQueries for screen content or useCheckQuery/useCheckInfiniteQuery/useCheckQueries for checks (lib/query/use-read.ts or ${BRIDGE_CORE}).`,
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode;
    const namespaceVars = new Set();

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        if (node.source.value !== SOURCE) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier') {
            if (specifier.importKind === 'type') continue;
            const importedName = specifier.imported.type === 'Identifier'
              ? specifier.imported.name
              : String(specifier.imported.value);
            if (isBannedName(importedName)) {
              context.report({ node: specifier, messageId: 'directHook', data: { name: importedName } });
            }
          } else if (
            specifier.type === 'ImportNamespaceSpecifier' ||
            specifier.type === 'ImportDefaultSpecifier'
          ) {
            for (const variable of sourceCode.getDeclaredVariables(specifier)) {
              namespaceVars.add(variable);
            }
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') return;
        if (!node.source || node.source.value !== SOURCE) return;
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === 'type') continue;
          const exportedFromSource = specifier.local.type === 'Identifier'
            ? specifier.local.name
            : String(specifier.local.value);
          if (isBannedName(exportedFromSource)) {
            context.report({ node: specifier, messageId: 'directHook', data: { name: exportedFromSource } });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === 'type') return;
        if (node.source.value !== SOURCE) return;
        context.report({ node, messageId: 'directHook', data: { name: '*' } });
      },
      MemberExpression(node) {
        if (namespaceVars.size === 0) return;
        if (node.object.type !== 'Identifier') return;
        const variable = resolveVariable(sourceCode.getScope(node), node.object.name);
        if (!variable || !namespaceVars.has(variable)) return;
        const propName = getStaticPropertyName(node.property, node.computed);
        if (isBannedName(propName)) {
          context.report({ node: node.property, messageId: 'directHook', data: { name: propName } });
        }
      },
      VariableDeclarator(node) {
        if (namespaceVars.size === 0) return;
        if (node.id.type !== 'ObjectPattern' || !node.init || node.init.type !== 'Identifier') return;
        const variable = resolveVariable(sourceCode.getScope(node), node.init.name);
        if (!variable || !namespaceVars.has(variable)) return;
        for (const prop of node.id.properties) {
          if (prop.type !== 'Property') continue;
          const keyName = getStaticPropertyName(prop.key, prop.computed);
          if (isBannedName(keyName)) {
            context.report({ node: prop.key, messageId: 'directHook', data: { name: keyName } });
          }
        }
      },
    };
  },
};
