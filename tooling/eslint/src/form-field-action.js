// Inspect literal horizontal rows. A button in a vertical section or a multiline
// form footer can legitimately sit at the end of its own container.
const isElement = node => node.type === 'JSXElement';
const tag = node => node.openingElement.name.name;

function classes(node) {
  const attr = node.openingElement.attributes.find(attr => attr.type === 'JSXAttribute' && attr.name.name === 'className');
  const value = attr?.value?.type === 'JSXExpressionContainer' ? attr.value.expression : attr?.value;
  return typeof value?.value === 'string' ? value.value.trim().split(/\s+/) : [];
}

function rowChildren(node) {
  if (isElement(node)) return [node];
  if (node.type === 'JSXFragment') return node.children.flatMap(rowChildren);
  if (node.type === 'JSXExpressionContainer') return rowChildren(node.expression);
  if (node.type === 'LogicalExpression' && node.operator === '&&') return rowChildren(node.right);
  return [];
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
      JSXElement(node) {
        const row = classes(node);
        if ((!row.includes('flex') && !row.includes('inline-flex')) || row.includes('flex-col') || row.includes('flex-col-reverse')) return;
        const children = node.children.flatMap(rowChildren);
        if (!children.some(child => tag(child) === 'FormField')) return;
        for (const button of children.filter(child => tag(child) === 'Button' || tag(child) === 'button')) {
          if (row.includes('items-end') || classes(button).some(name => /^(?:-?mt-|pt-|self-end$)/.test(name.split(':').at(-1)))) {
            context.report({ node: button.openingElement, messageId: 'useAction' });
          }
        }
      },
    };
  },
};
