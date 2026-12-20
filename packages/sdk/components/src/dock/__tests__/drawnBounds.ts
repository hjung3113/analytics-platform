/** Resolve the renderer's CSS lengths against a test viewport. jsdom stores
 * these declarations but does not calculate a layout box. */
function length(expression: string, extent: number): number {
  const tokens = expression.match(/\d+(?:\.\d+)?(?:e-?\d+)?(?:px|%)?|[a-z]+|[-+*(),]/g) ?? [];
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

export function drawnBounds(group: HTMLElement, width: number, height: number) {
  const get = (key: 'left' | 'top' | 'width' | 'height', extent: number) =>
    length(group.style.getPropertyValue(`--dock-group-${key}`) || group.style[key], extent);
  return { x: get('left', width), y: get('top', height), width: get('width', width), height: get('height', height) };
}
