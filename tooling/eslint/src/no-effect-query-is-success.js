// #5016: After a failed re-read, a content read keeps `isSuccess` true while showing the previous answer.
// An effect that acts on what a read says (dropping a selection, moving focus, expiring a row) must check
// `confirmed` instead of `isSuccess`. Mutations (`useMutation` / `use*Mutation`) are exempt.
const EFFECT_NAMES = new Set(['useEffect', 'useLayoutEffect']);

function isEffectCall(node) {
  if (node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier') return EFFECT_NAMES.has(callee.name);
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    EFFECT_NAMES.has(callee.property.name)
  ) {
    return true;
  }
  return false;
}

function isMutationInit(init) {
  if (!init || init.type !== 'CallExpression') return false;
  const callee = init.callee;
  const name = callee.type === 'Identifier'
    ? callee.name
    : callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier'
      ? callee.property.name
      : null;
  return name !== null && (name === 'useMutation' || /^use[A-Z]\w*Mutation$/.test(name));
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'forbid reading a query result `.isSuccess` inside useEffect/useLayoutEffect; use `.confirmed` instead',
    },
    messages: {
      useConfirmed:
        "Do not read '{{name}}.isSuccess' inside an effect (#5016): a kept failed re-read stays `isSuccess`. Use '{{name}}.confirmed' instead.",
    },
    schema: [],
  },
  create(context) {
    const mutationNames = new Set();
    let effectDepth = 0;

    return {
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && isMutationInit(node.init)) {
          mutationNames.add(node.id.name);
        }
      },
      CallExpression(node) {
        if (isEffectCall(node)) effectDepth += 1;
      },
      'CallExpression:exit'(node) {
        if (isEffectCall(node)) effectDepth -= 1;
      },
      MemberExpression(node) {
        if (effectDepth === 0) return;
        if (node.computed || node.property.type !== 'Identifier' || node.property.name !== 'isSuccess') return;
        if (node.object.type === 'Identifier') {
          const name = node.object.name;
          if (mutationNames.has(name) || /mutation|mutate/i.test(name)) return;
          context.report({ node: node.property, messageId: 'useConfirmed', data: { name } });
        }
      },
    };
  },
};
