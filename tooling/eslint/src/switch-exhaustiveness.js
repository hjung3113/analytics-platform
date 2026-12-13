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

for (const file of Object.keys(switchExhaustivenessExceptions)) {
  // A deleted or renamed file cannot report its stale entry from a rule listener.
  if (!existsSync(resolve(repoRoot, file))) {
    throw new Error(`Stale switch exception for ${file}: the path does not exist.`);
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

const switchRule = {
  meta: upstreamRule.meta,
  create(context) {
    if (!context.sourceCode.parserServices[lintSwitches]) return {};
    const reason = exceptionFor(context.physicalFilename);
    if (!reason) return upstreamRule.create(context);

    let findings = 0;
    const listeners = upstreamRule.create(Object.create(context, {
      report: {
        value(problem) {
          if (problem.messageId === 'switchIsNotExhaustive') findings++;
        },
      },
    }));
    return {
      ...listeners,
      'Program:exit'(node) {
        if (findings === 0) {
          context.report({
            node,
            message: `Stale switch exception. Remove this path from the shrink-only list. ${reason}`,
          });
        }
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
