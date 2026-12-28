// #4971: «nobody holds the focus» has one definition, `isFocusUnclaimed()` of the ui package. Code that asks for it by comparing
// `document.activeElement` with the body misses a focus that an area only holds for a control that went away.
//
// Reported: `===`, `!==`, `==` and `!=` between the active element and the body, each written as a member (`doc.activeElement`,
// `target.ownerDocument.body`), a destructured name, a local variable set once from one of them, or with a `??` or `||` fallback;
// and `[…, body].includes(activeElement)`.
// Not reported: a comparison with `null` alone or with another element. Tests may compare directly; the definition itself is exempt in index.js.
import { PACKAGE_PREFIX } from './prefix.js';

const COMPARISONS = new Set(['===', '!==', '==', '!=']);
const WRAPPERS = new Set(['ChainExpression', 'TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression']);
const unwrap = (node) => (WRAPPERS.has(node.type) ? unwrap(node.expression) : node);

function findVariable(scope, name) {
  for (let at = scope; at; at = at.upper) if (at.set.has(name)) return at.set.get(name);
  return undefined;
}

/** True when `node` reads the property `name`, directly or through a local variable. */
function reads(node, name, scope, depth = 0) {
  const target = unwrap(node);
  if (target.type === 'MemberExpression') {
    return target.computed ? target.property.type === 'Literal' && target.property.value === name : target.property.name === name;
  }
  if (target.type === 'LogicalExpression') return target.operator !== '&&' && (reads(target.left, name, scope, depth) || reads(target.right, name, scope, depth));
  if (target.type !== 'Identifier' || depth > 3) return false;
  const variable = findVariable(scope, target.name);
  // A variable that is set again may hold any element by the time it is compared.
  if (!variable || variable.references.filter(reference => reference.isWrite()).length !== 1) return false;
  return variable.defs.some(({ node: declarator }) => {
    if (declarator.type !== 'VariableDeclarator' || !declarator.init) return false;
    if (declarator.id.type === 'Identifier') return reads(declarator.init, name, variable.scope, depth + 1);
    return declarator.id.type === 'ObjectPattern' && declarator.id.properties.some(property =>
      property.type === 'Property' && property.key.name === name && property.value.type === 'Identifier' && property.value.name === target.name);
  });
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'ask isFocusUnclaimed() whether nobody holds the focus instead of comparing document.activeElement with the body' },
    messages: {
      raw: `Ask isFocusUnclaimed() from ${PACKAGE_PREFIX}ui whether nobody holds the focus. Comparing document.activeElement with the body misses a focus that an area only holds for a control that went away.`,
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee, arguments: [value, from] } = node;
        if (callee.type !== 'MemberExpression' || callee.property.name !== 'includes' || callee.object.type !== 'ArrayExpression' || !value || from) return;
        const scope = context.sourceCode.getScope(node);
        if (reads(value, 'activeElement', scope) && callee.object.elements.some(item => item && item.type !== 'SpreadElement' && reads(item, 'body', scope))) context.report({ node, messageId: 'raw' });
      },
      BinaryExpression(node) {
        if (!COMPARISONS.has(node.operator) || node.left.type === 'PrivateIdentifier') return;
        const scope = context.sourceCode.getScope(node);
        const pair = (a, b) => reads(a, 'activeElement', scope) && reads(b, 'body', scope);
        if (pair(node.left, node.right) || pair(node.right, node.left)) context.report({ node, messageId: 'raw' });
      },
    };
  },
};
