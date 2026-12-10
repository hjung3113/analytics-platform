// Menu spec status (#3768): reads one menu spec (`menus/<system>/<group>/docs/<menu>.md`, format owned by
// docs/design/menu-dev-flow.md §4, skeleton docs/templates/menu-spec.md) and prints one line: the next stage, the empty stage
// sections and the malformed ones, then one indented line per format error. Parsing is local.
//
//   node tooling/menu-spec/menu-spec-status.mjs <spec.md> [...]     (pnpm menu:status <spec.md>)
//   node tooling/menu-spec/menu-spec-status.mjs --all               every spec under menus/*/*/docs/ (CI)
//   node tooling/menu-spec/menu-spec-status.mjs --self-test
//
// Exit status: 0 = every spec is well-formed (empty stage sections are warnings: they only decide the next stage),
// 1 = at least one format error, 2 = usage error, an unreadable file, or `--all` finding no spec.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, postprocess, preprocess } from 'micromark';

/** Stage sections in order, with the decision-ID prefixes each may hold. `P` is the panel-build stage (own skill), before 4. */
export const STAGES = [
  { token: '1', title: '질문과 데이터 의미', prefixes: ['Q'] },
  { token: '2', title: '데이터 계약', prefixes: ['D'], layered: true },
  { token: '3', title: '패널 정의', prefixes: ['P'], layered: true },
  { token: 'P', title: '패널 만들기', prefixes: ['P'] },
  { token: '4', title: '화면 구조', prefixes: ['S'] },
  { token: '5', title: '선언과 뼈대', prefixes: ['D'], results: true },
  { token: '6', title: '조립', prefixes: ['S'], results: true },
  { token: '7', title: '모양 마무리', prefixes: ['S'], results: true },
];
/** Optional trailing section for post-launch URL items; defaults to «해당 없음». */
const APPENDIX = { token: '부록', title: '게시 후 URL 항목', prefixes: ['D', 'P', 'S'], optional: true };
/** The three layers of stages 2 and 3 (§3 of the design doc); each decision there sits under one. */
export const LAYERS = ['계약 고정', '기본값', '메뉴 고유'];
export const VISUAL_MODES = ['artifact', 'file'];
/** A list-wide `확인:` source line: it confirms a `### 기본값` list in sections 2 and 3, nowhere else. */
const CONFIRM_LINE = /^(?:- )?확인:\s*(.*)$/;
const CONFIRM_PLACE = '«확인:» belongs under «### 기본값» in sections 2 and 3';
const SOURCE_KINDS = ['소유자', '제안', '계약'];

/** The trailing `(YYYY-MM-DD[, #issue])` group of an owner source; what it holds never counts as the quote or the record. */
const TRAILING_DATE = /\s*\(\d{4}-\d{2}-\d{2}\b[^)]*\)\s*$/;
/** Where an owner decision is recorded when its words were not kept: a link, an ADR or an issue, leading the value. */
const RECORD = /^(\[[^\]]+\]\(|ADR-\d{4}|#\d+)/;
// Discovery accepts a malformed value so the parser can report it.
const MENU_LINE = /^메뉴:\s*(.*)$/;
const SECTION_HEADING = /^## (.*)$/;
/** Why a source value is malformed, or null. */
function sourceError(kind, value) {
  if (!value.trim()) return `${kind}: is empty`;
  if (kind === '소유자') {
    const date = TRAILING_DATE.exec(value);
    const body = date ? value.slice(0, date.index).trim() : '';
    if (!date || !(/«[^»]+»/.test(body) || RECORD.test(body))) return '소유자: needs a «quote» (or, for an older decision, a leading link/ADR-NNNN/#issue that records it) before a trailing (YYYY-MM-DD) date';
  }
  if (kind === '계약' && !(/\]\(/.test(value) || /§\s*\d/.test(value))) return '계약: needs a link or a § reference to the contract';
  return null;
}

/** Read spec lines without raw HTML or code syntax, preserving source lines and inline values. */
function visibleLines(text) {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const events = postprocess(parse().document().write(preprocess()(source, undefined, true)));
  const parts = [];
  let offset = 0;
  for (const [event, token] of events) {
    if (event !== 'enter' || token.start.offset < offset) continue;
    const { type, start, end } = token;
    const inline = type === 'codeText';
    const html = type === 'htmlFlow' || type === 'htmlText';
    if (!inline && !html && type !== 'codeFenced' && type !== 'codeIndented') continue;

    const literal = source.slice(start.offset, end.offset);
    let visible;
    if (html) {
      visible = literal.replace(/[^\n]/g, '');
    } else if (inline) {
      // Opening backticks keep the span ordinary text and allow inline field values.
      visible = literal.replace(/\n([ \t]*)[^\n]*/g, '\n$1…');
    } else {
      // Code lines retain indentation and remain ordinary content for decision boundaries.
      visible = literal.replace(/[^ \t\n][^\n]*/g, '…');
    }
    parts.push(source.slice(offset, start.offset), visible);
    offset = end.offset;
  }
  parts.push(source.slice(offset));
  return parts.join('').split('\n');
}

/** The visible header ends at the first level-two heading, including an unrecognized one. */
function headerLines(lines) {
  const end = lines.findIndex((line) => SECTION_HEADING.test(line));
  return end === -1 ? lines : lines.slice(0, end);
}

/** Parse and check one spec. Returns { errors: [{ line, stage, message }], sections: Map<token, {filled}>, next, proposals }. */
export function checkSpec(text) {
  const lines = visibleLines(text);
  const header = headerLines(lines);
  const errors = [];
  const fail = (line, stage, message) => errors.push({ line, stage, message });
  const sections = new Map();
  const decisions = new Map(); // id -> decision
  const supersedes = [];
  let menu = null;
  let visual = null;
  let section = null;
  let lastToken = null; // token of the last recognised ## section: an unknown section's error belongs to it
  let layer = null; // current ### heading inside a section
  let layerSource = null; // `확인:` source of the current ### subsection
  let decision = null;
  let order = -1;
  let proposals = 0;
  const returnStages = [];

  const closeDecision = () => {
    if (!decision) return;
    const { id, line, sources, reason, stage } = decision;
    const own = sources.length ? sources : layerSource ? [layerSource] : [];
    if (own.length === 0) fail(line, stage, `${id}: needs one source line (소유자: / 제안: / 계약:)`);
    if (sources.length > 1) fail(line, stage, `${id}: has ${sources.length} source lines; keep one`);
    const kind = own[0]?.kind;
    if (kind === '제안') proposals += 1;
    if (!reason && kind !== '계약') fail(line, stage, `${id}: needs an 이유: line`);
    if (decision.layer === '계약 고정' && kind && kind !== '계약') fail(line, stage, `${id}: a 계약 고정 item quotes the contract (계약:), never ${kind}:`);
    decision = null;
  };

  lines.forEach((raw, index) => {
    const line = index + 1;
    const heading2 = SECTION_HEADING.exec(raw);
    if (heading2) {
      closeDecision();
      layer = null;
      layerSource = null;
      const token = /^(\S+?)\.\s/.exec(heading2[1])?.[1];
      const stageIndex = STAGES.findIndex((stage) => stage.token === token);
      const def = stageIndex >= 0 ? STAGES[stageIndex] : token === APPENDIX.token ? APPENDIX : null;
      if (!def) { fail(line, lastToken ?? '1', `unknown section «${heading2[1]}»: stage sections are ${STAGES.map((s) => `«## ${s.token}. …»`).join(' ')} and «## 부록. …»`); section = null; return; }
      if (sections.has(def.token)) { fail(line, def.token, `section ${def.token} appears twice`); section = null; return; }
      const rank = def === APPENDIX ? STAGES.length : stageIndex;
      if (rank < order) fail(line, def.token, `section ${def.token} is out of order (stages run ${STAGES.map((s) => s.token).join(' → ')})`);
      order = Math.max(order, rank);
      section = { def, line, filled: false, layers: new Map() };
      sections.set(def.token, section);
      lastToken = def.token;
      return;
    }
    if (index < header.length) {
      const menuLine = MENU_LINE.exec(raw);
      if (menuLine) menu = { line, value: menuLine[1].trim() };
      const visualLine = /^시각 출력:\s*(.*)$/.exec(raw);
      if (visualLine) visual = { line, value: visualLine[1].trim() };
      if (CONFIRM_LINE.test(raw)) fail(line, '1', CONFIRM_PLACE);
      return;
    }
    if (!section) return;
    const stage = section.def.token;
    if (stage === 'P' && /^- 열린 결정:\s*\S/.test(raw)) {
      closeDecision();
      section.hasOpenDecision = true;
      const back = /· 복귀 단계 (\S+)\s*$/.exec(raw);
      if (back) returnStages.push(back[1]);
      return;
    }
    const heading3 = /^### (.*)$/.exec(raw);
    if (heading3) {
      closeDecision();
      layer = heading3[1].trim();
      layerSource = null;
      if (section.def.layered) {
        if (!LAYERS.includes(layer)) fail(line, stage, `section ${stage} groups items by layer: «### ${LAYERS.join('», «### ')}», not «${layer}»`);
        else if (!section.layers.has(layer)) section.layers.set(layer, { filled: false });
      }
      return;
    }
    const none = /^(?:- )?해당 없음(?:\s*:\s*(.*))?$/.exec(raw.trim());
    if (none && !/^\s{2,}/.test(raw)) {
      closeDecision();
      if (!none[1]?.trim()) fail(line, stage, '«해당 없음» needs a reason: «해당 없음: <이유>»');
      else if (section.def.layered && !section.layers.has(layer)) fail(line, stage, `«해당 없음» in section ${stage} sits under one layer heading (### ${LAYERS.join(' / ')})`);
      else if (section.def.layered) section.layers.get(layer).filled = true;
      else section.filled = true;
      return;
    }
    const confirm = CONFIRM_LINE.exec(raw);
    if (confirm) {
      closeDecision();
      if (!section.def.layered || layer !== '기본값') { fail(line, stage, CONFIRM_PLACE); return; }
      const parsed = /^(소유자|제안):\s*(.*)$/.exec(confirm[1]);
      if (!parsed) { fail(line, stage, '«확인:» needs «소유자: «…» (YYYY-MM-DD)» or «제안: …»'); return; }
      const problem = sourceError(parsed[1], parsed[2]);
      if (problem) fail(line, stage, problem);
      layerSource = { kind: parsed[1], value: parsed[2] };
      return;
    }
    const result = /^- 결과:\s*(.*)$/.exec(raw);
    if (result) {
      closeDecision();
      if (!section.def.results) fail(line, stage, `«결과:» lines belong to the machine stages 5–7, not section ${stage}`);
      else if (!result[1].trim()) fail(line, stage, '«결과:» needs the code path or PR that shows the stage is done');
      else section.filled = true;
      return;
    }
    if (/^(?:[*+]\s+|\d+[.)]\s+)?\*\*[A-Z]\d+\*\*/.test(raw)) {
      closeDecision();
      fail(line, stage, 'a decision reads «- **<letter><number>** <decision>», with «- », not another list marker or none');
      return;
    }
    if (/^- \*\*/.test(raw)) {
      closeDecision();
      const match = /^- \*\*([A-Z])(\d+)\*\*\s+(\S.*)$/.exec(raw);
      if (!match) { fail(line, stage, 'a decision reads «- **<letter><number>** <decision>», e.g. «- **Q1** …»'); return; }
      const id = `${match[1]}${match[2]}`;
      if (!section.def.prefixes.includes(match[1])) fail(line, stage, `${id}: section ${stage} holds ${section.def.prefixes.join('/')} decisions`);
      if (decisions.has(id)) fail(line, stage, `${id}: duplicate ID (first on line ${decisions.get(id).line})`);
      if (section.def.layered && !LAYERS.includes(layer)) fail(line, stage, `${id}: sits under no layer heading (### ${LAYERS.join(' / ')})`);
      decision = { id, line, stage, layer, sources: [], reason: null };
      if (!decisions.has(id)) decisions.set(id, decision);
      if (!section.def.layered) section.filled = true;
      else if (section.layers.has(layer)) section.layers.get(layer).filled = true;
      return;
    }
    // Any other unindented line (a free bullet, a table, prose) ends the decision, so lines under it do not attach.
    if (/^\S/.test(raw)) { closeDecision(); return; }
    const sub = /^\s{2,}- (.*)$/.exec(raw);
    if (sub && decision) {
      const field = /^(이유|소유자|제안|계약):\s*(.*)$/.exec(sub[1]);
      if (field) {
        if (field[1] === '이유') {
          if (!field[2].trim()) fail(line, stage, `${decision.id}: 이유: is empty`);
          decision.reason = field[2] || 'empty';
        } else {
          const problem = sourceError(field[1], field[2]);
          if (problem) fail(line, stage, `${decision.id}: ${problem}`);
          decision.sources.push({ kind: field[1], value: field[2] });
        }
        return;
      }
      if (/^superseded\b/i.test(sub[1])) {
        const replaced = /^superseded by ([A-Z]\d+) — (\S.*)$/.exec(sub[1]);
        if (!replaced) fail(line, stage, `${decision.id}: write «superseded by <ID> — <이유>»`);
        else supersedes.push({ line, stage, id: decision.id, by: replaced[1] });
      }
    }
  });
  closeDecision();

  for (const { line, stage, id, by } of supersedes) {
    if (by === id) fail(line, stage, `${id}: cannot supersede itself`);
    else if (!decisions.has(by)) fail(line, stage, `${id}: superseded by ${by}, which no decision declares`);
  }
  if (!menu?.value) fail(menu?.line ?? 1, '1', 'header needs «메뉴: `<menu id>`»');
  else if (!/^`[a-z][a-z0-9-]*`$/.test(menu.value)) fail(menu.line, '1', `메뉴: is «\`<menu id>\`» (kebab-case in backticks), not «${menu.value}»`);
  if (!visual) fail(1, '1', `header needs «시각 출력: ${VISUAL_MODES.join(' | ')}» (asked once at the start of stage 1)`);
  else if (!VISUAL_MODES.includes(visual.value)) fail(visual.line, '1', `시각 출력: is ${VISUAL_MODES.join(' or ')}, not «${visual.value}»`);
  for (const stage of STAGES) if (!sections.has(stage.token)) fail(1, stage.token, `section «## ${stage.token}. ${stage.title}» is missing`);
  for (const current of sections.values()) {
    if (!current.def.layered) continue;
    for (const name of LAYERS) if (!current.layers.has(name)) fail(current.line, current.def.token, `section ${current.def.token} needs the layer heading «### ${name}»`);
    // An empty layer is a warning like an empty section: the section stays the next stage until every layer holds something.
    current.filled = LAYERS.every((name) => current.layers.get(name)?.filled);
  }

  const erred = new Set(errors.map((error) => error.stage).filter(Boolean));
  const empty = STAGES.filter((stage) => sections.has(stage.token) && !sections.get(stage.token).filled).map((stage) => stage.token);
  const next = STAGES.find((stage) => {
    const section = sections.get(stage.token);
    return !section?.filled || section.hasOpenDecision || erred.has(stage.token);
  }) ?? null;
  // The earliest stage any open shortage returns to: where the person continues while P waits for answers (menu-panel §0).
  const returnStage = STAGES.find((stage) => returnStages.includes(stage.token))?.token ?? null;
  return { errors, empty, malformed: [...STAGES, APPENDIX].map((s) => s.token).filter((token) => erred.has(token)), next, proposals, returnStage };
}

export function summaryLine(path, result) {
  const back = result.next?.token === 'P' && result.returnStage ? ` (복귀 단계 ${result.returnStage})` : '';
  const next = result.next ? `다음 단계 ${result.next.token} ${result.next.title}${back}` : '다음 단계 없음(모든 단계 채움)';
  const empty = result.empty.length ? `빈 절 ${result.empty.join(',')}` : '빈 절 없음';
  const malformed = result.errors.length ? `형식 오류 ${result.errors.length}(${result.malformed.join(',')})` : '형식 오류 0';
  return `${path}: ${next} · ${empty} · ${malformed} · 제안 ${result.proposals}`;
}

/** Absolute paths of every spec under `<root>/menus/<system>/<group>/docs/` with a visible `메뉴:` header, sorted. */
export function findSpecs(root) {
  const dirs = (path) => { try { return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { return []; } };
  const found = [];
  for (const system of dirs(join(root, 'menus'))) {
    for (const group of dirs(join(root, 'menus', system))) {
      const docs = join(root, 'menus', system, group, 'docs');
      let entries;
      try { entries = readdirSync(docs, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const path = join(docs, entry.name);
        if (entry.isFile() && entry.name.endsWith('.md') && headerLines(visibleLines(readFileSync(path, 'utf8'))).some((line) => MENU_LINE.test(line))) found.push(path);
      }
    }
  }
  return found.sort();
}

/** Check each path, print its summary and errors, and return the exit status. */
function run(paths) {
  let code = 0;
  for (const path of paths) {
    let text;
    try { text = readFileSync(path, 'utf8'); } catch (error) { console.error(`${path}: cannot read (${error.code ?? error.message})`); code = 2; continue; }
    const result = checkSpec(text);
    console.log(summaryLine(path, result));
    for (const error of result.errors) console.log(`  ${path}:${error.line}: ${error.message}`);
    if (result.errors.length && code === 0) code = 1;
  }
  return code;
}

function main(args) {
  if (args.length === 1 && args[0] === '--self-test') return selfTest();
  if (args.length === 1 && args[0] === '--all') {
    const specs = findSpecs(process.cwd());
    if (specs.length === 0) { console.error('--all: no spec (a menus/*/*/docs/*.md file with a «메뉴:» line) under the current directory'); return 2; }
    return run(specs.map((path) => relative(process.cwd(), path)));
  }
  if (args.length === 0 || args.some((arg) => arg.startsWith('-'))) {
    console.error('usage: node tooling/menu-spec/menu-spec-status.mjs <spec.md> [...] | --all | --self-test');
    return 2;
  }
  return run(args);
}

function selfTest() {
  const head = '# X 메뉴 명세\n\n메뉴: `x-menu`\n시각 출력: artifact\n';
  /** Stage 2/3 body: the three layer headings, each holding `over[name]` or «해당 없음». */
  const layers = (over = {}) => LAYERS.map((name) => `### ${name}\n${over[name] ?? '해당 없음: 없음'}`).join('\n');
  const emptyLayers = layers(Object.fromEntries(LAYERS.map((name) => [name, ''])));
  const filled = {
    1: '- **Q1** 질문\n  - 이유: r\n  - 소유자: «그렇게» (2026-12-08)',
    2: layers({ '계약 고정': '- **D1** 벽시계 시각\n  - 계약: [Kernel §6.3](x)', '메뉴 고유': '- **D2** 단위는 설비\n  - 이유: r\n  - 제안: 팀장' }),
    3: layers({ '메뉴 고유': '- **P1** 히트맵\n  - 이유: r\n  - 제안: 팀장' }),
    P: '해당 없음: SDK 부품으로 충분',
    4: '- **S1** 한 화면\n  - 이유: r\n  - 소유자: «한 화면» (2026-11-16, #2350)',
    5: '- 결과: `menus/x/src/index.ts`',
    6: '- 결과: PR #1',
    7: '해당 없음: 견본 메뉴',
  };
  const spec = (over = {}, extra = '') => head + STAGES.map((s) => `\n## ${s.token}. ${s.title}\n\n${over[s.token] ?? filled[s.token]}\n`).join('') + extra;
  const ordered = (tokens) => head + tokens.map((t) => `\n## ${t}. ${STAGES.find((s) => s.token === t).title}\n\n${filled[t]}\n`).join('');
  const owner = (value) => spec({ 1: `- **Q1** 질문\n  - 이유: r\n  - 소유자: ${value}` });
  const confirmation = '확인: 소유자: «기본값 그대로» (2026-12-08)';
  const cases = [
    // [name, text, expected errors (count or 'any'), expected next token or null]
    ['complete spec', spec(), 0, null],
    ['template with every section empty: warnings only, next is 1', spec(Object.fromEntries(STAGES.map((s) => [s.token, s.token === '2' || s.token === '3' ? emptyLayers : '<!-- 안내 -->']))), 0, '1'],
    ['empty stage 3 makes it next', spec({ 3: emptyLayers }), 0, '3'],
    ['no panel shortage advances to stage 4', spec({ P: '해당 없음: 기존 SDK 부품으로 구성', 4: '' }), 0, '4'],
    ['open panel shortage keeps stage P even with an approved workaround for another panel', spec({ P: `${filled.P}\n- 열린 결정: 새 옵션 범위를 누가 정할까? 소유자`, 4: '' }), 0, 'P'],
    ['unanswered visual output routes to stage 1', spec().replace('시각 출력: artifact', '시각 출력: <artifact | file>'), 1, '1'],
    ['missing section', spec().replace(/\n## 6\. 조립\n\n- 결과: PR #1\n/, ''), 1, '6'],
    ['section out of order', ordered(['1', '3', '2', 'P', '4', '5', '6', '7']), 1, '2'],
    ['each section behind the furthest one is out of order', ordered(['1', '4', '2', '3', 'P', '5', '6', '7']), 3, '2'],
    ['duplicate section', spec({}, `\n## 7. 모양 마무리\n\n${filled[7]}\n`), 1, '7'],
    ['unknown section belongs to the section before it', spec({}, '\n## 열린 질문\n\n- x\n'), 1, '7'],
    ['appendix with 해당 없음 passes', spec({}, '\n## 부록. 게시 후 URL 항목\n\n해당 없음: 게시 전\n'), 0, null],
    ['no 메뉴 line', spec().replace('메뉴: `x-menu`\n', ''), 1, '1'],
    ['메뉴 not a backticked id', spec().replace('`x-menu`', 'X Menu'), 1, '1'],
    ['no 시각 출력 line', spec().replace('시각 출력: artifact\n', ''), 1, '1'],
    ['bad 시각 출력 value', spec().replace('시각 출력: artifact', '시각 출력: a2ui'), 1, '1'],
    ['malformed decision ID', spec({ 4: '- **S-1** 한 화면\n  - 이유: r\n  - 제안: x' }), 1, '4'],
    ['decision under «* » is a format error', spec({ 4: `${filled[4]}\n* **S2** 다른 결정` }), 1, '4'],
    ['decision under «1. » is a format error', spec({ 4: `${filled[4]}\n1. **S2** 다른 결정` }), 1, '4'],
    ['ID prefix not allowed in the section', spec({ 4: '- **Q9** 한 화면\n  - 이유: r\n  - 제안: x' }), 1, '4'],
    ['duplicate ID', spec({ 4: `${filled[4]}\n- **Q1** 다시\n  - 이유: r\n  - 제안: x` }), 2, '4'],
    ['decision without a source', spec({ 1: '- **Q1** 질문\n  - 이유: r' }), 1, '1'],
    ['source under a free bullet does not attach to the decision above', spec({ 1: '- **Q1** 질문\n  - 이유: r\n- 메모\n  - 제안: x' }), 1, '1'],
    ['decision with two sources', spec({ 1: `${filled[1]}\n  - 제안: x` }), 1, '1'],
    ['owner quote without «»', owner('그렇게 (2026-12-08)'), 1, '1'],
    ['older owner decision cited by its link', owner('[ADR-0078](x) (2026-11-16)'), 0, null],
    ['older owner decision cited by its ADR', owner('ADR-0078 (2026-11-16)'), 0, null],
    ['older owner decision cited by its #issue', owner('#2350 캡처 검토 (2026-11-16)'), 0, null],
    ['#issue inside the date is no record', owner('내가 그냥 정함 (2026-12-08, #3768)'), 1, '1'],
    ['«quote» inside the date is no quote', owner('내가 그냥 정함 (2026-12-08, «그렇게»)'), 1, '1'],
    ['a record must lead the value', owner('내가 정함, ADR-0078 참고 (2026-12-08)'), 1, '1'],
    ['owner quote without a date', owner('«그렇게»'), 1, '1'],
    ['decision without a reason', spec({ 1: '- **Q1** 질문\n  - 소유자: «그렇게» (2026-12-08)' }), 1, '1'],
    ['empty reason', spec({ 1: '- **Q1** 질문\n  - 이유: \n  - 소유자: «그렇게» (2026-12-08)' }), 1, '1'],
    ['contract item needs no reason but needs a reference', spec({ 2: layers({ '계약 고정': '- **D1** 벽시계\n  - 계약: 그냥' }) }), 1, '2'],
    ['계약 고정 item with an owner source', spec({ 2: layers({ '계약 고정': '- **D1** 벽시계\n  - 이유: r\n  - 소유자: «x» (2026-12-08)' }) }), 1, '2'],
    ['layered section decision outside a layer', spec({ 2: `- **D1** 단위\n  - 이유: r\n  - 제안: x\n${layers()}` }), 1, '2'],
    ['layered section 해당 없음 outside a layer', spec({ 3: `해당 없음: 없음\n${layers()}` }), 1, '3'],
    ['unknown layer heading', spec({ 3: `${layers()}\n### 깊이 1\n- **P1** 히트맵\n  - 이유: r\n  - 제안: x` }), 2, '3'],
    ['missing layer headings are errors', spec({ 3: '### 메뉴 고유\n- **P1** 히트맵\n  - 이유: r\n  - 제안: x' }), 2, '3'],
    ['one empty layer keeps the section next, without an error', spec({ 2: filled[2].replace('### 기본값\n해당 없음: 없음', '### 기본값\n') }), 0, '2'],
    ['free ### headings outside layered sections', spec({ 4: `### 깊이 1\n${filled[4]}` }), 0, null],
    ['확인 line confirms a defaults list', spec({ 2: layers({ 기본값: '확인: 소유자: «기본값 그대로» (2026-12-08)\n- **D1** maxRows 120\n  - 이유: r' }) }), 0, null],
    ['확인 line supplies the source for multiple stage 3 defaults', spec({ 3: layers({ 기본값: `${confirmation}\n- **P1** 히트맵\n  - 이유: r\n- **P2** 표\n  - 이유: r` }) }), 0, null],
    ['확인 line under 메뉴 고유 is rejected and supplies no source', spec({ 2: layers({ '메뉴 고유': `${confirmation}\n- **D2** 단위\n  - 이유: r` }) }), 2, '2'],
    ['확인 line under a depth heading in stage 4 is rejected', spec({ 4: `### 깊이 1\n${confirmation}\n${filled[4]}` }), 1, '4'],
    ['확인 line under 기본값 in stage 5 is rejected', spec({ 5: `### 기본값\n${confirmation}\n${filled[5]}` }), 1, '5'],
    ['확인 line in the spec header is rejected', spec().replace('시각 출력: artifact\n', `시각 출력: artifact\n${confirmation}\n`), 1, '1'],
    ['확인 line outside a ### list', spec({ 1: `확인: 소유자: «x» (2026-12-08)\n${filled[1]}` }), 1, '1'],
    ['확인 line with a malformed owner quote', spec({ 2: layers({ 기본값: '확인: 소유자: 그대로\n- **D1** maxRows 120\n  - 이유: r' }) }), 1, '2'],
    ['superseded decision kept with its replacement', spec({ 4: `- **S1** 네 View\n  - 이유: r\n  - 소유자: «x» (2026-10-24)\n  - superseded by S2 — 한 화면\n- **S2** 한 화면\n  - 이유: r\n  - 소유자: «y» (2026-11-16)` }), 0, null],
    ['superseded by an unknown ID', spec({ 4: `${filled[4]}\n  - superseded by S9 — 이유` }), 1, '4'],
    ['superseded by itself', spec({ 4: `${filled[4]}\n  - superseded by S1 — 이유` }), 1, '4'],
    ['superseded without a reason', spec({ 4: `${filled[4]}\n  - superseded by S2\n- **S2** 새 결정\n  - 이유: r\n  - 제안: x` }), 1, '4'],
    ['해당 없음 without a reason', spec({ P: '해당 없음' }), 1, 'P'],
    ['indented 해당 없음 is a detail of the decision', spec({ 1: `${filled[1]}\n  - 해당 없음` }), 0, null],
    ['결과 line outside stages 5–7', spec({ 4: '- 결과: PR #1' }), 1, '4'],
    ['empty 결과 line', spec({ 6: '- 결과: ' }), 1, '6'],
    ['decision examples in a fence or comment are ignored', spec({ 1: `${filled[1]}\n\`\`\`\n- **Z1** 예시\n\`\`\`\n<!-- - **Z2** 예시 -->` }), 0, null],
    ['an indented code block does not add a decision field', spec({ 1: `${filled[1]}\n\n        - 이유:` }), 0, null],
    ['a multiline inline code span does not add a header field', spec().replace('시각 출력: artifact', '시각 출력: artifact\n\n설명: `예시\n시각 출력: invalid\n`'), 0, null],
    ['raw HTML block cannot supply a stage heading during direct validation', spec().replace('\n## 1.', '\n<div>\n<!--\n## 4. Fake stage\n-->\n</div>\n\n## 1.'), 0, null],
    ['inline raw HTML tags are discarded during direct validation', spec().replace('시각 출력: artifact', '시각 출력: <i>artifact</i>'), 0, null],
  ];
  const failures = [];
  for (const [name, text, wantErrors, wantNext] of cases) {
    const result = checkSpec(text);
    const count = result.errors.length;
    if (count !== wantErrors) failures.push(`${name}: expected ${wantErrors} error(s), got ${count}: ${result.errors.map((e) => `${e.line} ${e.message}`).join(' | ')}`);
    if ((result.next?.token ?? null) !== wantNext) failures.push(`${name}: expected next ${wantNext}, got ${result.next?.token ?? null}`);
  }
  const checks = [];
  const detachedFields = '  - 이유: `detached`\n  - 제안: detached';
  const boundaryCases = [
    ['inline-code-only paragraph closes the preceding decision and inline code remains a field value', '`메모`'],
    ['fenced code closes the preceding decision without supplying a field', '```\n- 이유: example\n```'],
  ];
  for (const [name, code] of boundaryCases) {
    const result = checkSpec(spec({ 1: `- **Q1** 질문\n\n${code}\n\n${detachedFields}\n- **Q2** 질문\n  - 이유: \`accepted\`\n  - 제안: x` }));
    const messages = result.errors.map((error) => error.message);
    checks.push([name, messages.join('\n') === 'Q1: needs one source line (소유자: / 제안: / 계약:)\nQ1: needs an 이유: line' && result.next?.token === '1',
      `got ${JSON.stringify(result.errors)}`]);
  }
  const literalCommentOpener = spec().replace('메뉴:', '설명: `<!--` 예시\n\n메뉴:');
  const direct = checkSpec(literalCommentOpener);
  checks.push(['inline code with a literal comment opener preserves direct validation',
    direct.errors.length === 0 && direct.next === null, `got ${JSON.stringify(direct.errors)}`]);
  const proposalCount = checkSpec(spec()).proposals;
  checks.push(['proposal count', proposalCount === 2, `expected 2, got ${proposalCount}`]);
  const line = summaryLine('x.md', checkSpec(spec({ 3: emptyLayers, 5: '' })));
  checks.push(['summary line', line === 'x.md: 다음 단계 3 패널 정의 · 빈 절 3,5 · 형식 오류 0 · 제안 1', `got «${line}»`]);
  // An open shortage names where P returns, so another session hands back to that stage instead of routing by the next empty section (#3771).
  const waiting = summaryLine('x.md', checkSpec(spec({ P: `${filled.P}\n- 열린 결정: 막대 끝 글 옵션 — 소유자 · 복귀 단계 6\n- 열린 결정: 표 열 고정 — 팀장 · 복귀 단계 4` })));
  // A resumed session uses this stage to find the first decision the completed panel work hands back to.
  checks.push(['summary line names the lowest return stage of open shortages', waiting.startsWith('x.md: 다음 단계 P 패널 만들기 (복귀 단계 4) · '), `got «${waiting}»`]);
  const earlier = summaryLine('x.md', checkSpec(spec({ 3: emptyLayers, P: `${filled.P}\n- 열린 결정: 막대 끝 글 옵션 — 소유자 · 복귀 단계 6` })));
  checks.push(['an earlier empty stage stays next and names no return stage', earlier.startsWith('x.md: 다음 단계 3 패널 정의 · '), `got «${earlier}»`]);
  const unnumbered = summaryLine('x.md', checkSpec(spec({ P: `${filled.P}\n- 열린 결정: 막대 끝 글 옵션 — 소유자` })));
  checks.push(['an open shortage without 복귀 단계 keeps P next and names no return stage', unnumbered.startsWith('x.md: 다음 단계 P 패널 만들기 · '), `got «${unnumbered}»`]);
  const appendixLine = summaryLine('x.md', checkSpec(spec({}, '\n## 부록. 게시 후 URL 항목\n\n해당 없음: 게시 전\n\n## 열린 질문\n')));
  checks.push(['unknown section after the appendix is labelled 부록', appendixLine.endsWith('형식 오류 1(부록) · 제안 2'), `got «${appendixLine}»`]);

  // CLI: exit statuses and `--all` discovery, on temporary files.
  const dir = mkdtempSync(join(tmpdir(), 'menu-spec-status-'));
  try {
    const self = fileURLToPath(import.meta.url);
    const cli = (args, cwd = dir) => spawnSync(process.execPath, [self, ...args], { cwd, encoding: 'utf8' }).status;
    const good = join(dir, 'good.md');
    const bad = join(dir, 'bad.md');
    writeFileSync(good, spec());
    writeFileSync(bad, spec({ 1: '- **Q1** 질문' }));
    for (const [args, want] of [[[good], 0], [[bad], 1], [[good, bad], 1], [[join(dir, 'missing.md')], 2], [[bad, join(dir, 'missing.md')], 2], [[], 2], [['--nope'], 2]]) {
      const got = cli(args);
      checks.push([`cli ${args.map((arg) => arg.replace(dir, '<tmp>')).join(' ') || '(no args)'}`, got === want, `expected exit ${want}, got ${got}`]);
    }
    const docs = join(dir, 'menus', 'sys', 'grp', 'docs');
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, 'notes.md'), '# 설계 메모\n\n메뉴 하나의 다른 설계 문서다.\n');
    checks.push(['cli --all with no spec', cli(['--all']) === 2, 'expected exit 2']);
    writeFileSync(join(docs, 'x-menu.md'), spec());
    const specs = findSpecs(dir).map((path) => relative(dir, path));
    checks.push(['--all finds specs by their 메뉴 line only', specs.join() === join('menus', 'sys', 'grp', 'docs', 'x-menu.md'), `got ${specs.join()}`]);
    checks.push(['cli --all with a good spec', cli(['--all']) === 0, 'expected exit 0']);
    writeFileSync(join(docs, 'examples.md'), '# 메모\n\n<!--\n메뉴: malformed comment\n-->\n\n```md\n메뉴: malformed fence\n```\n\n## 예시\n\n메뉴: outside header\n');
    const withExamples = findSpecs(dir);
    checks.push(['--all ignores examples outside the visible header', withExamples.length === 1 && cli(['--all']) === 0, `found ${withExamples.map((path) => relative(dir, path)).join(', ')}`]);
    writeFileSync(join(docs, 'y-menu.md'), spec({ 1: '- **Q1** 질문' }));
    checks.push(['cli --all with a bad spec', cli(['--all']) === 1, 'expected exit 1']);
    // A spec whose 메뉴 line lost its backticks must still be found and fail, not drop out of CI.
    writeFileSync(join(docs, 'y-menu.md'), spec().replace(/^메뉴: `x-menu`$/m, '메뉴: y-menu'));
    checks.push(['cli --all with a broken 메뉴 line', cli(['--all']) === 1, 'expected exit 1']);
    writeFileSync(join(docs, 'y-menu.md'), spec().replace(/^메뉴: `x-menu`$/m, '메뉴: y-menu').replace(/\n/g, '\r\n'));
    const crlf = spawnSync(process.execPath, [self, '--all'], { cwd: dir, encoding: 'utf8' });
    const badSpec = join('menus', 'sys', 'grp', 'docs', 'y-menu.md');
    const headerError = checkSpec(spec().replace(/^메뉴: `x-menu`$/m, '메뉴: y-menu')).errors[0];
    checks.push(['cli --all reports a broken CRLF header alongside a valid LF spec',
      crlf.status === 1 && crlf.stdout.includes(`${badSpec}:${headerError.line}: ${headerError.message}`), `exit ${crlf.status}\n${crlf.stdout}`]);

    writeFileSync(join(docs, 'y-menu.md'), spec());
    writeFileSync(join(docs, 'mixed-fences.md'), [
      '# 메모', '', '~~~~markdown', '```', '메뉴: backtick example', '```', '~~~', '메뉴: short close', '~~~~',
      '', '````markdown', '~~~', '메뉴: tilde example', '~~~', '```` trailing text', '메뉴: text after fence',
      '```` <!-- literal comment -->', '메뉴: comment after fence', '`````', '',
    ].join('\n'));
    const mixedFences = findSpecs(dir);
    checks.push(['cli --all ignores malformed examples inside mixed fences',
      mixedFences.length === 2 && cli(['--all']) === 0, `found ${mixedFences.map((path) => relative(dir, path)).join(', ')}`]);
    const firstSpec = join('menus', 'sys', 'grp', 'docs', 'x-menu.md');
    writeFileSync(join(dir, firstSpec), literalCommentOpener);
    const inlineCode = spawnSync(process.execPath, [self, '--all'], { cwd: dir, encoding: 'utf8' });
    checks.push(['cli --all checks both valid specs when inline code contains a literal comment opener',
      inlineCode.status === 0 && inlineCode.stdout.includes(`${firstSpec}: `) && inlineCode.stdout.includes(`${badSpec}: `),
      `exit ${inlineCode.status}\n${inlineCode.stdout}`]);

    writeFileSync(join(docs, 'raw-html.md'), '# 메모\n\n<div>\n<!--\n메뉴: fake\n-->\n</div>\n');
    const rawHtml = spawnSync(process.execPath, [self, '--all'], { cwd: dir, encoding: 'utf8' });
    checks.push(['cli --all skips raw HTML notes alongside two valid specs',
      rawHtml.status === 0 && rawHtml.stdout.includes(`${firstSpec}: `) && rawHtml.stdout.includes(`${badSpec}: `) && !rawHtml.stdout.includes('raw-html.md'),
      `exit ${rawHtml.status}\n${rawHtml.stdout}`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const [name, ok, detail] of checks) if (!ok) failures.push(`${name}: ${detail}`);
  if (failures.length > 0) { console.error(failures.join('\n')); return 1; }
  console.log(`menu-spec-status self-test: ${cases.length + checks.length} cases ok`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)));
