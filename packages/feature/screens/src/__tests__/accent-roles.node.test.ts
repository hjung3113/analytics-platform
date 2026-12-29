/** #4639: feature screens read colour roles where another accent or a dark base would break a fixed colour. */
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');
const sources = fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map(file => file.split(path.sep).join('/'))
  .filter(file => file.endsWith('.tsx') && !/(?:^|\/)__tests__\/|\.test\./.test(file))
  .map(file => ({ file, text: fs.readFileSync(path.join(SRC, file), 'utf8') }));

it('uses fixed white only on the managed-system identity colours', () => {
  expect(sources.filter(({ text }) => /(?<![\w-])(?:text|bg)-(?:white|black)(?![\w-])/.test(text)).map(({ file }) => file))
    .toEqual(['ui/badges/ManagedSystemMark.tsx']);
});

it('uses the label role for accent text on an accent tint', () => {
  const tint = /(?<![\w:-])bg-accent-primary(?:-soft|\/\d+)(?![\w-])/;
  const plainLabel = /(?<![\w:-])text-accent-primary(?![\w/-])/;
  expect(sources.flatMap(({ file, text }) => text.split('\n').filter(line => tint.test(line) && plainLabel.test(line)).map(line => `${file}: ${line.trim()}`))).toEqual([]);
});

it('uses the label role inside the tinted public status block', () => {
  const block = sources.find(({ file }) => file.endsWith('/ReporterStatusChangeBlock.tsx'))?.text;
  expect(block).toContain('bg-accent-primary/4');
  expect(block).not.toMatch(/(?<![\w:-])text-accent-primary(?![\w/-])/);
});
