/** Resolve the renderer's CSS lengths against a test viewport. jsdom stores
 * these declarations but does not calculate a layout box. */
function length(expression: string, extent: number, variable: (name: string) => string): number {
  const tokens = expression.match(/--[a-z][a-z0-9-]*|\d+(?:\.\d+)?(?:e-?\d+)?(?:px|%)?|[a-z]+|[-+*(),]/g) ?? [];
  let index = 0;
  function value(): number {
    const token = tokens[index++];
    if (token === '-') return -value();
    if (token === '(') {
      const result = sum();
      if (tokens[index++] !== ')') throw new Error(expression);
      return result;
    }
    if (token && /\d/.test(token)) return Number.parseFloat(token) * (token.endsWith('%') ? extent / 100 : 1);
    if (tokens[index++] !== '(') throw new Error(expression);
    if (token === 'var') {
      const name = tokens[index++];
      if (name === undefined) throw new Error(expression);
      const resolved = variable(name);
      const fallback = tokens[index] === ',' ? (index++, sum()) : undefined;
      if (tokens[index++] !== ')') throw new Error(expression);
      if (resolved && resolved !== 'initial') return length(resolved, extent, variable);
      if (fallback === undefined) throw new Error(`Missing CSS length ${name}`);
      return fallback;
    }
    const args = [sum()];
    while (tokens[index] === ',') {
      index++;
      args.push(sum());
    }
    if (tokens[index++] !== ')') throw new Error(expression);
    const [first, second, third] = args;
    if (token === 'min') return Math.min(...args);
    if (token === 'max') return Math.max(...args);
    if (first === undefined) throw new Error(expression);
    if (token === 'calc') return first;
    if (second === undefined) throw new Error(expression);
    if (token === 'round') return Math.round(first / second) * second;
    if (token === 'clamp' && third !== undefined) return Math.max(first, Math.min(second, third));
    throw new Error(expression);
  }
  function product(): number {
    let result = value();
    while (tokens[index] === '*') {
      index++;
      result *= value();
    }
    return result;
  }
  function sum(): number {
    let result = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const sign = tokens[index++] === '+' ? 1 : -1;
      result += sign * product();
    }
    return result;
  }
  const result = sum();
  if (index !== tokens.length) throw new Error(expression);
  return result;
}

export function drawnBounds(group: HTMLElement, width: number, height: number): { x: number; y: number; width: number; height: number } {
  const variable = (name: string) => {
    for (let scope: HTMLElement | null = group; scope; scope = scope.parentElement) {
      const value = scope.style.getPropertyValue(name);
      if (value) return value;
    }
    return '';
  };
  const parent = group.parentElement;
  const scope = parent?.hasAttribute('data-dock-split') && !parent.hasAttribute('data-dock-expanded')
    ? drawnBounds(parent, width, height) : { x: 0, y: 0, width, height };
  const prefix = group.hasAttribute('data-dock-separator') ? '--dock-' : '--dock-group-';
  const get = (key: 'left' | 'top' | 'width' | 'height', extent: number) =>
    length(group.style[key] || group.style.getPropertyValue(prefix + key), extent, variable);
  return {
    x: scope.x + get('left', scope.width), y: scope.y + get('top', scope.height),
    width: get('width', scope.width), height: get('height', scope.height),
  };
}
