/**
 * First draws of charts that mount together. The first runs at once; each later one gets a task of its own, so input and paint
 * come between them on a slow PC. Callers keep their order.
 */
const waiting: (() => void)[] = [];
let busy = false;

function next() {
  const draw = waiting.shift();
  if (!draw) { busy = false; return; }
  setTimeout(next);
  draw();
}

/** Returns a cancel function while the draw waits; undefined when it already ran. */
export function queueFirstDraw(draw: () => void): (() => void) | undefined {
  if (!busy) {
    busy = true;
    setTimeout(next);
    draw();
    return undefined;
  }
  waiting.push(draw);
  return () => {
    const index = waiting.indexOf(draw);
    if (index !== -1) waiting.splice(index, 1);
  };
}
