import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSourceFile, forEachChild, isFunctionDeclaration, isIdentifier, isStringLiteral, ScriptTarget, type Node } from 'typescript';
import { expect, it } from 'vitest';

it('keeps each timeline scroll read and write in its owning function', () => {
  const chart = 'src/chart';
  const files = [
    'chartImageCopy.ts',
    ...readdirSync(chart, { encoding: 'utf8' }).filter(file => /timeline.*\.tsx?$/i.test(file)),
    ...readdirSync(join(chart, 'timeline'), { recursive: true, encoding: 'utf8' })
      .filter(file => /\.tsx?$/.test(file) && !file.includes('__tests__'))
      .map(file => join('timeline', file)),
  ];
  const accesses: string[] = [];
  for (const file of files) {
    const source = createSourceFile(file, readFileSync(join(chart, file), 'utf8'), ScriptTarget.Latest);
    function visit(node: Node, owner: string) {
      const name = isFunctionDeclaration(node) ? node.name?.text ?? '' : owner;
      if ((isIdentifier(node) || isStringLiteral(node)) && /^(scrollTop|scrollTo|scrollBy|scrollIntoView)$/.test(node.text)) {
        accesses.push(`${file}: ${name}: ${node.text}`);
      }
      forEachChild(node, child => { visit(child, name); });
    }
    visit(source, '');
  }
  expect(accesses.sort()).toEqual([
    'laneTimelineRenderer.ts: look: scrollTop',
    'laneTimelineRenderer.ts: write: scrollTop',
    'timeline/timelineRenderer.ts: look: scrollTop',
    'timeline/timelineRenderer.ts: write: scrollTop',
  ]);
});
