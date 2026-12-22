import type { Locator } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence } from './support';

const PX_TOLERANCE = 1;

test.beforeEach(async ({ page }) => {
  await page.goto('/src/dev/fixtures/field-rows/index.html');
  await expect(page.getByRole('heading', { name: '권한 상세' })).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
});

test('FieldRow property keeps a long identifier inside the value column', async ({ page }) => {
  const list = page.getByRole('region', { name: '행별 배치' });
  const row = list.getByRole('term').filter({ hasText: /^공유 범위$/ }).locator('..');
  const geometry = await row.evaluate(el => {
    // Match the desktop Item property column. Force an identifier with no word breaks.
    el.style.width = '288px';
    const value = el.querySelector('dd')!;
    value.textContent = 'syntheticPropertyIdentifier'.repeat(6);
    const range = document.createRange();
    range.selectNodeContents(value);
    const lines = Array.from(range.getClientRects());
    const right = el.getBoundingClientRect().right;
    return { lineCount: lines.length, overflow: Math.max(...lines.map(line => line.right - right)) };
  });
  expect(geometry.lineCount).toBeGreaterThan(1);
  expect(geometry.overflow).toBeLessThanOrEqual(PX_TOLERANCE);
});

test('FieldRow aligns wrapped text to the left on the label baseline (#4085)', async ({ page }, testInfo) => {
  const list = page.getByRole('region', { name: '좁은 상세' });
  const value = list.getByRole('definition').first();
  const geometry = await value.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('span:last-child')!);
    const lines = Array.from(range.getClientRects());
    return {
      lines: lines.length,
      leftOffsets: lines.map(line => Math.abs(line.left - el.getBoundingClientRect().left)),
      baselineOffset: Math.abs(el.firstElementChild!.getBoundingClientRect().top - el.previousElementSibling!.firstElementChild!.getBoundingClientRect().top),
    };
  });
  expect(geometry.lines).toBeGreaterThan(1);
  expect(Math.max(...geometry.leftOffsets), 'wrapped line starts').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(geometry.baselineOffset, 'first baseline').toBeLessThanOrEqual(PX_TOLERANCE);

  const identifier = list.getByText(/^identifier/);
  const identifierGeometry = await identifier.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const valueRight = el.parentElement!.getBoundingClientRect().right;
    return Array.from(range.getClientRects()).map(line => line.right - valueRight);
  });
  expect(identifierGeometry.length).toBeGreaterThan(1);
  expect(Math.max(...identifierGeometry), 'unbroken identifier stays inside its value box').toBeLessThanOrEqual(PX_TOLERANCE);
  await evidence(page, testInfo, 'wrapped-field-row');
});

test('FieldRow keeps a one-line value and controls at the row end (#4085)', async ({ page }) => {
  const list = page.getByRole('region', { name: '좁은 상세' });
  for (const value of [
    list.getByText('2026-12-13'),
    list.getByText('사용 중'),
    list.getByRole('button', { name: '열기' }),
    list.getByRole('button', { name: '새로고침' }),
    list.getByRole('textbox', { name: '입력' }),
  ]) {
    const offset = await value.evaluate(el => {
      const row = el.closest('dd')!.parentElement!;
      const right = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      const label = row.firstElementChild!.getBoundingClientRect();
      const content = el.getBoundingClientRect();
      return { right: Math.abs(right - content.right), center: Math.abs((label.top + label.bottom - content.top - content.bottom) / 2) };
    });
    await expect(value).toBeVisible();
    expect(offset.right, 'row content edge').toBeLessThanOrEqual(PX_TOLERANCE);
    expect(offset.center, 'vertical center').toBeLessThanOrEqual(PX_TOLERANCE);
  }
});

test('Default FieldList columns respond to the list width and preserve full-width rows (#4085)', async ({ page }, testInfo) => {
  const card = page.getByRole('region', { name: '열 배치' });
  // One pixel below each threshold as well as on it.
  for (const { width, columns } of [
    { width: 27, columns: 1 }, { width: 28 - 1 / 16, columns: 1 }, { width: 28, columns: 2 },
    { width: 52 - 1 / 16, columns: 2 }, { width: 52, columns: 3 },
  ]) {
    const geometry = await card.evaluate(async (section, width) => {
      const list = section.querySelector('dl')!;
      list.closest<HTMLElement>('.w-full')!.style.width = `${width}rem`;
      // A resize is delivered after animation callbacks and before the following frame.
      for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
      const listBox = list.getBoundingClientRect();
      const [entry, long, , status] = Array.from(list.children);
      const entryBox = entry!.getBoundingClientRect();
      const longLabel = long!.firstElementChild!;
      const longValue = long!.lastElementChild!;
      const firstLineTop = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects()[0]!.top;
      };
      const listStyle = getComputedStyle(list);
      return {
        width: listBox.width,
        // The list takes the rows' inset between columns, so column rows span its content box.
        contentWidth: listBox.width - parseFloat(listStyle.paddingLeft) - parseFloat(listStyle.paddingRight),
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        rows: Array.from(list.children).map(row => {
          const box = row.getBoundingClientRect();
          return { left: box.left, width: box.width, labelTop: row.querySelector('dt')?.getBoundingClientRect().top };
        }),
        // Where the value is drawn, which can differ from where its stretched track starts.
        drawnOffsets: [0, 1, 2, 3, 4, 5, 6, 9].map(index => {
          const value = list.children[index]!.querySelector('dd')!;
          const range = document.createRange();
          range.selectNodeContents(value);
          const drawn = value.firstElementChild?.getBoundingClientRect() ?? range.getClientRects()[0]!;
          return Math.abs(drawn.left - value.getBoundingClientRect().left);
        }),
        entryGap: entry!.lastElementChild!.getBoundingClientRect().left - entry!.firstElementChild!.getBoundingClientRect().right,
        entryRightOffset: entryBox.right - parseFloat(getComputedStyle(entry!).paddingRight) - entry!.lastElementChild!.getBoundingClientRect().right,
        statusValueLeft: status!.lastElementChild!.getBoundingClientRect().left,
        entryValueLeft: entry!.lastElementChild!.getBoundingClientRect().left,
        longLabelWidth: longLabel.getBoundingClientRect().width,
        longLabelHeight: longLabel.getBoundingClientRect().height,
        longLabelLineHeight: parseFloat(getComputedStyle(longLabel).lineHeight),
        firstLineOffset: Math.abs(firstLineTop(longLabel) - firstLineTop(longValue)),
      };
    }, width);

    const firstColumn = geometry.rows[0]!.left;
    expect(geometry.rows.slice(1).findIndex(row => row.left === firstColumn) + 1, `${width}rem first row`).toBe(columns);
    const [narrative, ...outsideColumns] = geometry.rows.slice(6, 9);
    expect(Math.abs(narrative!.width - geometry.contentWidth), 'the narrative row spans every column').toBeLessThanOrEqual(PX_TOLERANCE);
    for (const row of outsideColumns) {
      expect(Math.abs(row.width - geometry.width), 'explicit layout and non-row child span the list').toBeLessThanOrEqual(PX_TOLERANCE);
    }
    if (columns === 1) {
      expect(geometry.entryRightOffset, 'narrow row value stays at the end').toBeLessThanOrEqual(PX_TOLERANCE);
    } else {
      for (let start = 0; start < 6; start += columns) {
        const labelTops = geometry.rows.slice(start, start + columns).map(row => row.labelTop!);
        expect(Math.max(...labelTops) - Math.min(...labelTops), 'labels align across columns').toBeLessThanOrEqual(PX_TOLERANCE);
      }
      expect(geometry.entryGap, 'label and value sit together').toBeLessThanOrEqual(geometry.rem);
      expect(Math.max(...geometry.drawnOffsets), `${width}rem values are drawn at their track start`).toBeLessThanOrEqual(PX_TOLERANCE);
      expect(geometry.longLabelWidth, 'label track cap').toBeLessThanOrEqual(7 * geometry.rem + PX_TOLERANCE);
      expect(geometry.longLabelHeight, 'long label wraps').toBeGreaterThan(geometry.longLabelLineHeight);
      expect(geometry.firstLineOffset, 'long label and value share a first line').toBeLessThanOrEqual(PX_TOLERANCE);
    }
    if (columns === 3) {
      expect(Math.abs(geometry.entryValueLeft - geometry.statusValueLeft), 'values share a track across rows').toBeLessThanOrEqual(PX_TOLERANCE);
    }
  }
  await evidence(page, testInfo, 'column-field-list');
});

test('a wide FieldRow shares the first column value edge (#4085)', async ({ page }, testInfo) => {
  const list = page.getByRole('region', { name: '열 배치' }).locator('dl');
  const { first, description, owner } = await list.evaluate(el => {
    const values = el.querySelectorAll(':scope > div > dd');
    return {
      first: values[0]!.getBoundingClientRect().left,
      description: values[6]!.getBoundingClientRect().left,
      owner: values[9]!.getBoundingClientRect().left,
    };
  });
  expect(Math.abs(description - first), 'description aligns with the first column value').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(Math.abs(description - owner), 'description aligns with the owner value').toBeLessThanOrEqual(PX_TOLERANCE);
  await evidence(page, testInfo, 'wide-field-value');
});

test('FieldList separates columns with a larger gap than labels and values (#4085)', async ({ page }, testInfo) => {
  const list = page.getByRole('region', { name: '열 배치' }).locator('dl');
  const { labelGap, columnGap, rem } = await list.evaluate(el => {
    const [longLabel, longValue] = el.children[1]!.children;
    const nextLabel = el.children[2]!.firstElementChild!;
    return {
      labelGap: longValue!.getBoundingClientRect().left - longLabel!.getBoundingClientRect().right,
      columnGap: nextLabel.getBoundingClientRect().left - longValue!.getBoundingClientRect().right,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    };
  });
  expect(Math.abs(labelGap - 0.75 * rem), 'label to value gap stays at 0.75rem').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(columnGap, 'space between the long value and the next label').toBeGreaterThanOrEqual(1.5 * rem - PX_TOLERANCE);
  await evidence(page, testInfo, 'field-list-column-gap');
});

test('a narrow default FieldList keeps one list of end-aligned rows (#4085)', async ({ page }) => {
  const list = page.getByRole('region', { name: '기본 배치' }).locator('dl');
  const gaps = await list.evaluate(el => Array.from(el.children).filter(row => row.querySelector('dd')).map(row => {
    const box = row.getBoundingClientRect();
    const value = row.querySelector('dd')!.getBoundingClientRect();
    return {
      width: Math.abs(box.width - el.getBoundingClientRect().width),
      right: Math.abs(box.right - parseFloat(getComputedStyle(row).paddingRight) - value.right),
    };
  }));
  expect(Math.max(...gaps.map(gap => gap.width)), 'full-width rows').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(Math.max(...gaps.map(gap => gap.right)), 'end-aligned values').toBeLessThanOrEqual(PX_TOLERANCE);
});

test('FieldRow aligns stacked short lines at the row end or column start (#4085)', async ({ page }) => {
  const single = page.getByRole('region', { name: '기본 값 묶음' });
  const columns = page.getByRole('region', { name: '열 값 묶음' });
  for (const [region, edge] of [[single, 'right'], [columns, 'left']] as const) {
    for (const line of [
      region.getByTestId('stack-name'),
      region.getByTestId('stack-id'),
      region.getByText('voc.read'),
      region.getByTestId('stack-approval'),
      region.getByRole('listitem').first().getByText('요청 조회'),
      region.getByTestId('stack-evidence'),
    ]) {
      const offset = await line.evaluate((el, edge) => {
        const value = el.closest('dd')!;
        const valueBox = value.getBoundingClientRect();
        const row = value.parentElement!;
        const start = edge === 'right'
          ? row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight)
          : valueBox.left;
        const range = document.createRange();
        range.selectNodeContents(el);
        // The last item on the key line is the status badge.
        const badge = el.nextElementSibling?.matches('.t-badge') ? el.nextElementSibling : null;
        const lineEdge = edge === 'right' && badge
          ? badge.getBoundingClientRect().right
          : range.getBoundingClientRect()[edge];
        return Math.abs(lineEdge - start);
      }, edge);
      expect(offset, `${await line.textContent()} at the ${edge} edge`).toBeLessThanOrEqual(PX_TOLERANCE);
    }
  }

  // A stacked item takes its content width in both layouts, so a pill or control is not drawn across the column.
  for (const region of [single, columns]) {
    for (const testId of ['stack-name', 'stack-id']) {
      const slack = await region.getByTestId(testId).evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return el.getBoundingClientRect().width - range.getBoundingClientRect().width;
      });
      expect(slack, `${testId} hugs its content`).toBeLessThanOrEqual(PX_TOLERANCE);
    }
  }

  const foldedLineOffsets = await single.getByTestId('stack-capability').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const valueLeft = el.closest('dd')!.getBoundingClientRect().left;
    return Array.from(range.getClientRects(), line => Math.abs(line.left - valueLeft));
  });
  expect(foldedLineOffsets.length).toBeGreaterThan(1);
  expect(Math.max(...foldedLineOffsets), 'wrapped stack item starts at the left').toBeLessThanOrEqual(PX_TOLERANCE);
});

test('FieldRow aligns the decider name with a wrapped email and preserves short stacks (#4085)', async ({ page }, testInfo) => {
  const single = page.getByRole('region', { name: '기본 사용자' });
  const columns = page.getByRole('region', { name: '열 사용자' });
  const edges = (name: Locator) => name.evaluate(el => {
    const lines = (node: Element) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return Array.from(range.getClientRects());
    };
    const value = el.closest('dd')!;
    const row = value.parentElement!;
    const sub = el.nextElementSibling!;
    const stack = el.closest('[data-field-stack]')!;
    return {
      rowEnd: row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight),
      stackStart: stack.getBoundingClientRect().left,
      subWraps: stack.hasAttribute('data-sub-wraps'),
      name: lines(el)[0]!,
      sub: lines(sub).map(line => ({ left: line.left, right: line.right })),
      subStart: sub.getBoundingClientRect().left,
      nameLineHeight: parseFloat(getComputedStyle(el).lineHeight),
      nameFontSize: parseFloat(getComputedStyle(el).fontSize),
      subLineHeight: parseFloat(getComputedStyle(sub).lineHeight),
      subFontSize: parseFloat(getComputedStyle(sub).fontSize),
    };
  });

  const short = await edges(single.getByText('김지민'));
  expect(short.sub).toHaveLength(1);
  expect(Math.abs(short.name.right - short.rowEnd), 'short name at the row end').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(Math.abs(short.sub[0]!.right - short.rowEnd), 'short second line at the row end').toBeLessThanOrEqual(PX_TOLERANCE);

  const long = await edges(single.getByText('이수현'));
  expect(long.sub.length).toBeGreaterThan(1);
  expect(long.subWraps, 'wrapped email activates the stack wrap marker').toBe(true);
  expect(Math.abs(long.name.left - long.subStart), 'name shares the wrapped second line’s left edge').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(Math.max(...long.sub.map(line => Math.abs(line.left - long.subStart))), 'wrapped second line starts at the left')
    .toBeLessThanOrEqual(PX_TOLERANCE);

  expect(long.nameLineHeight, 'name has normal line spacing').toBeGreaterThan(long.nameFontSize);
  expect(long.subLineHeight, 'wrapped second line has normal line spacing').toBeGreaterThan(long.subFontSize);

  const inColumn = await edges(columns.getByText('김지민'));
  expect(Math.abs(inColumn.name.left - inColumn.sub[0]!.left), 'both lines share the column start').toBeLessThanOrEqual(PX_TOLERANCE);

  await single.evaluate(el => { el.style.width = '60rem'; });
  await expect.poll(async () => {
    const widened = await edges(single.getByText('이수현'));
    return { emailLines: widened.sub.length, subWraps: widened.subWraps };
  }, { message: 'the wrap marker clears once the email fits on one line' }).toEqual({ emailLines: 1, subWraps: false });
  // At 60rem the column rule aligns both text lines at the start of the text stack beside the avatar.
  const widened = await edges(single.getByText('이수현'));
  expect(Math.abs(widened.name.left - widened.stackStart), 'name at the column start').toBeLessThanOrEqual(PX_TOLERANCE);
  expect(Math.abs(widened.sub[0]!.left - widened.stackStart), 'email at the column start').toBeLessThanOrEqual(PX_TOLERANCE);
  await single.scrollIntoViewIfNeeded();
  await evidence(page, testInfo, 'field-row-user-stack-after-widen');
});

test('FieldList columns keep the row inset in line with the section heading (#4085)', async ({ page }, testInfo) => {
  for (const name of ['좁은 패널', '넓은 패널']) {
    const offsets = await page.getByRole('region', { name }).evaluate(el => {
      const textLeft = (node: Element) => node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft);
      const heading = textLeft(el.querySelector('h3')!);
      const rows = Array.from(el.querySelectorAll('dl > div'));
      return {
        // The first row and the wide row both start a line, so both labels share the heading's left edge.
        first: rows[0]!.querySelector('dt')!.getBoundingClientRect().left - heading,
        wide: rows[2]!.querySelector('dt')!.getBoundingClientRect().left - heading,
      };
    });
    expect(Math.abs(offsets.first), `${name}: first label`).toBeLessThanOrEqual(PX_TOLERANCE);
    expect(Math.abs(offsets.wide), `${name}: wide label`).toBeLessThanOrEqual(PX_TOLERANCE);
  }
  await evidence(page, testInfo, 'field-list-panel-inset');
});

test('FieldList columns with date fields never cut a date (#4085)', async ({ page }, testInfo) => {
  for (const [rem, columns] of [[28, 1], [31, 1], [34, 1], [35, 2], [48, 2], [58, 2], [59, 3]] as const) {
    const list = page.getByRole('region', { name: `날짜 ${rem}rem` });
    const starts = await list.getByRole('textbox').evaluateAll(inputs => inputs.map(input => Math.round(input.getBoundingClientRect().left)));
    expect(new Set(starts).size, `${rem}rem columns`).toBe(columns);
    const cut = await list.getByRole('textbox').evaluateAll(inputs => inputs.map(input => input.scrollWidth - input.clientWidth));
    expect(Math.max(...cut), `${rem}rem clipped pixels`).toBeLessThanOrEqual(0);
    // The list still spans the section it sits in.
    const width = await list.locator('dl').evaluate(el => el.getBoundingClientRect().width);
    expect(Math.abs(width - rem * 16), `${rem}rem list width`).toBeLessThanOrEqual(PX_TOLERANCE);
  }
  await evidence(page, testInfo, 'field-list-date-columns');
});

test('a badge that leads with an indicator sits on its label line (#4085)', async ({ page }, testInfo) => {
  for (const name of ['좁은 심각도', '열 심각도']) {
    const offset = await page.getByRole('region', { name }).evaluate(el => {
      // Line centres, because the badge text is one step smaller than the label.
      const textCentre = (node: Node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getClientRects()[0]!;
        return box.top + box.height / 2;
      };
      const [label, value] = el.querySelector('dl > div')!.children;
      const text = Array.from(value!.firstElementChild!.childNodes).find(node => node.textContent === '높음')!;
      return textCentre(text) - textCentre(label!);
    });
    expect(Math.abs(offset), name).toBeLessThanOrEqual(PX_TOLERANCE);
  }
  await evidence(page, testInfo, 'severity-badge-line');
});

test('explicit row layouts keep their original geometry in a wide list (#4085)', async ({ page }) => {
  const list = page.getByRole('region', { name: '행별 배치' }).locator('dl');
  const layout = await list.evaluate(el => ({
    display: getComputedStyle(el).display,
    rows: Array.from(el.children, row => {
      const style = getComputedStyle(row);
      const box = row.getBoundingClientRect();
      const label = row.querySelector('dt')!.getBoundingClientRect();
      const value = row.querySelector('dd')!.getBoundingClientRect();
      return {
        display: style.display,
        columns: style.gridTemplateColumns,
        left: box.left,
        top: box.top,
        labelLeft: label.left,
        valueRight: value.right,
        width: box.width,
      };
    }),
    left: el.getBoundingClientRect().left,
    right: el.getBoundingClientRect().right,
    width: el.getBoundingClientRect().width,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  expect(layout.display).toBe('block');
  expect(layout.rows.map(row => row.display)).toEqual(['grid', 'grid', 'grid', 'flex', 'inline-flex']);
  expect(layout.rows.slice(0, 4).map(row => row.width)).toEqual(Array(4).fill(layout.width));
  expect(parseFloat(layout.rows[0]!.columns)).toBe(9 * layout.rem);
  expect(parseFloat(layout.rows[2]!.columns)).toBe(120);
  expect(layout.rows[3]!.labelLeft - layout.left).toBe(layout.rem);
  expect(layout.right - layout.rows[3]!.valueRight).toBe(layout.rem);
  expect(new Set(layout.rows.map(row => row.top)).size).toBe(layout.rows.length);
});

test('explicit rows use the FieldList spacing class (#4085)', async ({ page }, testInfo) => {
  const list = page.getByRole('region', { name: '행별 배치' }).locator('dl');
  const { spacing, rem } = await list.evaluate(el => ({
    spacing: parseFloat(getComputedStyle(el.children[0]!).marginBlockEnd) +
      parseFloat(getComputedStyle(el.children[1]!).marginBlockStart),
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  expect(spacing).toBe(rem / 4);
  await list.scrollIntoViewIfNeeded();
  await evidence(page, testInfo, 'explicit-field-list-spacing');
});

test('expanded region drawer footer aligns with the body column (#4085)', async ({ page }) => {
  const drawer = page.getByRole('dialog', { name: '지역 상세' });
  const heading = drawer.getByRole('heading', { name: '본문 정보' });
  const action = drawer.getByRole('button', { name: '계속' });
  await expect(heading).toBeVisible();
  await expect(action).toBeVisible();
  const [body, button] = await Promise.all([heading.boundingBox(), action.boundingBox()]);
  expect(Math.abs(body!.x - button!.x)).toBeLessThanOrEqual(PX_TOLERANCE);
});

function listGeometry(list: Locator) {
  return list.evaluate(el => {
    const style = getComputedStyle(el);
    const tracks = style.gridTemplateColumns;
    return {
      width: el.getBoundingClientRect().width,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      columns: style.display === 'grid' ? tracks.split(' ').length / 2 : 1,
    };
  });
}

async function expectListGeometry(list: Locator, rem: number, columns: number) {
  const geometry = await listGeometry(list);
  expect(geometry.columns, 'visible column count').toBe(columns);
  expect(Math.abs(geometry.width - rem * geometry.rem), 'visible list width').toBeLessThanOrEqual(PX_TOLERANCE);
}

// One load of the fixture page: every step only reads it, and the step names the rule that failed.
test('T1–T8 FieldList takes its columns and spacing from the caller’s layout', async ({ page }) => {
  await test.step('T1 FieldList picks columns from the caller’s width in a wider section', async () => {
    const lists = page.getByRole('region', { name: '목록 너비 지정' }).locator('dl');
    await expectListGeometry(lists.nth(0), 20, 1);
    await expectListGeometry(lists.nth(1), 30, 2);
  });
  await test.step('T2 a full-width date list keeps its width and the whole dates', async () => {
    const section = page.getByRole('region', { name: '부모를 채우는 날짜 목록' });
    await expectListGeometry(section.locator('dl'), 35, 2);
    const clipped = await section.getByRole('textbox').evaluateAll(inputs => inputs.map(input => input.scrollWidth - input.clientWidth));
    expect(clipped).toHaveLength(3);
    expect(Math.max(...clipped), 'clipped date pixels').toBeLessThanOrEqual(0);
  });
  await test.step('T3 a FieldList flex item takes the remaining width', async () => {
    await expectListGeometry(page.getByRole('region', { name: '가로 배치' }).locator('dl'), 39, 2);
  });
  await test.step('T4 a FieldList grid item spans the caller’s two tracks and their gap', async () => {
    const width = (60 - 2) / 3 * 2 + 1;
    await expectListGeometry(page.getByRole('region', { name: '격자 배치' }).locator('dl'), width, 2);
  });
  await test.step('T5 negative margins expand a FieldList across the parent inset', async () => {
    await expectListGeometry(page.getByRole('region', { name: '여백을 상쇄하는 목록' }).locator('dl'), 28, 2);
  });
  await test.step('T6 rows without an inset keep the caller’s list padding across the threshold', async () => {
    const lists = page.getByRole('region', { name: '목록 여백' }).locator('dl');
    for (const [index, width, columns] of [[0, 27, 1], [1, 28, 2]] as const) {
      const list = lists.nth(index);
      await expectListGeometry(list, width, columns);
      const offsetRem = await list.evaluate(el => {
        const label = el.querySelector('dt')!.getBoundingClientRect();
        return (label.left - el.getBoundingClientRect().left) / parseFloat(getComputedStyle(document.documentElement).fontSize);
      });
      expect(offsetRem, `${width}rem label inset`).toBe(1.5);
    }
  });
  await test.step('T7 divider and direct-child padding classes reach default rows', async () => {
    const row = page.getByRole('region', { name: '행 구분선' }).locator('dl > div').first();
    const geometry = await row.evaluate(el => {
      const style = getComputedStyle(el);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        border: parseFloat(style.borderBottomWidth),
        top: parseFloat(style.paddingTop) / rem,
        bottom: parseFloat(style.paddingBottom) / rem,
      };
    });
    expect(geometry).toEqual({ border: 1, top: 0.75, bottom: 0.75 });
  });
  await test.step('T8 a hidden FieldList does not create a grid gap', async () => {
    const section = page.getByRole('region', { name: '숨긴 목록' });
    const { distance, gap } = await section.evaluate(el => {
      const [above, below] = Array.from(el.querySelectorAll('p'), p => p.getBoundingClientRect());
      return { distance: below!.top - above!.bottom, gap: parseFloat(getComputedStyle(el).rowGap) };
    });
    expect(distance).toBe(gap);
  });
});

test('T9 content-sized FieldLists keep values on one line and columns stable', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  await page.reload();
  await expect(page.getByRole('heading', { name: '권한 상세' })).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  for (const [name, expectedColumns] of [
    ['짧은 내용 너비', undefined],
    ['긴 내용 너비', undefined],
    ['꺾이는 라벨 내용 너비', 2],
  ] as const) {
    const list = page.getByRole('region', { name }).locator('dl');
    const samples = await list.evaluate(async el => {
      const frames = [];
      for (let frame = 0; frame < 5; frame++) {
        await new Promise(requestAnimationFrame);
        const tracks = getComputedStyle(el).gridTemplateColumns;
        frames.push({
          width: el.getBoundingClientRect().width,
          columns: tracks === 'none' ? 1 : tracks.split(' ').length / 2,
          valueLines: [...el.querySelectorAll('dd')].map(value => {
            const range = document.createRange();
            range.selectNodeContents(value);
            return range.getClientRects().length;
          }),
        });
      }
      return frames;
    });
    for (const sample of samples) {
      expect(sample.width, name).toBeGreaterThan(0);
      expect(sample.columns, name).toBe(expectedColumns ?? samples[0]!.columns);
      expect(sample.valueLines, name).toEqual([1, 1, 1]);
    }
  }
  expect(errors).toEqual([]);
});

test('T10 adding and removing a date in a row updates the parent list columns', async ({ page }) => {
  const section = page.getByRole('region', { name: '나중에 추가되는 날짜' });
  const list = section.locator('dl');
  const toggle = section.getByRole('button', { name: '날짜 전환' });
  await expectListGeometry(list, 31, 2);
  await toggle.click();
  await expect.poll(async () => (await listGeometry(list)).columns, { timeout: 5_000 }).toBe(1);
  await toggle.click();
  await expect.poll(async () => (await listGeometry(list)).columns, { timeout: 5_000 }).toBe(2);
});
