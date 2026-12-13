import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const src = path.resolve(__dirname, '..');
const held = {
  'modules/log-knowledge/': 'Its owning lane is editing log knowledge.',
  'modules/log-lifecycle/': 'Its owning lane is editing log lifecycle.',
  'modules/surveys/': 'Its owning lane is editing surveys.',
};

// Remove the corresponding count when a legacy handler is typed or removed.
const legacyCounts: Record<string, number> = {
  'modules/eqv/actions.ts': 3,
  'modules/eqv/endpoints.ts': 8,
  'modules/eqv/onboarding-actions.ts': 4,
  'modules/eqv/onboarding-endpoints.ts': 12,
  'modules/eqv/window-actions.ts': 4,
  'modules/log-datasets/baseline-actions.ts': 3,
  'modules/log-datasets/baseline-endpoints.ts': 2,
  'modules/log-datasets/comparison-endpoints.ts': 2,
  'modules/log-datasets/dataset-actions.ts': 6,
  'modules/log-datasets/dataset-endpoints.ts': 3,
  'modules/log-datasets/review-label-actions.ts': 1,
  'modules/log-datasets/suite-actions.ts': 3,
  'modules/log-datasets/suite-endpoints.ts': 3,
  'modules/log-explorer/handoff-endpoints.ts': 5,
  'modules/log-explorer/investigation-actions.ts': 5,
  'modules/log-explorer/investigation-endpoints.ts': 3,
  'modules/log-explorer/investigation-handoff.ts': 1,
  'modules/log-explorer/read-endpoints.ts': 6,
  'modules/log-explorer/usage-endpoint.ts': 1,
  'modules/log-rules/catalog-endpoints.ts': 6,
  'modules/log-rules/coverage-endpoints.ts': 5,
  'modules/menu-dispatch/declared-endpoints.ts': 1,
  'modules/menu-query/home-notices.ts': 1,
};

function isTypedResult(type: ts.TypeNode): boolean {
  if (ts.isUnionTypeNode(type)) return type.types.every(isTypedResult);
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return false;
  if (type.typeName.text !== 'EndpointResult' && type.typeName.text !== 'ActionHandlerResult') return false;
  const data = type.typeArguments?.[0];
  return data !== undefined && data.kind !== ts.SyntaxKind.UnknownKeyword && data.kind !== ts.SyntaxKind.AnyKeyword;
}

function hasTypedResult(type: ts.TypeNode | undefined): boolean {
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || type.typeName.text !== 'Promise') return false;
  const result = type.typeArguments?.[0];
  return result !== undefined && isTypedResult(result);
}

// These factories publish a distinct endpoint/action per call even though the handle is written once.
const legacyFactories: Readonly<Record<string, string>> = {
  'modules/eqv/endpoints.ts': 'declare',
  'modules/eqv/onboarding-actions.ts': 'scopedSave',
  'modules/eqv/onboarding-endpoints.ts': 'declare',
  'modules/log-datasets/dataset-endpoints.ts': 'declareRead',
  'modules/log-explorer/handoff-endpoints.ts': 'declare',
  'modules/log-explorer/investigation-endpoints.ts': 'declareRead',
  'modules/log-explorer/read-endpoints.ts': 'declare',
  'modules/log-rules/catalog-endpoints.ts': 'declareRead',
  'modules/log-rules/coverage-endpoints.ts': 'declareRead',
};

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) return name.text;
  if (name && ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) return name.expression.text;
  return undefined;
}

function untypedHandlers(source: ts.SourceFile, relative: string): number {
  const localFactory = legacyFactories[relative];
  const factories = new Set<string>(localFactory ? [localFactory] : []);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith('.')) continue;
    const target = path.posix.join(path.posix.dirname(relative), specifier.replace(/\.js$/, '.ts'));
    const imports = statement.importClause?.namedBindings;
    if (!legacyFactories[target] || !imports || !ts.isNamedImports(imports)) continue;
    for (const imported of imports.elements) {
      if ((imported.propertyName ?? imported.name).text === legacyFactories[target]) factories.add(imported.name.text);
    }
  }
  let count = 0;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && factories.has(node.expression.text)) count++;
    if (ts.isObjectLiteralExpression(node) && node.properties.some((property) => propertyName(property.name) === 'spec')) {
      for (const property of node.properties) {
        if (propertyName(property.name) !== 'handle') continue;
        if (ts.isMethodDeclaration(property) && hasTypedResult(property.type)) continue;
        if (ts.isPropertyAssignment(property)) {
          const handler = property.initializer;
          if ((ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && hasTypedResult(handler.type)) continue;
        }
        count++;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return count;
}

it('new menu handlers declare a result data type and the untyped baseline shrinks with migrations', () => {
  const observed: Record<string, number> = {};
  const factoryNames = Object.values(legacyFactories);
  for (const file of globSync('**/*.ts', { cwd: src, exclude: ['**/__tests__/**', '**/*.test.ts'] })) {
    const relative = file.split(path.sep).join('/');
    if (Object.keys(held).some((prefix) => relative.startsWith(prefix))) continue;
    const code = readFileSync(path.join(src, file), 'utf8');
    if (!code.includes('handle') && !factoryNames.some((name) => code.includes(name))) continue;
    const count = untypedHandlers(ts.createSourceFile(file, code, ts.ScriptTarget.Latest), relative);
    if (count > 0) observed[relative] = count;
  }
  expect(observed, 'Type new handlers with EndpointResult<T> or ActionHandlerResult<T>; remove only retired counts.').toEqual(legacyCounts);
});
