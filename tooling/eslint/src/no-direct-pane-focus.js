// #4523: one effect of the shell gives a lost focus to a screen of the tab, once the arrangement is final (`usePanes`). Code that names a screen itself, most
// often the first one, can give the focus to one that stands behind another. It leaves the focus lost instead: `usePanes` is the last holder and sees that itself.
// Reported: `.focus()` on what `getElementById` or `querySelector` gives for the element of a pane, directly or through a `const`/`let`.
const PANE_ID = /^#?platform-(main$|side-)/;

const unwrap = node => {
  let n = node;
  while (n && ['ChainExpression', 'TSNonNullExpression', 'TSAsExpression'].includes(n.type)) n = n.expression;
  return n;
};

function namesPane(node) {
  const n = unwrap(node);
  if (n?.type === 'Literal') return typeof n.value === 'string' && PANE_ID.test(n.value);
  if (n?.type === 'TemplateLiteral') return PANE_ID.test(n.quasis[0].value.cooked) || n.expressions.some(namesPane);
  return n?.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'paneElementId';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'leave a lost focus to the one place that knows which screen is in front' },
    messages: { direct: 'Do not focus a screen of the tab: it can stand behind another one, or have no place yet. Leave the focus lost; usePanes gives it to the screen in front.' },
    schema: [],
  },
  create(context) {
    const variable = (scope, name) => {
      for (let at = scope; at; at = at.upper) { const found = at.set.get(name); if (found) return found; }
      return undefined;
    };
    const isPane = (node, seen = new Set()) => {
      const n = unwrap(node);
      if (!n || seen.has(n)) return false;
      seen.add(n);
      if (n.type === 'LogicalExpression') return isPane(n.left, seen) || isPane(n.right, seen);
      if (n.type === 'ConditionalExpression') return isPane(n.consequent, seen) || isPane(n.alternate, seen);
      if (n.type === 'Identifier') return variable(context.sourceCode.getScope(n), n.name)?.defs.some(({ type, node: def }) => type === 'Variable' && def.id.type === 'Identifier' && isPane(def.init, seen)) ?? false;
      if (n.type !== 'CallExpression') return false;
      const callee = unwrap(n.callee);
      return callee?.type === 'MemberExpression' && ['getElementById', 'querySelector'].includes(callee.property.name) && namesPane(n.arguments[0]);
    };
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (callee?.type === 'MemberExpression' && !callee.computed && callee.property.name === 'focus' && isPane(callee.object)) context.report({ node, messageId: 'direct' });
      },
    };
  },
};
