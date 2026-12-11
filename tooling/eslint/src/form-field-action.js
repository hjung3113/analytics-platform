// Limit reports to direct JSX siblings and statically visible layout utilities.
const isElement = node => node.type === 'JSXElement';
const tag = node => node.openingElement.name.name;
const breakpoints = ['', 'sm', 'md', 'lg', 'xl', 'wide', '2xl'];
const effectiveUtilities = (tokens, pattern, width) => {
  const matches = tokens.filter(token => token.width <= width && pattern.test(token.utility));
  const latest = Math.max(...matches.map(token => token.width));
  return matches.filter(token => token.width === latest).map(token => token.utility);
};
const display = /^(?:flex|inline-flex|hidden|block|inline|inline-block|grid|inline-grid|contents|table|flow-root)$/;
const direction = /^flex-(?:col|row)(?:-reverse)?$/;
const alignItems = /^items-/;
const offsetFamilies = [/^-?mt-/, /^pt-/, /^self-/];
const layoutUtilities = [display, direction, alignItems, ...offsetFamilies];
const noOffset = /^(?:-?mt|pt)-(?:0(?:\.0+)?|\[0(?:px|rem|em|%)?\])$/;

function tokens(text) {
  return text.trim().split(/\s+/).flatMap(word => {
    const parts = word.split(':');
    const utility = parts.pop().replace(/^!|!$/g, '');
    const width = breakpoints.indexOf(parts.join(':'));
    if (width === -1 || !layoutUtilities.some(pattern => pattern.test(utility))) return [];
    return [{ utility, width }];
  });
}

function combine(left, right) {
  if (right.length === 1 && right[0].length === 0) return left;
  return left.flatMap(a => right.map(b => [...a, ...b]));
}

function staticObjectClass(variants, entry) {
  if (entry.type !== 'Property' || entry.computed || entry.kind !== 'init') return variants;
  const key = entry.key.type === 'Identifier' ? entry.key.name : entry.key.value;
  if (typeof key !== 'string') return variants;
  const classes = tokens(key);
  if (classes.length === 0) return variants;
  if (entry.value.type === 'Literal') return entry.value.value ? combine(variants, [classes]) : variants;
  return combine(variants, [[], classes]);
}

function appendClasses(variants, node) {
  return combine(variants, classVariants(node));
}

function classVariants(node) {
  if (typeof node?.value === 'string') return [tokens(node.value)];
  switch (node?.type) {
    case 'TemplateLiteral': {
      // An interpolation can supply a complete class between spaces. Skip
      // partial classes such as `mt-${size}` whose utility depends on data.
      return node.quasis.reduce((variants, quasi, i) => {
        const text = quasi.value.cooked ?? '';
        const start = i === 0 ? text : text.replace(/^\S+/, '');
        const wholeClasses = quasi.tail ? start : start.replace(/\S+$/, '');
        const next = combine(variants, [tokens(wholeClasses)]);
        if (quasi.tail) return next;
        const following = node.quasis[i + 1].value.cooked ?? '';
        const atTokenStart = (i === 0 && text === '') || /\s$/.test(text);
        const atTokenEnd = (node.quasis[i + 1].tail && following === '') || /^\s/.test(following);
        return atTokenStart && atTokenEnd ? combine(next, classVariants(node.expressions[i])) : next;
      }, [[]]);
    }
    case 'ConditionalExpression':
      return [...classVariants(node.consequent), ...classVariants(node.alternate)];
    case 'LogicalExpression':
      if (node.operator === '&&') return [[], ...classVariants(node.right).filter(classes => classes.length > 0)];
      return [[]];
    case 'CallExpression':
      if (node.callee.type === 'Identifier' && node.callee.name === 'cn') return node.arguments.reduce(appendClasses, [[]]);
      return [[]];
    case 'ArrayExpression':
      return node.elements.reduce(appendClasses, [[]]);
    case 'ObjectExpression':
      return node.properties.reduce(staticObjectClass, [[]]);
    default:
      return [[]];
  }
}

function classes(node) {
  const attr = node.openingElement.attributes.find(attr => attr.type === 'JSXAttribute' && attr.name.name === 'className');
  return classVariants(attr?.value?.type === 'JSXExpressionContainer' ? attr.value.expression : attr?.value);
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

function horizontalAt(row, width) {
  const displays = effectiveUtilities(row, display, width);
  return displays.length > 0 && displays.every(value => value === 'flex' || value === 'inline-flex')
    && effectiveUtilities(row, direction, width).every(value => value.startsWith('flex-row'));
}

function offsetAt(button, width) {
  return offsetFamilies.some(family => {
    const values = effectiveUtilities(button, family, width);
    return values.length > 0 && values.every(value => value.startsWith('self-') ? value === 'self-end' : !noOffset.test(value));
  });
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
        const children = node.children.flatMap(rowChildren);
        const fields = children.filter(child => tag(child) === 'FormField');
        // Multiple direct fields make the relationship ambiguous, including
        // form-level submit/reset actions that serve the entire group.
        if (fields.length !== 1) return;
        const fieldBranches = conditionalBranches(fields[0], node);
        const rows = classes(node);
        const widths = breakpoints.map((_, width) => width);
        for (const button of children.filter(child => tag(child) === 'Button' || tag(child) === 'button')) {
          const buttonBranches = conditionalBranches(button, node);
          if ([...fieldBranches].some(([branch, arm]) => buttonBranches.has(branch) && buttonBranches.get(branch) !== arm)) continue;
          const offsets = classes(button);
          if (rows.some(row => widths.some(width => {
            if (!horizontalAt(row, width)) return false;
            const alignment = effectiveUtilities(row, alignItems, width);
            return (alignment.length > 0 && alignment.every(value => value === 'items-end')) ||
              offsets.some(button => offsetAt(button, width));
          }))) context.report({ node: button.openingElement, messageId: 'useAction' });
        }
      },
    };
  },
};
