import { PACKAGE_PREFIX } from './prefix.js';

const property = node => node.computed ? node.property.value : node.property.name;

function isDocument(node, scope, visited = new Set()) {
  if (node.type === 'MemberExpression') {
    return property(node) === 'ownerDocument' || property(node) === 'contentDocument'
      || (property(node) === 'document' && ['window', 'globalThis', 'self'].includes(node.object.name));
  }
  if (node.type === 'ChainExpression' || node.type === 'TSNonNullExpression' || node.type === 'TSAsExpression') return isDocument(node.expression, scope, visited);
  if (node.type !== 'Identifier') return false;
  for (let at = scope; at; at = at.upper) {
    const variable = at.set.get(node.name);
    if (!variable) continue;
    if (visited.has(variable)) return false;
    visited.add(variable);
    if (variable.defs.length === 0) return node.name === 'document';
    return variable.defs.some(({ name, node: declaration }) =>
      (declaration.type === 'VariableDeclarator' && declaration.init && isDocument(declaration.init, variable.scope, visited))
      || (name.type === 'Identifier' && name.typeAnnotation?.typeAnnotation?.typeName?.name === 'Document'));
  }
  return node.name === 'document';
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { raw: `Use listenForFocusClaim() from ${PACKAGE_PREFIX}ui for document focus arrivals. Temporary holds also dispatch focusin.` },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee, arguments: [event] } = node;
        if (event?.type !== 'Literal' || event.value !== 'focusin' || callee.type !== 'MemberExpression'
          || property(callee) !== 'addEventListener') return;
        if (isDocument(callee.object, context.sourceCode.getScope(node))) context.report({ node, messageId: 'raw' });
      },
    };
  },
};
