import fs from 'node:fs';
import path from 'node:path';

// #5016: Direct TanStack Query read hook uses bypass the shared read contract.
// Existing legacy files are pinned by exact per-file use count in a text allowlist
// (same `<relative-path> <count>` format as `api-unparsed-allowlist.txt`) that may only shrink.
const BANNED_IMPORTS = new Set(['useQuery', 'useInfiniteQuery', 'useQueries', 'usePrefetchQuery', 'usePrefetchInfiniteQuery']);
const SOURCE = '@tanstack/react-query';

function isBannedName(name) {
  return typeof name === 'string' && (BANNED_IMPORTS.has(name) || name.startsWith('useSuspense'));
}

const allowlistCache = new Map();

/**
 * Parses a `<relative-path> <count>` allowlist file (same format as `api-unparsed-allowlist.txt`).
 * @param {string} text
 * @param {string} label
 * @returns {Map<string, number>}
 */
export function parseDirectQueryHookAllowlist(text, label = 'allowlist') {
  const entries = new Map();
  for (const [index, line] of text.split('\n').entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^(.+?)\s+(\d+)$/.exec(trimmed);
    if (!match) {
      throw new Error(`${label}:${index + 1}: malformed allowlist line: ${line}`);
    }
    const file = match[1];
    const count = Number(match[2]);
    if (count <= 0) {
      throw new Error(`${label}:${index + 1}: allowlist count must be >= 1, got ${count}`);
    }
    if (entries.has(file)) {
      throw new Error(`${label}:${index + 1}: duplicate allowlist entry for ${file}`);
    }
    entries.set(file, count);
  }
  return entries;
}

function loadAllowlist(cwd, allowlistFile) {
  if (!allowlistFile) return null;
  const resolved = path.resolve(cwd, allowlistFile);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  const cached = allowlistCache.get(resolved);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.entries;
  const entries = parseDirectQueryHookAllowlist(fs.readFileSync(resolved, 'utf8'), resolved);
  allowlistCache.set(resolved, { mtimeMs: stat.mtimeMs, entries });
  return entries;
}

/** @satisfies {import('eslint').JSRuleDefinition} */
const noDirectQueryHook = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'forbid direct uses of TanStack Query read hooks outside the shrinking legacy allowlist; refuse namespace, default and re-export forms',
    },
    messages: {
      directHook:
        "Do not use '{{name}}' from '@tanstack/react-query' directly (#5016). Use the shared screen read hooks or delegate the read to its owning screen from the bridge.",
      hookReference:
        "Do not pass '{{name}}' from '@tanstack/react-query' around (#5016). Use the shared screen read hooks or delegate the read to its owning screen from the bridge.",
      dynamicImport:
        "Import named helpers from '@tanstack/react-query' instead of loading the module object (#5016).",
      namespaceImport:
        "Do not use a namespace import from '@tanstack/react-query' (#5016). Import named non-read helpers.",
      defaultImport:
        "Do not use a default import from '@tanstack/react-query' (#5016). Import named non-read helpers.",
      reExport:
        "Do not re-export '{{name}}' from '@tanstack/react-query' (#5016). Use the shared screen read hooks in the owning screen.",
      allowlistExceeded:
        "'{{file}}' has {{actual}} direct '@tanstack/react-query' read hook use(s) ('{{name}}'), exceeding allowlisted {{pinned}} in {{allowlist}} (#5016). Use the shared screen read hooks or delegate the read to its owning screen from the bridge.",
      allowlistStale:
        "'{{file}}' has {{actual}} direct '@tanstack/react-query' read hook use(s) but {{allowlist}} pins {{pinned}} (#5016). Shrink or remove the entry so the allowlist cannot grow back.",
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowlistFile: { type: 'string' },
          checkStale: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const sourceCode = context.sourceCode;
    const allowlistFile = context.options[0]?.allowlistFile;
    const checkStale = context.options[0]?.checkStale === true;
    const uses = [];

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        if (node.source.value !== SOURCE) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') {
            context.report({ node: specifier, messageId: 'namespaceImport' });
          } else if (specifier.type === 'ImportDefaultSpecifier') {
            context.report({ node: specifier, messageId: 'defaultImport' });
          } else if (specifier.type === 'ImportSpecifier') {
            if (specifier.importKind === 'type') continue;
            const importedName =
              specifier.imported.type === 'Identifier'
                ? specifier.imported.name
                : String(specifier.imported.value);
            if (!isBannedName(importedName)) continue;

            const refs = sourceCode.getDeclaredVariables(specifier).flatMap((variable) => variable.references);
            for (const { identifier: id } of refs) {
              if (id.parent.type === 'CallExpression' && id.parent.callee === id) {
                uses.push({ node: id, name: importedName });
              } else {
                context.report({ node: id, messageId: 'hookReference', data: { name: importedName } });
              }
            }
            if (refs.length === 0) {
              context.report({ node: specifier, messageId: 'directHook', data: { name: importedName } });
            }
          }
        }
      },
      ImportExpression(node) {
        if (
          node.source.value === SOURCE ||
          (node.source.type === 'TemplateLiteral' && node.source.quasis.length === 1 &&
            node.source.quasis[0].value.cooked === SOURCE)
        ) {
          context.report({ node, messageId: 'dynamicImport' });
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind === 'type') return;
        if (!node.source || node.source.value !== SOURCE) return;
        for (const specifier of node.specifiers) {
          if (specifier.exportKind === 'type') continue;
          const exportedFromSource =
            specifier.local.type === 'Identifier'
              ? specifier.local.name
              : String(specifier.local.value);
          if (isBannedName(exportedFromSource)) {
            context.report({
              node: specifier,
              messageId: 'reExport',
              data: { name: exportedFromSource },
            });
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === 'type') return;
        if (node.source.value !== SOURCE) return;
        context.report({ node, messageId: 'reExport', data: { name: '*' } });
      },
      'Program:exit'(programNode) {
        const allowlist = loadAllowlist(context.cwd, allowlistFile);
        const relFile = path.relative(context.cwd, context.filename).split(path.sep).join('/');
        const pinned = allowlist?.get(relFile);

        if (pinned === undefined) {
          for (const use of uses) {
            context.report({ node: use.node, messageId: 'directHook', data: { name: use.name } });
          }
          return;
        }

        if (uses.length > pinned) {
          const sorted = [...uses].sort((a, b) => (a.node.range?.[0] ?? 0) - (b.node.range?.[0] ?? 0));
          for (const excess of sorted.slice(pinned)) {
            context.report({
              node: excess.node,
              messageId: 'allowlistExceeded',
              data: {
                file: relFile,
                name: excess.name,
                actual: String(uses.length),
                pinned: String(pinned),
                allowlist: allowlistFile,
              },
            });
          }
          return;
        }

        if (checkStale && uses.length < pinned) {
          context.report({
            node: programNode,
            messageId: 'allowlistStale',
            data: {
              file: relFile,
              actual: String(uses.length),
              pinned: String(pinned),
              allowlist: allowlistFile,
            },
          });
        }
      },
    };
  },
};

export default noDirectQueryHook;
