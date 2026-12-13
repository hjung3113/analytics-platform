import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

import { switchExhaustivenessExceptions } from './switch-exhaustiveness-exceptions.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const ruleName = 'switch-exhaustiveness-check';
const upstreamRule = tsPlugin.rules[ruleName];
const repoPath = (file) => relative(repoRoot, file).split(sep).join('/');
const exceptionFor = (file) => switchExhaustivenessExceptions[repoPath(file)];
const lintSwitches = Symbol('lintSwitches');

for (const [file, { switches }] of Object.entries(switchExhaustivenessExceptions)) {
  // A deleted or renamed file cannot report its stale entry from a rule listener.
  if (!existsSync(resolve(repoRoot, file)) || Object.keys(switches).length === 0) {
    throw new Error(`Stale switch exception for ${file}: the path is missing or has no listed switches.`);
  }
}

function shouldCheckSwitches(text, file) {
  if (!file || (!/\bswitch\b/.test(text) && !exceptionFor(file))) return false;
  // Boundary tests lint snippets at representative source paths. Only the saved text
  // belongs to the TypeScript project used for this check.
  try {
    // ESLint strips a BOM and passes a shebang to the parser as a line comment.
    const savedText = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/^#!([^\r\n\u2028\u2029]*)/u, '//$1');
    return text === savedText;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

const switchParser = {
  ...tsParser,
  parseForESLint(text, options) {
    const typed = shouldCheckSwitches(text, options.filePath);
    const parserOptions = typed ? { ...options, projectService: true, tsconfigRootDir: repoRoot } : options;
    const parsed = tsParser.parseForESLint(text, parserOptions);
    return { ...parsed, services: { ...parsed.services, [lintSwitches]: typed } };
  },
};

function switchSite(sourceCode, node) {
  const declarations = sourceCode.getAncestors(node)
    .filter(ancestor => ancestor.type === 'FunctionDeclaration' && ancestor.id)
    .map(ancestor => ancestor.id.name);
  const expression = sourceCode.getTokens(node.discriminant).map(token => {
    if (token.type !== 'String') return token.value;
    const literal = sourceCode.getNodeByRangeIndex(token.range[0]);
    return literal?.type === 'Literal' ? JSON.stringify(literal.value) : token.value;
  }).join(' ');
  return `${declarations.join('/')}: ${expression}`;
}

function missingMembers(problem) {
  // The pinned upstream rule joins its TypeScript type displays with " | ".
  // A quoted string member can itself contain that separator.
  return problem.data.missingBranches.match(/(?:"(?:\\.|[^"\\])*"|[^"|])+/g).map(member => member.trim());
}

const switchRule = {
  meta: upstreamRule.meta,
  create(context) {
    if (!context.sourceCode.parserServices[lintSwitches]) return {};
    const exception = exceptionFor(context.physicalFilename);
    if (!exception) return upstreamRule.create(context);

    const { reason, switches } = exception;
    const sites = new Map();
    const problems = new Map();
    const listeners = upstreamRule.create(Object.create(context, {
      report: {
        value(problem) {
          if (problem.messageId === 'switchIsNotExhaustive') problems.set(problem.node.parent, problem);
          else context.report(problem);
        },
      },
    }));
    return {
      SwitchStatement(node) {
        const site = switchSite(context.sourceCode, node);
        if (Object.hasOwn(switches, site)) {
          // Count exhaustive switches too. An ambiguous site cannot claim an allowance.
          sites.set(site, sites.has(site) ? null : node);
        }
        listeners.SwitchStatement(node);
      },
      'Program:exit'(node) {
        for (const [site, allowed] of Object.entries(switches)) {
          const statement = sites.get(site);
          const problem = problems.get(statement);
          const missing = problem ? missingMembers(problem) : [];
          for (const member of allowed) {
            if (!missing.includes(member)) {
              context.report({
                node,
                message: `Stale switch exception for ${site} (${member}). Update the shrink-only list. ${reason}`,
              });
            }
          }
          const unallowed = missing.filter(member => !allowed.includes(member));
          if (unallowed.length === missing.length) continue;
          problems.delete(statement);
          if (unallowed.length > 0) {
            // The upstream suggestion would also add the allowed branches.
            context.report({ ...problem, data: { missingBranches: unallowed.join(' | ') }, suggest: [] });
          }
        }
        for (const problem of problems.values()) context.report(problem);
      },
    };
  },
};

/** @type {import('eslint').Linter.Config} */
export const switchExhaustiveness = {
  name: 'ap/switch-exhaustiveness',
  files: ['src/**/*.{ts,tsx}'],
  ignores: ['**/__tests__/**', '**/__fixtures__/**', '**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
  languageOptions: { parser: switchParser },
  plugins: { 'ap-switch': { rules: { [ruleName]: switchRule } } },
  rules: {
    [`ap-switch/${ruleName}`]: ['error', { allowDefaultCaseForExhaustiveSwitch: true, considerDefaultExhaustiveForUnions: false }],
    // The syntax-only feature rule asks to remove labels that share a runtime default.
    'unicorn/no-useless-switch-case': 'off',
  },
};
