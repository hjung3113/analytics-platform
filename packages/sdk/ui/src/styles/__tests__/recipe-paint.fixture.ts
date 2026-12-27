/** What each documented stylesheet recipe paints for this package, found the way a consumer's build finds it (#4669). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import postcss, { type Declaration } from 'postcss';

const UI = fileURLToPath(new URL('../../../', import.meta.url));

// `source(none)` turns off the scan of the compile folder: only the recipe's own `@source` finds classes.
const TAILWIND = "@import 'tailwindcss' source(none);";
export const RECIPES = {
  separate: [TAILWIND, "@import './src/styles/tokens.css' layer(base);", "@import './src/styles/semantic.css' layer(base);", "@import './src/styles/theme.css';", "@import './src/styles/compat.css';", "@import './src/styles/sources.css';"],
  combined: [TAILWIND, "@import './src/styles/index.css';"],
};
/** Tests are not in the shipped package (tsconfig.build.json), so a consumer never scans them. */
const NOT_SHIPPED = ['**/__tests__/**', '**/*.test.*'];
const PAINT = /color|shadow|fill|stroke|gradient|background|surface|^border(?:-(?:top|right|bottom|left|block|inline))?$|^outline$/;
const COLOUR_SHAPE = /^(?:.+:)?!?(?:bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|inset-ring|outline|fill|stroke|from|via|to|divide|decoration|caret|accent|placeholder|(?:inset-|drop-|text-)?shadow)-/;

/** Fills in every `var()`. A name without a value takes its fallback, and without a fallback goes to `missing`. */
function fill(value: string, props: Map<string, string>, missing: (name: string) => string, seen: string[] = []): string {
  const start = value.indexOf('var(');
  if (start < 0) return value;
  let end = start + 4;
  for (let depth = 1; depth > 0; end++) depth += value[end] === '(' ? 1 : value[end] === ')' ? -1 : 0;
  const [name = '', ...fallback] = value.slice(start + 4, end - 1).split(',');
  const own = seen.includes(name) ? undefined : props.get(name);
  const filled = own !== undefined ? fill(own, props, missing, [...seen, name])
    : fallback.length > 0 ? fill(fallback.join(',').trim(), props, missing, seen) : missing(name);
  return value.slice(0, start) + filled + fill(value.slice(end), props, missing, seen);
}

/** The at-rules and selectors around a declaration, without the cascade layer. */
function place(decl: Declaration): string {
  const path: string[] = [];
  for (let node = decl.parent as postcss.Node | undefined; node && node.type !== 'root'; node = node.parent) {
    if (node.type === 'rule') path.unshift((node as postcss.Rule).selector);
    else if ((node as postcss.AtRule).name !== 'layer') path.unshift(`@${(node as postcss.AtRule).name} ${(node as postcss.AtRule).params}`);
  }
  return path.join(' > ');
}

export async function recipePaint(imports: string[]) {
  const compiler = await compile(imports.join('\n'), { base: UI, onDependency: () => {} });
  const scanner = new Scanner({ sources: compiler.sources.flatMap(source => [source, ...NOT_SHIPPED.map(pattern => ({ base: source.base + '/' + source.pattern, pattern, negated: true }))]) });
  const scanned = scanner.scan().sort();
  // Without the generated token lists and comments, which name colours in prose; the scan above reads them as a consumer's does.
  const files = scanner.files.filter(file => /(?<!\.generated)\.tsx?$/.test(file)).map(file => readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$|\s\/\/\s.*$/gm, ''));
  const css = postcss.parse(compiler.build(scanned));

  // The values on the page root as compiled: the tokens this recipe loads and the theme aliases.
  const props = new Map<string, string>();
  css.walkDecls(/^--/, decl => { if (/^:root(?:, (?::host|\[data-theme-scope\]))?$/.test(place(decl)) && decl.value !== 'initial') props.set(decl.prop, decl.value); });

  /** Set at the place of use: by another Tailwind class (`--tw-*`), or by the one file that has both the class `…-(--name)` and the style key `'--name':`. */
  const setAtUse = (name: string) => name.startsWith('--tw-') || files.some(text => text.includes(`-(${name})`) && text.includes(`'${name}':`));
  const unresolved: string[] = [];
  const paints = new Set<string>();
  const classes = new Set<string>();
  css.walkAtRules('layer', layer => {
    if (layer.params !== 'utilities') return;
    layer.walkRules(rule => { for (const [, name = ''] of rule.selector.matchAll(/\.((?:\\.|[\w-])+)/g)) classes.add(name.replace(/\\(.)/g, '$1')); });
    layer.walkDecls(PAINT, decl => {
      const value = fill(decl.value, props, name => {
        if (!setAtUse(name)) unresolved.push(`${place(decl)} { ${decl.prop} } reads ${name}`);
        return `var(${name})`;
      });
      paints.add(`${place(decl)} { ${decl.prop}: ${value} }`);
    });
  });
  /** Scanned words with the shape of a colour utility that compile to nothing. A word after `-` is part of a longer name (`--accent-primary`). */
  const noOutput = scanned.filter(name => COLOUR_SHAPE.test(name) && !classes.has(name) && files.some(text => new RegExp(`(?<![\\w-])${name.replace(/[^\w-]/g, '\\$&')}(?![\\w-])`).test(text)));
  return { scanned, noOutput: noOutput.sort(), unresolved, paints: [...paints].sort() };
}
