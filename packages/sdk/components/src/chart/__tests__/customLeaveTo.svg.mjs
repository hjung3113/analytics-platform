import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mock, test } from 'node:test';

const engine = process.env.ECHARTS_TEST_ENGINE;
const load = file => import(engine ? pathToFileURL(resolve(engine, file + '.js')) : 'echarts/' + file);
const { init, use } = await load('core');
const { CustomChart, BarChart } = await load('charts');
const { GraphicComponent, GridComponent } = await load('components');
const { CanvasRenderer, SVGRenderer } = await load('renderers');
const { UniversalTransition } = await load('features');
use([CustomChart, BarChart, GraphicComponent, GridComponent, CanvasRenderer, SVGRenderer, UniversalTransition]);
mock.timers.enable({ apis: ['Date'], now: 1000 });

const green = '#12805c';
const purple = '#962eae';
const blue = '#253ab8';
const orange = '#b64931';
const modes = [undefined, 'byIndex', 'byName'];
const duration = 250;
const rect = (name, fill = green, x = 0, width = 12) => ({
  type: 'rect', name, shape: { x, y: 0, width, height: 12 }, style: { fill },
});
const leaving = (option, ms = duration, leaveTo = { x: 40 }) => ({
  ...option, leaveTo, updateAnimation: { duration: ms, easing: 'linear' },
});
const keyed = (id, value) => ({ id, value });
const series = (renderItem, data = [1], id = 'rows') => ({
  type: 'custom', id, coordinateSystem: 'none', renderItem, data,
});
const same = (actual, expected, message = 'same element instance') => assert.ok(actual === expected, message);
const ids = elements => elements.map(el => el.id);
const attrs = (tag, name) => tag?.match(new RegExp(' ' + name + '="([^"]*)"'))?.[1];

function scene(t, option, renderer = 'svg') {
  mock.timers.setTime(1000);
  // ECharts enables progressive scheduling only on Canvas. This fixture
  // exercises that scheduler and its display list with no pixel painting.
  const surface = renderer === 'canvas' ? { getContext: () => ({ clearRect() {} }) } : null;
  const chart = init(surface, null, { renderer, ssr: true, width: 320, height: 180 });
  t.after(() => chart.dispose());
  const zr = chart.getZr();
  if (surface) zr.painter.refresh = () => {};
  const set = (next, opts) => {
    chart.setOption(next, opts);
    zr.animation.stop();
  };
  set({ animation: true, animationDuration: 0, ...option });
  const tick = ms => {
    zr.animation.update();
    mock.timers.tick(ms);
    zr.animation.update();
  };
  const svg = () => chart.renderToSVGString();
  const paths = (...fills) => [...svg().matchAll(/<path\b[^>]*>/g)].map(([tag]) => tag)
    .filter(tag => fills.includes(attrs(tag, 'fill')));
  const onePath = fill => {
    const matches = paths(fill);
    assert.equal(matches.length, 1, 'one SVG path for ' + fill);
    return matches[0];
  };
  const view = (index = 0) => chart.getViewOfSeriesModel(chart.getModel().getSeriesByIndex(index));
  const display = name => zr.storage.getDisplayList(true, true).filter(el => el.name === name);
  return { chart, zr, set, tick, svg, paths, onePath, view, display };
}

function childScene(t, mode, initial, options = {}) {
  let child = initial;
  const fixture = scene(t, { series: [{ ...series(() => ({
    type: 'group', $mergeChildren: mode, children: child ? [rect('peer', blue, 90), child] : [rect('peer', blue, 90)],
  })), ...options }] });
  const parent = () => fixture.view().group.childAt(0);
  assert.ok(parent().childAt(1), 'initial child is drawn');
  const update = next => {
    child = next;
    fixture.set({ series: [{ data: [1] }] });
  };
  const exit = () => {
    const el = parent().childAt(1);
    update(null);
    fixture.tick(40);
    assert.ok(el.animators.some(animator => animator.scope === 'custom-leave'), 'initial exit is running');
    same(el.parent, parent(), 'initial exit still owns the original child');
  };
  return { ...fixture, parent, update, exit };
}

for (const hasExit of [true, false]) {
  test('appends reentering data above an equal-z peer while another row exits (' + (hasExit ? 'reentry' : 'no-exit control') + ')', t => {
    const peer = keyed('peer', 0);
    const neighbor = keyed('__proto__', -1);
    const original = keyed(7, 1);
    let draws = 0;
    const fixture = scene(t, { series: [series((_, api) => {
      const value = api.value(0);
      if (value === -1) return leaving(rect('neighbor', orange, 60), 900);
      if (value === 0) return rect('peer', blue);
      draws++;
      const mark = rect('keyed', value === 1 ? green : purple, 0, value === 3 ? 14 : 12);
      return hasExit ? leaving(mark) : mark;
    }, [original, peer, neighbor])] });
    const update = data => fixture.set({ series: [{ data }] });
    assert.deepEqual(fixture.paths(green, blue, orange).map(tag => attrs(tag, 'fill')), [green, blue, orange]);
    const first = fixture.display('keyed')[0];
    update([peer]);
    fixture.tick(40);
    assert.equal(fixture.paths(orange).length, 1, 'neighbor still exiting');
    assert.equal(fixture.display('keyed').length, Number(hasExit), 'outgoing keyed scene');
    const beforeReturn = draws;
    update([peer, keyed('7', 2)]);
    assert.equal(draws, beforeReturn + 1, 'renderItem runs once for the returning row');
    const current = fixture.display('keyed')[0];
    assert.ok(current !== first, 'fresh keyed element');
    const check = (stage, width, neighborVisible) => {
      const tags = fixture.paths(green, purple, blue, orange);
      assert.deepEqual({
        order: tags.map(tag => attrs(tag, 'fill')),
        hovered: fixture.zr.handler.findHover(6, 6).target?.name,
      }, { order: neighborVisible ? [blue, orange, purple] : [blue, purple], hovered: 'keyed' },
      stage + ' SVG paint order and findHover target');
      assert.deepEqual(ids(fixture.display('keyed')), ids([current]), stage + ' hidden-inclusive keyed display list');
      same(fixture.view()._data.getItemGraphicEl(1), current, stage + ' data graphic registration');
      assert.equal(current.shape.width, width, stage + ' live keyed width');
    };
    check('reentry', 12, true);
    fixture.tick(211);
    check('old deadline', 12, true);
    update([peer, keyed('7', 3)]);
    check('ordinary update', 14, true);
    fixture.tick(650);
    check('neighbor deadline', 14, false);
  });
}

const rectPart = (width, x = 0) => rect('part', green, x, width);
const parsedPart = pathData => ({ type: 'path', shape: { pathData } });
const compound = (paths, fill = green) => ({ type: 'compoundPath', name: 'target', shape: { paths }, style: { fill } });
const initialParts = () => [rectPart(12), parsedPart('M20 0L24 0L24 4Z')];
const wideParts = () => [rectPart(18), parsedPart('M30 0L36 0L36 6Z')];

for (const mode of modes) {
  for (const shape of [undefined, {}]) {
    test('preserves compound geometry and fill on a partial return (' + mode + ', ' + (shape ? 'empty shape' : 'omitted shape') + ')', t => {
      const f = childScene(t, mode, leaving(compound(initialParts())));
      const live = f.parent().childAt(1);
      const paths = live.shape.paths;
      const d = attrs(f.onePath(green), 'd');
      const bounds = live.getBoundingRect();
      f.exit();
      assert.equal(attrs(f.onePath(green), 'd'), d, 'outgoing outline is drawn before return');
      assert.doesNotThrow(() => f.update({ name: 'target', x: 10, transition: [], ...(shape && { shape }) }),
        'partial compound return accepts omitted paths');
      for (const time of [0, duration]) {
        f.tick(time);
        const tag = f.onePath(green);
        assert.equal(attrs(tag, 'd'), d, 'retained SVG outline');
        assert.equal(attrs(tag, 'transform'), 'translate(10 0)');
        same(f.parent().childAt(1), live, 'same compound');
        same(live.shape.paths, paths, 'same live subpaths');
        assert.equal(live.getBoundingRect().width, bounds.width);
      }
    });
  }

  const lists = [{ label: 'built-in geometry and parsed pathData', paths: wideParts, width: 36, count: 2 }];
  if (mode === undefined) {
    lists.push({ label: 'larger list', paths: () => [...wideParts(), rectPart(6, 50)], width: 56, count: 3 });
    lists.push({ label: 'explicit empty list', paths: () => [], width: 0, count: 0 });
  }
  for (const { label, paths, width, count } of lists) {
    test('redraws a returning compound from supplied paths without style (' + mode + ', ' + label + ')', t => {
      const f = childScene(t, mode, leaving(compound(initialParts())));
      const live = f.parent().childAt(1);
      const oldOutline = attrs(f.onePath(green), 'd');
      assert.match(oldOutline, /^M0 0l12 /);
      assert.equal(live.getBoundingRect().width, 24, 'cache initial bounds');
      f.exit();
      assert.equal(attrs(f.onePath(green), 'd'), oldOutline, 'cache departing SVG outline');
      assert.equal(live.getBoundingRect().width, 24, 'cache departing bounds');
      assert.doesNotThrow(() => f.update({ name: 'target', shape: { paths: paths() } }),
        'return can install the complete path list');
      for (const time of [0, duration]) {
        f.tick(time);
        const tags = f.paths(green);
        const outline = attrs(tags[0], 'd');
        if (count) {
          assert.equal(tags.length, 1);
          assert.match(outline, /^M0 0l18 .*M30 0L36 0L36 6Z/, 'returned SVG d before bounds lookup');
          if (count === 3) assert.match(outline, /M50 0l6 /, 'extra subpath in SVG');
        } else {
          assert.ok(!outline, 'empty declaration clears the previous SVG d before bounds lookup');
        }
        same(f.parent().childAt(1), live);
        assert.equal(live.shape.paths.length, count);
        assert.ok(live.shape.paths.every(path => typeof path.buildPath === 'function'), 'renderer subpaths');
        assert.equal(live.getBoundingRect().width, width, 'returned compound bounds');
      }
    });
  }
}

test('constructs typed fresh compound geometry and still requires paths', t => {
  const f = childScene(t, undefined, leaving(compound(initialParts())));
  const previous = f.parent().childAt(1);
  f.exit();
  f.update(compound([rectPart(28)], purple));
  const current = f.parent().childAt(1);
  assert.ok(current !== previous);
  for (const time of [0, duration]) {
    f.tick(time);
    assert.match(attrs(f.onePath(purple), 'd'), /^M0 0l28 /);
    assert.equal(current.getBoundingRect().width, 28);
  }
  assert.throws(() => scene(t, { series: [series(() => ({ type: 'compoundPath', shape: {} }))] }),
    { message: process.env.NODE_ENV === 'production' ? '' : 'shape.paths must be specified in compoundPath' });
});

const nested = (children, merge) => ({
  type: 'group', name: 'target', children, ...(merge && { $mergeChildren: merge }),
});
for (const mode of modes) {
  test('merges children on a typeless returning group (' + mode + ')', t => {
    const f = childScene(t, mode, leaving(nested([rect('child')])));
    const group = f.parent().childAt(1);
    f.onePath(green);
    f.exit();
    f.update({ name: 'target', x: 10, transition: [], children: [rect('child', purple, 4, 20), rect('added', orange, 40)] });
    for (const time of [0, duration]) {
      f.tick(time);
      same(f.parent().childAt(1), group);
      assert.equal(group.childCount(), 2, 'returned group applies new child count');
      const tag = f.onePath(purple);
      assert.match(attrs(tag, 'd'), /^M4 0l20 /, 'returned child geometry');
      assert.equal(attrs(tag, 'transform'), 'translate(10 0)');
      f.onePath(orange);
      assert.equal(f.paths(green).length, 0, 'returned child fill');
    }
  });
}

for (const [policy, option, removes] of [
  ['default after byName', {}, false],
  ['byIndex', { $mergeChildren: 'byIndex' }, false],
  ['byName', { $mergeChildren: 'byName' }, true],
  ['false', { $mergeChildren: false }, true],
  ['legacy name', { diffChildrenByName: true }, true],
]) {
  for (const supplied of [false, true]) {
    test('applies the returned group\'s current child merge policy (' + policy + ', ' + (supplied ? 'empty' : 'omitted') + ')', t => {
      const f = childScene(t, undefined, leaving(nested([leaving(rect('child'))], 'byName')));
      const group = f.parent().childAt(1);
      const child = group.childAt(0);
      f.onePath(green);
      f.exit();
      f.update({ name: 'target', ...option, ...(supplied && { children: [] }) });
      if (removes && policy !== 'false') {
        same(group.childAt(0), child);
        assert.ok(child.animators.some(animator => animator.scope === 'custom-leave'), 'name diff starts a child exit');
      }
      f.tick(duration + 1);
      same(f.parent().childAt(1), group);
      same(group.childAt(0), removes ? undefined : child, 'current merged child identity');
      assert.equal(f.paths(green).length, removes ? 0 : 1, 'current merge policy SVG');
    });
  }
}

for (const mode of [undefined, 'byIndex']) {
  test('applies the returned group\'s current child merge policy (shorter sparse ' + mode + ')', t => {
    const children = [rect('first', blue, 5), rect('hole', green), rect('survivor', purple, 30), leaving(rect('tail', orange, 60))];
    const initial = nested(children, 'byName');
    const f = childScene(t, undefined, leaving(initial));
    const group = f.parent().childAt(1);
    const [, hole, survivor, tail] = group.children();
    assert.equal(f.paths(green, purple, orange).length, 3);
    f.exit();
    f.update({ name: 'target', $mergeChildren: mode, children: [children[0], null, rect('survivor', purple, 33, 20)] });
    assert.equal(hole.ignore, true, 'return hides the sparse slot');
    same(group.childAt(2), survivor, 'return keeps the later child index');
    same(group.childAt(3), tail, 'tail remains while it exits');
    assert.ok(tail.animators.some(animator => animator.scope === 'custom-leave'));
    f.tick(duration + 1);
    assert.equal(group.childCount(), 3);
    assert.equal(f.paths(orange, green).length, 0);
    assert.match(attrs(f.onePath(purple), 'd'), /^M33 0l20 /);
    f.update(nested([children[0], rect('hole', green), rect('survivor', purple, 33, 20)], mode));
    same(group.childAt(1), hole);
    same(group.childAt(2), survivor);
    f.onePath(green);
  });
}

for (const typed of [false, true]) {
  test('applies the returned group\'s current child merge policy (fresh ' + (typed ? 'typed group' : 'false list') + ')', t => {
    const f = childScene(t, undefined, leaving(nested([rect('same')])));
    const group = f.parent().childAt(1);
    const child = group.childAt(0);
    f.onePath(green);
    f.exit();
    f.update({
      ...(typed && { type: 'group' }), name: 'target', $mergeChildren: false, children: [rect('same', purple, 5, 20)],
    });
    for (const time of [0, duration]) {
      f.tick(time);
      const current = f.parent().childAt(1);
      assert.equal(current === group, !typed);
      assert.equal(current.childCount(), 1);
      assert.ok(current.childAt(0) !== child, 'replaced list constructs even an identically named child');
      assert.match(attrs(f.onePath(purple), 'd'), /^M5 0l20 /);
    }
  });
}

const textOption = text => ({ style: { text, fill: blue } });
const clipOption = width => ({ type: 'rect', shape: { x: 0, y: 0, width, height: 30 } });

for (const mode of modes) {
  for (const action of ['omit', 'update', 'remove text', 'remove clip']) {
    test('applies partial rectangle return options and removes explicit attachments (' + mode + ', ' + action + ')', t => {
      const mark = rect('target');
      const initial = {
        ...mark,
        style: { ...mark.style, stroke: orange, lineWidth: 2 },
        textContent: textOption('original label'), clipPath: clipOption(20),
      };
      const f = childScene(t, mode, leaving(initial));
      const live = f.parent().childAt(1);
      const { style, shape } = live;
      const text = live.getTextContent();
      const clip = live.getClipPath();
      f.onePath(green);
      assert.match(f.svg(), /original label/);
      assert.match(f.svg(), /<clipPath/);
      f.exit();
      const changed = action === 'update';
      const update = { name: 'target', x: 10, transition: [] };
      if (changed) Object.assign(update, {
        style: { fill: purple }, shape: { width: 24 },
        textContent: textOption('updated label'), clipPath: clipOption(30),
      });
      if (action === 'remove text') update.textContent = false;
      if (action === 'remove clip') update.clipPath = false;
      f.update(update);
      for (const time of [0, duration]) {
        f.tick(time);
        same(f.parent().childAt(1), live, 'in-place rectangle return');
        const tag = f.onePath(changed ? purple : green);
        assert.equal(attrs(tag, 'transform'), 'translate(10 0)');
        assert.equal(attrs(tag, 'd'), changed ? 'M0 0l24 0l0 12l-24 0Z' : 'M0 0l12 0l0 12l-12 0Z');
        assert.equal(live.style === style, !changed, 'explicit style replacement');
        same(live.shape, shape, 'shape is merged in place');
        assert.equal(attrs(tag, 'stroke'), changed ? undefined : orange, 'omitted stroke in explicit replacement');
        same(live.getTextContent(), action === 'remove text' ? null : text, 'explicit text removal');
        same(live.getClipPath(), action === 'remove clip' ? null : clip, 'explicit clip removal');
        const svg = f.svg();
        assert.equal(svg.includes('<clipPath'), action !== 'remove clip', 'clip in SVG');
        assert.equal(svg.includes('original label'), !changed && action !== 'remove text');
        assert.equal(svg.includes('updated label'), changed);
        if (changed) {
          assert.equal(clip.shape.width, 30);
          assert.match(svg, /M0 0l30 0l0 30l-30 0Z/, 'updated clip geometry in SVG');
        }
      }
    });
  }
}

test('explicit attachment removal takes precedence over legacy text on return', t => {
  const f = childScene(t, undefined, leaving({ ...rect('target'), textContent: textOption('original label') }));
  f.onePath(green);
  assert.match(f.svg(), /original label/);
  f.exit();
  f.update({ name: 'target', textContent: false, style: { fill: purple, text: 'legacy label' } });
  for (const time of [0, duration]) {
    f.tick(time);
    same(f.parent().childAt(1).getTextContent(), null, 'explicit text removal wins over legacy style');
    f.onePath(purple);
    assert.doesNotMatch(f.svg(), /(?:original|legacy) label/);
  }
});

test('keeps a new exit when an older export abort settles after a typeless return', async t => {
  const initial = leaving(rect('target'), duration, { style: { opacity: 0.4 } });
  const f = childScene(t, 'byName', initial);
  const live = f.parent().childAt(1);
  f.onePath(green);
  f.exit();
  assert.match(f.chart.getDataURL(), /^data:image\/svg\+xml/);
  assert.equal(live.ignore, true, 'abort temporarily hides the departing element');
  assert.deepEqual(ids(f.display('target')), ids([live]), 'hidden outgoing entry is observable');
  f.update({ name: 'target', x: 10, transition: [] });
  assert.equal(live.ignore, false, 'restored normal ignore value');
  f.onePath(green);
  f.update(null);
  f.tick(0);
  await Promise.resolve();
  same(live.parent, f.parent(), 'old abort leaves second exit attached');
  f.tick(211);
  same(live.parent, f.parent(), 'second exit survives old deadline');
  f.onePath(green);
  f.tick(40);
  assert.equal(f.paths(green).length, 0, 'removed at own deadline');
  assert.deepEqual(f.display('target'), []);
});

test('restores the original normal animation destination rather than the sampled position', t => {
  const f = childScene(t, 'byName', leaving(rect('target'), duration, { x: 90 }));
  const live = f.parent().childAt(1);
  f.onePath(green);
  f.update({ type: 'rect', name: 'target', x: 50, updateAnimation: { duration: 200, easing: 'linear' } });
  f.tick(40);
  assert.equal(live.x, 10, 'sampled normal update before exit');
  f.exit();
  f.update({ name: 'target', transition: [] });
  assert.equal(live.x, 50, 'restored normal animation destination');
  for (const time of [0, duration]) {
    f.tick(time);
    assert.equal(attrs(f.onePath(green), 'transform'), 'translate(50 0)');
  }
});

test('detached exit callback leaves the live replacement and a new parent intact', async t => {
  const f = childScene(t, 'byName', leaving(rect('target'), duration, { style: { opacity: 0.4 } }));
  const outgoing = f.parent().childAt(1);
  f.onePath(green);
  f.exit();
  assert.match(f.chart.getDataURL(), /^data:image\/svg\+xml/);
  const otherParent = f.view().group;
  // Reparent before deferred cleanup. The original parent has lost authority.
  otherParent.add(outgoing);
  f.update(rect('target', purple, 20, 16));
  const live = f.parent().childAt(1);
  await Promise.resolve();
  same(outgoing.parent, otherParent, 'stale callback leaves reparented element attached');
  for (const time of [0, duration]) {
    f.tick(time);
    same(f.parent().childAt(1), live);
    same(live.parent, f.parent());
    assert.equal(live.ignore, false);
    assert.match(attrs(f.onePath(purple), 'd'), /^M20 0l16 /);
  }
  assert.deepEqual(ids(f.display('target')), ids([live, outgoing]), 'replacement plus separately owned hidden entry');
});

const peer = keyed('peer', 0);
const row = (value, id = 7) => keyed(id, value);
const rowOption = (_, api) => {
  const value = api.value(0);
  if (value === 0) return rect('peer', blue, 90);
  if (value < 0) return false;
  return leaving(rect('keyed', value === 1 ? green : purple, value * 15), value === 1 ? 250 : 500);
};
const pending = (view, id = '7') => [...(view._exitingItems?.get(id) ?? [])];

for (const suppress of [false, true]) {
  test('keeps DataDiffer occurrence order when duplicate data IDs return separately (' + (suppress ? 'falsy first' : 'visible first') + ')', t => {
    const f = scene(t, { series: [series(rowOption, [row(1), row(2, '7'), row(3, '__proto__'), peer])] });
    const update = data => f.set({ series: [{ data }] });
    const view = f.view();
    const [first, second, distinct] = f.display('keyed');
    assert.equal(f.paths(green, purple).length, 3);
    update([peer]);
    f.tick(40);
    assert.equal(f.paths(green, purple).length, 3, 'all original exits drawn');
    assert.deepEqual(ids(pending(view)), ids([first, second]), 'ordered duplicates in exit registry');
    assert.deepEqual(ids(pending(view, '__proto__')), ids([distinct]));
    const value = suppress ? -1 : 4;
    update([row(value, '7'), peer]);
    same(first.parent, null, 'first occurrence retired');
    assert.deepEqual(ids(pending(view)), ids([second]), 'exact occurrence cleanup leaves second registered');
    same(second.parent, view.group);
    assert.equal(f.display('keyed').length, suppress ? 2 : 3, 'falsy return adds no mark');
    f.tick(211);
    same(second.parent, view.group, 'second survives first deadline');
    if (!suppress) {
      update([row(4, '7'), row(5), peer]);
      same(second.parent, null, 'second return retires second outgoing occurrence');
      assert.deepEqual(pending(view), []);
      assert.deepEqual(ids(pending(view, '__proto__')), ids([distinct]));
    }
    f.tick(250);
    assert.deepEqual(pending(view), []);
    same(distinct.parent, null);
    same(second.parent, null);
    assert.equal(f.paths(green, purple).length, suppress ? 0 : 2);
  });
}

test('clears a synchronously completed exit before an identical ID returns', t => {
  const f = scene(t, { series: [series((_, api) => api.value(0) === 1
    ? leaving(rect('keyed'), 0, { x: 0 }) : rowOption(_, api), [row(1), peer])] });
  const view = f.view();
  const old = f.display('keyed')[0];
  f.onePath(green);
  f.set({ series: [{ data: [peer] }] });
  assert.equal(view._exitingItems?.size, 0, 'synchronous exit clears the just-registered entry');
  assert.deepEqual(f.display('keyed'), [], 'no hidden outgoing element after synchronous exit');
  f.set({ series: [{ data: [row(2, '7'), peer] }] });
  assert.equal(f.display('keyed').length, 1);
  assert.ok(f.display('keyed')[0] !== old);
  f.onePath(purple);
});

for (const operation of ['dispose', 'progressive reset']) {
  test('clears only the exiting view on ' + operation, t => {
    const f = scene(t, { series: [
      series(rowOption, [row(1), peer], 'a'),
      series(rowOption, [row(1), peer], 'b'),
    ] }, operation === 'progressive reset' ? 'canvas' : 'svg');
    const a = f.view(0);
    const b = f.view(1);
    assert.equal(f.display('keyed').length, 2);
    f.set({ series: [{ id: 'a', data: [peer] }, { id: 'b', data: [peer] }] });
    f.tick(40);
    const [aOld] = pending(a);
    const [bOld] = pending(b);
    assert.ok(aOld && bOld && aOld !== bOld, 'two views own independent exits');
    if (operation === 'dispose') {
      // Track disposal during an actual series removal (replaceMerge).
      const dispose = a.dispose.bind(a);
      let called = false;
      a.dispose = () => { called = true; dispose(); };
      f.set({ series: [{ id: 'b' }] }, { replaceMerge: ['series'] });
      assert.ok(called, 'removed chart view is disposed');
    } else {
      f.set({ series: [{ id: 'a', progressive: 1, progressiveThreshold: 1, data: [peer, row(4, 'new')] }] });
      same(a._data, null, 'scheduler entered progressive preparation');
    }
    same(a._exitingItems, null, 'cleared exit registry for the affected view');
    assert.equal(aOld.animators.some(animator => animator.scope === 'custom-leave'), false);
    assert.deepEqual(ids(f.display('keyed').filter(el => el === aOld || el === bOld)), ids([bOld]), 'reset view leaves no display entry');
    assert.deepEqual(ids(pending(b)), ids([bOld]));
    same(bOld.parent, b.group);
    f.tick(211);
    same(bOld.parent, null, 'other view completes on its own');
    assert.deepEqual(pending(b), []);
  });
}

test('keeps ordinary typeless group children and applies typed updates', t => {
  const f = childScene(t, undefined, nested([rect('child')]));
  const group = f.parent().childAt(1);
  const child = group.childAt(0);
  f.onePath(green);
  f.update({ name: 'target', children: [rect('child', purple, 4, 20)] });
  same(group.childAt(0), child);
  f.onePath(green);
  assert.equal(f.paths(purple).length, 0);
  f.update(nested([rect('child', purple, 4, 20)]));
  same(group.childAt(0), child);
  assert.match(attrs(f.onePath(purple), 'd'), /^M4 0l20 /);
});

const originalPathData = 'M0 0L12 0L12 12Z';
const sameBoundsPathData = 'M0 0L0 12L12 12Z';
const largerPathData = 'M0 0L20 0L20 16Z';
const originalPathBounds = { x: 0, y: 0, width: 12, height: 12 };
const largerPathBounds = { x: 0, y: 0, width: 20, height: 16 };
const targetPath = pathData => ({ type: 'path', name: 'target', shape: { pathData }, style: { fill: green } });

function assertLivePath(f, live, d, bounds, stage) {
  assert.equal(attrs(f.onePath(green), 'd'), d, stage + ' SVG d before bounds lookup');
  same(f.parent().childAt(1), live, stage + ' live child');
  assert.deepEqual(ids(f.display('target')), ids([live]), stage + ' no stale display entry');
  assert.ok(!live.animators.some(animator => animator.scope === 'custom-leave'), stage + ' no active exit');
  const { x, y, width, height } = live.getBoundingRect();
  assert.deepEqual({ x, y, width, height }, bounds, stage + ' exact bounds');
}

function exitingTargetPath(t, mode) {
  const f = childScene(t, mode, leaving(targetPath(originalPathData)));
  const outgoing = f.parent().childAt(1);
  assertLivePath(f, outgoing, originalPathData, originalPathBounds, 'initial');
  f.exit();
  assert.equal(attrs(f.onePath(green), 'd'), originalPathData, 'original path is painted during exit');
  return { f, outgoing };
}

function assertPathReturn(f, live, d, bounds) {
  assertLivePath(f, live, d, bounds, 'return');
  f.tick(duration - 40 + 1);
  assertLivePath(f, live, d, bounds, 'past old leave deadline');
}

for (const mode of modes) {
  test(`typeless path reentry (${mode ?? 'default'})`, t => {
    const { f, outgoing } = exitingTargetPath(t, mode);
    const pathData = mode === undefined ? sameBoundsPathData : largerPathData;
    const bounds = mode === undefined ? originalPathBounds : largerPathBounds;
    f.update({ name: 'target', shape: { pathData } });
    assertPathReturn(f, outgoing, pathData, bounds);
  });
}

for (const shape of [undefined, {}]) {
  test(`typeless path reentry preserves omitted pathData (${shape ? 'empty shape' : 'omitted shape'})`, t => {
    const { f, outgoing } = exitingTargetPath(t, undefined);
    f.update({ name: 'target', ...(shape && { shape }) });
    assertPathReturn(f, outgoing, originalPathData, originalPathBounds);
  });
}

test('typed path reentry follows replacement', t => {
  const { f, outgoing } = exitingTargetPath(t, undefined);
  f.update(targetPath(largerPathData));
  const live = f.parent().childAt(1);
  assert.ok(live !== outgoing, 'typed return creates a new child');
  assertPathReturn(f, live, largerPathData, largerPathBounds);
  same(outgoing.parent, null, 'outgoing child is detached after its old deadline');
});

test('keeps ordinary typeless path geometry and recreates typed path and image when specified', t => {
  const path = pathData => ({ type: 'path', name: 'target', shape: { pathData }, style: { fill: green } });
  const f = childScene(t, undefined, path('M0 0L12 0L12 12Z'));
  const initial = f.parent().childAt(1);
  const d = attrs(f.onePath(green), 'd');
  f.update({ name: 'target', shape: { pathData: 'M0 0L20 0L20 20Z' } });
  same(f.parent().childAt(1), initial);
  assert.equal(attrs(f.onePath(green), 'd'), d, 'ordinary typeless update keeps parsed geometry');
  f.update(path('M0 0L20 0L20 20Z'));
  assert.ok(f.parent().childAt(1) !== initial);
  assert.match(attrs(f.onePath(green), 'd'), /20/);
  const image = name => ({
    type: 'image', name: 'target', style: { image: name + '.png', x: 0, y: 0, width: 20, height: 20 },
  });
  f.update(image('one'));
  const firstImage = f.parent().childAt(1);
  f.update({ name: 'target', x: 6 });
  same(f.parent().childAt(1), firstImage);
  assert.match(f.svg(), /one\.png/);
  f.update(image('two'));
  assert.ok(f.parent().childAt(1) !== firstImage);
  assert.match(f.svg(), /two\.png/);
});

test('keeps ordinary universal transition recreation precedence', t => {
  let option = leaving(rect('target'));
  const f = scene(t, { series: [{ ...series(() => option), universalTransition: true }] });
  const update = next => {
    option = next;
    f.set({ series: [{ data: [1] }] });
  };
  const root = f.view().group.childAt(0);
  f.onePath(green);
  update(leaving(rect('target', purple, 4, 20)));
  assert.ok(f.view().group.childAt(0) !== root, 'universal transition recreates the typed root');
  f.onePath(purple);
  assert.throws(() => update({ name: 'target', x: 6 }),
    { message: process.env.NODE_ENV === 'production' ? '' : 'graphic type "undefined" can not be found.' });
});

for (const shape of [undefined, {}]) {
  test('keeps ordinary compound partial geometry (' + (shape ? 'empty shape' : 'omitted shape') + ')', t => {
    const f = childScene(t, undefined, compound(initialParts()));
    const live = f.parent().childAt(1);
    const paths = live.shape.paths;
    const d = attrs(f.onePath(green), 'd');
    assert.doesNotThrow(() => f.update({ type: 'compoundPath', name: 'target', ...(shape && { shape }) }),
      'ordinary compound accepts omitted paths');
    same(f.parent().childAt(1), live);
    same(live.shape.paths, paths);
    assert.equal(attrs(f.onePath(green), 'd'), d);
  });
}

test('keeps ordinary compound positional updates and compatible path instances', t => {
  const f = childScene(t, undefined, compound([rectPart(12)]));
  const live = f.parent().childAt(1);
  const part = live.shape.paths[0];
  f.onePath(green);
  f.update(compound([rectPart(18)], purple));
  same(f.parent().childAt(1), live);
  same(live.shape.paths[0], part);
  assert.match(attrs(f.onePath(purple), 'd'), /^M0 0l18 /);
});

test('keeps ordinary graphic leave and bar chart data updates', t => {
  const f = scene(t, {
    xAxis: { type: 'category', data: ['a'] }, yAxis: { max: 10 },
    series: [{ type: 'bar', animation: false, data: [3], itemStyle: { color: purple } }],
    graphic: [{ id: 'plain', ...leaving(rect('plain'), duration, { style: { opacity: 0.4 } }) }],
  });
  const bar = attrs(f.onePath(purple), 'd');
  f.onePath(green);
  f.set({ graphic: [{ id: 'plain', $action: 'remove' }], series: [{ data: [7] }] });
  f.tick(40);
  assert.notEqual(attrs(f.onePath(purple), 'd'), bar, 'ordinary bar redraw');
  assert.match(attrs(f.onePath(green), 'fill-opacity'), /^0\./, 'shared graphic leave runs');
  f.tick(501);
  assert.equal(f.paths(green).length, 0, 'shared graphic removal completes');
  f.onePath(purple);
});
