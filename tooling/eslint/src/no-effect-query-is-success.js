// #5016: After a failed re-read, a content read keeps `isSuccess` true while showing the previous answer.
// An effect that acts on what a read says (dropping a selection, moving focus, expiring a row) must check
// `confirmed` instead of `isSuccess`. Resolved mutation bindings (`useMutation` / `use*Mutation`) are exempt.
const EFFECT_NAMES = new Set(['useEffect', 'useLayoutEffect']);

function getStaticPropertyName(node, computed) {
  if (!computed) {
    return node.type === 'Identifier' ? node.name : null;
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

function resolveVariable(scope, name) {
  let current = scope;
  while (current) {
    const found = current.set.get(name);
    if (found) return found;
    current = current.upper;
  }
  return null;
}

function isMutationHookName(name) {
  return name === 'useMutation' || (typeof name === 'string' && /^use[A-Z]\w*Mutation$/.test(name));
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
    const sourceCode = context.sourceCode;
    const effectVars = new Set();
    const reactNamespaceVars = new Set();
    const mutationHookVars = new Set();
    const tanstackNamespaceVars = new Set();
    const mutationVars = new Set();
    let effectDepth = 0;

    function isEffectCall(node) {
      if (node.type !== 'CallExpression') return false;
      const callee = node.callee;
      const scope = sourceCode.getScope(node);
      if (callee.type === 'Identifier') {
        const variable = resolveVariable(scope, callee.name);
        if (variable) return effectVars.has(variable);
        return EFFECT_NAMES.has(callee.name);
      }
      if (callee.type === 'MemberExpression') {
        const propName = getStaticPropertyName(callee.property, callee.computed);
        if (!EFFECT_NAMES.has(propName)) return false;
        if (callee.object.type === 'Identifier') {
          const variable = resolveVariable(scope, callee.object.name);
          if (variable) return reactNamespaceVars.has(variable);
          return callee.object.name === 'React';
        }
      }
      return false;
    }

    function isMutationInit(init, scope) {
      if (!init || init.type !== 'CallExpression') return false;
      const callee = init.callee;
      if (callee.type === 'Identifier') {
        const variable = resolveVariable(scope, callee.name);
        if (variable && mutationHookVars.has(variable)) return true;
        return isMutationHookName(callee.name);
      }
      if (callee.type === 'MemberExpression') {
        const propName = getStaticPropertyName(callee.property, callee.computed);
        if (!isMutationHookName(propName)) return false;
        if (callee.object.type === 'Identifier') {
          const variable = resolveVariable(scope, callee.object.name);
          if (variable && tanstackNamespaceVars.has(variable)) return true;
        }
        return true;
      }
      return false;
    }

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        const src = node.source.value;
        if (src === 'react') {
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportSpecifier') {
              if (specifier.importKind === 'type') continue;
              const importedName = specifier.imported.type === 'Identifier'
                ? specifier.imported.name
                : String(specifier.imported.value);
              if (EFFECT_NAMES.has(importedName)) {
                for (const v of sourceCode.getDeclaredVariables(specifier)) effectVars.add(v);
              }
            } else if (
              specifier.type === 'ImportNamespaceSpecifier' ||
              specifier.type === 'ImportDefaultSpecifier'
            ) {
              for (const v of sourceCode.getDeclaredVariables(specifier)) reactNamespaceVars.add(v);
            }
          }
        } else if (src === '@tanstack/react-query') {
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportSpecifier') {
              if (specifier.importKind === 'type') continue;
              const importedName = specifier.imported.type === 'Identifier'
                ? specifier.imported.name
                : String(specifier.imported.value);
              if (importedName === 'useMutation') {
                for (const v of sourceCode.getDeclaredVariables(specifier)) mutationHookVars.add(v);
              }
            } else if (
              specifier.type === 'ImportNamespaceSpecifier' ||
              specifier.type === 'ImportDefaultSpecifier'
            ) {
              for (const v of sourceCode.getDeclaredVariables(specifier)) tanstackNamespaceVars.add(v);
            }
          }
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && isMutationInit(node.init, sourceCode.getScope(node))) {
          for (const v of sourceCode.getDeclaredVariables(node)) {
            mutationVars.add(v);
          }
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
        const propName = getStaticPropertyName(node.property, node.computed);
        if (propName !== 'isSuccess') return;
        if (node.object.type === 'Identifier') {
          const variable = resolveVariable(sourceCode.getScope(node), node.object.name);
          if (variable && mutationVars.has(variable)) return;
        }
        context.report({
          node: node.property,
          messageId: 'useConfirmed',
          data: { name: sourceCode.getText(node.object) },
        });
      },
    };
  },
};
