#!/usr/bin/env node
// Scripted domain fault generator for fault classes StrykerJS lacks:
//   own-key, null-proto, nullish-to-or, drop-await, int-plus-one,
//   int-minus-one, strict-to-loose-eq, find-to-findLast, stmt-drop, attr-drop.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { git, read, requireThat } from './test-proof-tree.mjs';

const LINE_RULES = [
  ['own-key', /Object\.hasOwn\(([^,()]+),\s*([^()]+?)\)/g, (m) => `((${m[2]}) in (${m[1]}))`],
  ['null-proto', /Object\.create\(null\)( as [A-Za-z<>\[\], |]+)?/g, (m) => `({}${m[1] ?? ''})`],
  ['nullish-to-or', /\?\?(?!=)/g, () => '||'],
  ['drop-await', /\bawait\s+/g, () => ''],
  ['int-plus-one', /(?<![\w.$'"`-])(\d+)(?![\w.'"`%])/g, (m) => String(Number(m[1]) + 1)],
  ['int-minus-one', /(?<![\w.$'"`-])(\d+)(?![\w.'"`%])/g, (m) => String(Number(m[1]) - 1)],
  ['strict-to-loose-eq', /(?<![=!])(===|!==)(?!=)\s*(null|undefined)/g, (m) => `${m[1] === '===' ? '==' : '!='} ${m[2]}`],
  ['find-to-findLast', /\.find\(/g, () => '.findLast('],
];

const STMT_PATTERN = /^\s+(if \(.*\) )?[\w.$?!\[\]'"()]+(\(.*\)|\s*[-+|&?]{0,2}=\s*[^=].*|\+\+|--);\s*(\/\/.*)?$/;
const ATTR_PATTERN = /^\s+([A-Za-z][\w:-]*(=(\{.*\}|"[^"]*"))?|\{\.\.\..*\})\s*$/;
const SKIP_PREFIXES = ['return', 'const ', 'let ', 'throw', 'break', 'continue', 'export', 'import', 'type ', 'case ', 'default'];

export const FAULT_CLASSES = [
  ...LINE_RULES.map(([cls]) => cls),
  'stmt-drop',
  'attr-drop',
];

function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

function countChar(text, char) {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === char) count += 1;
  }
  return count;
}

function inTrailingComment(before) {
  return before.includes('//') && countChar(before, "'") % 2 === 0 && countChar(before, '`') % 2 === 0;
}

function inLiteralForInt(before, line) {
  return countChar(before, "'") % 2 === 1
    || countChar(before, '`') % 2 === 1
    || countChar(before, '"') % 2 === 1
    || (/\/[^/ ]*$/.test(before) && line.includes('\\u'));
}

export function generateFaultsForSource(file, source, { group = 'default', classes } = {}) {
  const enabled = new Set(classes?.length ? classes : FAULT_CLASSES);
  const lines = source.split('\n');
  const faults = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || isCommentLine(line)) continue;

    if (!trimmed.startsWith('import ') && !trimmed.startsWith('export type') && !trimmed.startsWith('type ')) {
      for (const [cls, pattern, replace] of LINE_RULES) {
        if (!enabled.has(cls)) continue;
        pattern.lastIndex = 0;
        let matchIndex = 0;
        for (const match of line.matchAll(pattern)) {
          const start = match.index ?? 0;
          const before = line.slice(0, start);
          if (inTrailingComment(before)) continue;
          if ((cls === 'int-plus-one' || cls === 'int-minus-one') && inLiteralForInt(before, line)) continue;
          const replacement = replace(match);
          const nextLine = line.slice(0, start) + replacement + line.slice(start + match[0].length);
          if (nextLine === line) continue;
          faults.push({
            id: `${cls}:${file}:${i + 1}:${matchIndex}`,
            group,
            cls,
            file,
            line: i + 1,
            old: line,
            new: nextLine,
          });
          matchIndex += 1;
        }
      }
    }

    if (SKIP_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) continue;
    if (enabled.has('stmt-drop') && STMT_PATTERN.test(line)) {
      faults.push({ id: `stmt-drop:${file}:${i + 1}`, group, cls: 'stmt-drop', file, line: i + 1, old: line, new: '' });
    } else if (
      enabled.has('attr-drop')
      && file.endsWith('x')
      && ATTR_PATTERN.test(line)
      && !/[;,({\[]$/.test(trimmed)
      && (trimmed.includes('=') || trimmed.startsWith('{...') || /^[a-z][A-Za-z]*$/.test(trimmed))
    ) {
      faults.push({ id: `attr-drop:${file}:${i + 1}`, group, cls: 'attr-drop', file, line: i + 1, old: line, new: '' });
    }
  }

  return faults;
}

export function generateFaults({ root, pkg = '.', groups, classes }) {
  const faults = [];
  for (const { group, files } of groups) {
    for (const file of files) {
      const source = read(join(root, pkg, file));
      faults.push(...generateFaultsForSource(file, source, { group, classes }));
    }
  }
  return faults;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      pkg: { type: 'string' },
      out: { type: 'string' },
      classes: { type: 'string' },
    },
  });

  requireThat(values.out && positionals.length > 0,
    'Usage: node tooling/scripts/test-faults-generate.mjs --out <faults.json> [--pkg <dir>] [--classes <a,b>] <group>=<file1,file2>...');

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const classes = values.classes ? values.classes.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
  const groups = positionals.map((spec) => {
    const eq = spec.indexOf('=');
    requireThat(eq > 0, `Expected <group>=<file,...>, got: ${spec}`);
    return {
      group: spec.slice(0, eq),
      files: spec.slice(eq + 1).split(',').map((item) => item.trim()).filter(Boolean),
    };
  });

  const faults = generateFaults({ root, pkg: values.pkg ?? '.', groups, classes });
  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(faults, null, 2) + '\n');

  const byClass = {};
  for (const fault of faults) byClass[fault.cls] = (byClass[fault.cls] ?? 0) + 1;
  console.log(`${faults.length} faults written to ${outPath}`, JSON.stringify(byClass));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
