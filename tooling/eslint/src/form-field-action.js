const isElement = node => node.type === 'JSXElement';
const tag = node => node.openingElement.name.name;
const isButton = node => tag(node) === 'Button' || tag(node) === 'button';
const classWords = text => text.match(/\S+/g) ?? [];
const nonRowUtility = /^(?:flex-col(?:-reverse)?|block|inline|inline-block|grid|inline-grid|contents|table|flow-root)$/;
const spacingOffset = /^(?:-?mt-|pt-).+/;
const zeroOffset = /^(?:-?mt-|pt-)(?:0(?:\.0+)?|\[0(?:px|rem|em|%)?\])$/;

function utility(word) {
  // A colon inside an arbitrary value belongs to the utility (e.g. mt-[length:var(--gap)]).
  return word.split(/:(?![^[\]]*\])/).at(-1).replace(/^!|!$/g, '');
}

function classExpression(node) {
  const attr = node.openingElement.attributes.find(attr => attr.type === 'JSXAttribute' && attr.name.name === 'className');
  return attr?.value?.type === 'JSXExpressionContainer' ? attr.value.expression : attr?.value;
}

function staticClassWords(node) {
  let text;
  if (node?.type === 'Literal') text = node.value;
  else if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) text = node.quasis[0].value.cooked;
  return typeof text === 'string' ? classWords(text) : null;
}

function horizontalRowWords(node) {
  const words = staticClassWords(node);
  if (!words) return null;
  if (!words.some(word => /^!?(?:inline-)?flex!?$/.test(word))) return null;
  if (words.some(word => word.includes('[') || nonRowUtility.test(utility(word)))) return null;
  return words;
}

function buttonClassWords(node) {
  if (typeof node?.value === 'string') return classWords(node.value);
  switch (node?.type) {
    case 'TemplateLiteral':
      return node.quasis.flatMap((quasi, index) => {
        const text = quasi.value.cooked ?? '';
        // Keep words that are complete in the template text, such as `pt-4 ${extra}`.
        const start = index === 0 ? text : text.replace(/^\S+/, '');
        const words = classWords(quasi.tail ? start : start.replace(/\S+$/, ''));
        if (quasi.tail) return words;

        // Read an interpolation only when it stands on its own.
        const next = node.quasis[index + 1];
        const following = next.value.cooked ?? '';
        const startsWord = (index === 0 && text === '') || /\s$/.test(text);
        const endsWord = (next.tail && following === '') || /^\s/.test(following);
        return startsWord && endsWord ? [...words, ...buttonClassWords(node.expressions[index])] : words;
      });
    case 'ConditionalExpression':
      return [...buttonClassWords(node.consequent), ...buttonClassWords(node.alternate)];
    case 'LogicalExpression':
      if (node.operator === '&&') return buttonClassWords(node.right);
      return [...buttonClassWords(node.left), ...buttonClassWords(node.right)];
    case 'CallExpression':
      if (node.callee.type === 'Identifier' && node.callee.name === 'cn') return node.arguments.flatMap(buttonClassWords);
      return [];
    case 'ArrayExpression':
      return node.elements.flatMap(buttonClassWords);
    case 'ObjectExpression':
      return node.properties.flatMap(entry => {
        if (entry.type !== 'Property' || entry.computed || entry.kind !== 'init') return [];
        if (entry.value.type === 'Literal' && !entry.value.value) return [];
        const key = entry.key.type === 'Identifier' ? entry.key.name : entry.key.value;
        return typeof key === 'string' ? classWords(key) : [];
      });
    default:
      return [];
  }
}

function rowChildren(node) {
  if (isElement(node)) return [node];
  if (node.type === 'JSXFragment') return node.children.flatMap(rowChildren);
  if (node.type === 'JSXExpressionContainer') return rowChildren(node.expression);
  if (node.type === 'LogicalExpression' && node.operator === '&&') return rowChildren(node.right);
  if (node.type === 'ConditionalExpression') return [...rowChildren(node.consequent), ...rowChildren(node.alternate)];
  return [];
}

function conditionalBranches(child, row) {
  const branches = new Map();
  for (let node = child; node !== row; node = node.parent) {
    if (node.parent.type === 'ConditionalExpression') branches.set(node.parent, node);
  }
  return branches;
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      useAction: 'Pass the button to FormField.action so it aligns with the control above the hint and error.',
    },
  },
  create(context) {
    return {
      JSXElement(row) {
        const words = horizontalRowWords(classExpression(row));
        if (!words) return;

        const children = row.children.flatMap(rowChildren);
        const fields = children.filter(child => tag(child) === 'FormField');
        if (fields.length !== 1) return;

        const buttons = children.filter(isButton);
        const fieldBranches = conditionalBranches(fields[0], row);
        // Bottom alignment can be correct for group actions beside other controls.
        const bottomAligned = buttons.length === children.length - 1
          && words.some(word => utility(word) === 'items-end');
        const wraps = words.includes('flex-wrap');

        for (const button of buttons) {
          const buttonBranches = conditionalBranches(button, row);
          if ([...fieldBranches].some(([branch, arm]) => buttonBranches.has(branch) && buttonBranches.get(branch) !== arm)) continue;
          const buttonClass = classExpression(button);
          const staticButtonWords = staticClassWords(buttonClass);
          const buttonWords = staticButtonWords ?? buttonClassWords(buttonClass);
          if (wraps && staticButtonWords?.includes('basis-full')) continue;
          const hasOffset = bottomAligned || buttonWords.some(word => {
            const name = utility(word);
            return name === 'self-end' || (spacingOffset.test(name) && !zeroOffset.test(name));
          });
          if (hasOffset) {
            context.report({ node: button.openingElement, messageId: 'useAction' });
          }
        }
      },
    };
  },
};
