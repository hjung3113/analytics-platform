#!/usr/bin/env node
// #3769: turns one decision JSON into one self-contained HTML page the person opens, picks in, and copies back.
// Node builtins only, no network: CSS and JS inline, system fonts, images read from disk into data URIs, sketches as
// inline SVG. The same file serves local mode (opened in a browser) and Artifact mode (published as is).
// Pattern after Anthropic's playground plugin (Apache-2.0, single-file HTML + copy-back); no code copied.
// Usage: node tooling/scripts/show-and-pick.mjs <decision.json> [--out <file.html>] [--text]
// Input shape and the four templates: .agents/skills/menu-show-and-pick/SKILL.md.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATES = ['options', 'panels', 'layout', 'captures'];
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const GRID_COLS = 12;

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** `NN-<step>.choice.json`, the name «JSON 저장» downloads as. */
export function choiceFileName({ stage, step }) {
  return `${String(stage).padStart(2, '0')}-${step}.choice.json`;
}

/**
 * The text «결과 복사» puts on the clipboard: one Korean line for the person, then a fenced JSON block for the agent.
 * Serialized into the page with toString(), so it uses nothing outside its arguments.
 */
export function resultText(meta, picked, notes) {
  const ids = Array.isArray(picked) ? picked : [picked];
  const names = ids.map((id) => `«${meta.labels[id] ?? id}»`).join(', ');
  const note = notes.trim();
  const json = JSON.stringify({ decision: meta.decision, picked, notes: note });
  return `${meta.decision} ${meta.title}: ${names} 선택.\n메모: ${note || '없음'}\n\n\`\`\`json\n${json}\n\`\`\``;
}

function validate(d) {
  if (!TEMPLATES.includes(d.template)) throw new Error(`template must be one of ${TEMPLATES.join(', ')}; got ${d.template}`);
  if (!/^[a-z0-9-]+$/.test(String(d.step ?? ''))) throw new Error(`step must match [a-z0-9-]+; got ${d.step}`);
  if (!Number.isInteger(d.stage) || d.stage < 0) throw new Error(`stage must be a non-negative integer; got ${d.stage}`);
  for (const key of ['decision', 'title', 'question']) if (!d[key]) throw new Error(`${key} is required`);
  if (!Array.isArray(d.options) || d.options.length === 0) throw new Error('options must be a non-empty array');
  const ids = d.options.map((o) => o?.id);
  const bad = ids.findIndex((id) => typeof id !== 'string' || id === '');
  if (bad >= 0) throw new Error(`every option id must be a non-empty string; option ${bad} has ${JSON.stringify(ids[bad])}`);
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate !== undefined) throw new Error(`option ids must be unique; duplicate id ${duplicate}`);
  if (d.recommended && !ids.includes(d.recommended)) throw new Error(`recommended ${d.recommended} is not an option id`);
  if (d.template === 'layout') for (const o of d.options) validateDepths(o);
}

function validateDepths(o) {
  if (!Array.isArray(o.depths)) throw new Error(`option ${o.id}: depths must be an array`);
  for (const depth of o.depths) {
    if (!Array.isArray(depth?.boxes)) throw new Error(`option ${o.id} depth ${depth?.name}: boxes must be an array`);
    for (const box of depth.boxes) {
      const { x, y, w, h } = box ?? {};
      const onGrid = [x, y, w, h].every(Number.isInteger) && x >= 0 && w >= 1 && x + w <= GRID_COLS && y >= 0 && h >= 1;
      if (!onGrid) {
        throw new Error(`option ${o.id} depth ${depth.name} box ${box?.label}: x, y, w, h must be integers with 0 ≤ x, 1 ≤ w, x + w ≤ ${GRID_COLS}, y ≥ 0, h ≥ 1; got ${JSON.stringify({ x, y, w, h })}`);
      }
    }
  }
}

function inlineImage(path, baseDir) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) throw new Error(`image must be a local file path, not a URL: ${path}`);
  const file = resolve(baseDir, path);
  const mime = MIME[extname(file).toLowerCase()];
  if (!mime) throw new Error(`image type not supported (${Object.keys(MIME).join(' ')}): ${path}`);
  if (!existsSync(file)) throw new Error(`image not found: ${path} (resolved ${file})`);
  return `data:${mime};base64,${readFileSync(file).toString('base64')}`;
}

function sketch(depth) {
  const rows = Math.max(1, ...depth.boxes.map((b) => b.y + b.h));
  const cell = 24;
  const rects = depth.boxes.map((b) => {
    const [x, y, w, h] = [b.x * cell, b.y * cell, b.w * cell, b.h * cell];
    return `<rect x="${x + 2}" y="${y + 2}" width="${w - 4}" height="${h - 4}" rx="3"/><text x="${x + w / 2}" y="${y + h / 2}">${esc(b.label)}</text>`;
  });
  return `<figure class="depth"><figcaption>${esc(depth.name)}</figcaption><svg viewBox="0 0 ${GRID_COLS * cell} ${rows * cell}" role="img" aria-label="${esc(depth.name)}">${rects.join('')}</svg></figure>`;
}

const list = (title, items) => (items?.length ? `<div class="list"><b>${title}</b><ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>` : '');

function body(d, baseDir) {
  const input = (o) => `<input type="${d.multi ? 'checkbox' : 'radio'}" name="pick" value="${esc(o.id)}">`;
  const badge = (o) => (o.id === d.recommended ? ' <span class="rec">추천</span>' : '');
  const head = (o) => `<label class="head">${input(o)} <span class="id">${esc(o.id)}</span> <strong>${esc(o.label)}</strong>${badge(o)}</label>`;
  const summary = (o) => (o.summary ? `<p>${esc(o.summary)}</p>` : '');
  const img = (o) => (o.image ? `<img src="${inlineImage(o.image, baseDir)}" alt="${esc(o.label)}">` : '');
  switch (d.template) {
    case 'options':
      return `<div class="scroll"><table><thead><tr><th>안</th><th>설명</th><th>장점</th><th>단점</th><th>다음 단계 영향</th></tr></thead><tbody>${d.options
        .map((o) => `<tr><td>${head(o)}</td><td>${esc(o.summary)}</td><td>${list('', o.pros)}</td><td>${list('', o.cons)}</td><td>${esc(o.effect)}</td></tr>`)
        .join('')}</tbody></table></div>`;
    case 'panels':
      return `<div class="cards">${d.options
        .map((o) => `<section class="card">${head(o)}${o.piece ? `<p class="piece">${esc(o.piece)}</p>` : ''}${summary(o)}${img(o)}</section>`)
        .join('')}</div>`;
    case 'layout':
      return d.options.map((o) => `<section class="card wide">${head(o)}${summary(o)}<div class="depths">${o.depths.map(sketch).join('')}</div></section>`).join('');
    case 'captures':
      return `<div class="cards">${d.options.map((o) => `<section class="card">${head(o)}${img(o)}${o.caption ? `<p>${esc(o.caption)}</p>` : ''}</section>`).join('')}</div>`;
  }
}

// Dark tokens follow the OS setting unless the host pins a theme with data-theme (as the Artifact viewer does).
const DARK = '--fg:#e6edf3;--muted:#9198a1;--line:#3d444d;--bg:#0d1117;--soft:#151b23;--accent:#4493f8;--on-accent:#0d1117;--box:#0d1117;--box-line:#656c76';
const CSS = `
:root{color-scheme:light dark;--fg:#1f2328;--muted:#59636e;--line:#d1d9e0;--bg:#fff;--soft:#f6f8fa;--accent:#0969da;--on-accent:#fff;--box:#fff;--box-line:#8c959f}
@media (prefers-color-scheme: dark){:root:not([data-theme=light]){${DARK}}}
:root[data-theme=dark]{${DARK}}
*{box-sizing:border-box}body{margin:0;padding:24px 32px;font:14px/1.5 system-ui,-apple-system,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:var(--fg);background:var(--bg)}
@media (max-width:600px){body{padding:16px}}
header{margin-bottom:16px}h1{font-size:20px;margin:0 0 4px}.meta{color:var(--muted);font-size:12px}
fieldset{border:0;margin:0;padding:0;min-width:0}legend.q{font-size:15px;padding:0;margin:0 0 12px}
.scroll{overflow-x:auto}.scroll table{min-width:720px}table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--line);padding:8px;vertical-align:top;text-align:left}th{background:var(--soft);font-weight:600}
ul{margin:0;padding-left:18px}.list b:empty{display:none}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:12px}.card{border:1px solid var(--line);border-radius:6px;padding:12px}.card.wide{margin-bottom:12px}
.card img{max-width:100%;border:1px solid var(--line);margin-top:8px}.piece{font-family:ui-monospace,Menlo,Consolas,monospace;color:var(--muted);margin:4px 0}
.head{display:flex;gap:6px;align-items:center;cursor:pointer}.id{font-family:ui-monospace,Menlo,Consolas,monospace;color:var(--muted)}
.rec{font-size:11px;color:var(--accent);border:1px solid var(--accent);border-radius:10px;padding:0 6px}
.depths{display:flex;gap:16px;flex-wrap:wrap;margin-top:8px}.depth{margin:0;width:100%;max-width:300px}.depth figcaption{font-weight:600;margin-bottom:4px}
.depth svg{width:100%;background:var(--soft);border:1px solid var(--line)}.depth rect{fill:var(--box);stroke:var(--box-line)}.depth text{font-size:11px;text-anchor:middle;dominant-baseline:middle;fill:var(--fg)}
footer{margin-top:20px;border-top:1px solid var(--line);padding-top:12px}footer textarea{width:100%;font:inherit}
.actions{display:flex;gap:8px;align-items:center;margin-top:8px}button{font:inherit;padding:6px 14px;border:1px solid var(--line);border-radius:6px;background:var(--soft);cursor:pointer}
button.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}#status{color:var(--muted)}#fallback{display:none;margin-top:8px;font-family:ui-monospace,Menlo,Consolas,monospace}
`;

const SCRIPT = `
function picked(){const v=[...document.querySelectorAll('input[name=pick]:checked')].map((i)=>i.value);return META.multi?v:v[0];}
function ready(){const p=picked();if(p===undefined||(Array.isArray(p)&&p.length===0)){status('먼저 고르세요.');return null;}return p;}
function status(t){document.getElementById('status').textContent=t;}
function notes(){return document.getElementById('notes').value;}
document.getElementById('copy').addEventListener('click',async()=>{
  const p=ready();if(p===null)return;const text=resultText(META,p,notes());
  try{await navigator.clipboard.writeText(text);status('복사했습니다. 에이전트 대화창에 붙여 넣으세요.');}
  catch{const box=document.getElementById('fallback');box.value=text;box.style.display='block';box.focus();box.select();status('자동 복사가 막혔습니다. 아래 글을 직접 복사하세요(⌘C 또는 Ctrl+C).');}
});
document.getElementById('save').addEventListener('click',()=>{
  const p=ready();if(p===null)return;
  const blob=new Blob([JSON.stringify({decision:META.decision,picked:p,notes:notes().trim()},null,2)+'\\n'],{type:'application/json'});
  const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=META.file;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  status('저장을 요청했습니다. 받아지지 않았으면 «결과 복사»를 쓰세요.');
});
`;

/** One decision → one self-contained HTML string. `baseDir` resolves relative image paths. */
export function render(decision, { baseDir = process.cwd() } = {}) {
  validate(decision);
  const meta = {
    decision: decision.decision,
    title: decision.title,
    multi: Boolean(decision.multi),
    file: choiceFileName(decision),
    labels: Object.fromEntries(decision.options.map((o) => [o.id, o.label])),
  };
  const data = JSON.stringify(meta).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(decision.decision)} ${esc(decision.title)}</title><style>${CSS}</style></head>
<body><header><h1>${esc(decision.title)}</h1><div class="meta">${esc(decision.decision)} · ${String(decision.stage).padStart(2, '0')}-${esc(decision.step)}${decision.multi ? ' · 여러 개 고를 수 있음' : ''}</div></header>
<main><fieldset><legend class="q">${esc(decision.question)}</legend>${body(decision, baseDir)}</fieldset></main>
<footer><label for="notes">메모 (선택)</label><textarea id="notes" rows="2"></textarea>
<div class="actions"><button id="copy" class="primary" type="button">결과 복사</button><button id="save" type="button">JSON 저장</button><span id="status" role="status"></span></div>
<textarea id="fallback" rows="7" readonly aria-label="복사할 결과"></textarea></footer>
<script>const META=${data};
${resultText.toString()}
${SCRIPT}</script></body></html>
`;
}

/** Plain table for the chat when no browser opens. */
export function textTable(decision) {
  validate(decision);
  const rows = decision.options.map((o) => `| ${o.id} | ${o.label}${o.id === decision.recommended ? ' (추천)' : ''} | ${o.summary ?? o.caption ?? ''} |`);
  return [`${decision.decision} ${decision.title}: ${decision.question}`, '', '| id | 안 | 설명 |', '| --- | --- | --- |', ...rows].join('\n');
}

function main(argv) {
  const [file, ...rest] = argv;
  if (!file) throw new Error('usage: show-and-pick.mjs <decision.json> [--out <file.html>] [--text]');
  const outIndex = rest.indexOf('--out');
  const outArg = outIndex >= 0 ? rest[outIndex + 1] : undefined;
  if (outIndex >= 0 && (!outArg || outArg.startsWith('--'))) throw new Error('--out needs a file path: --out <file.html>');
  const decision = JSON.parse(readFileSync(file, 'utf8'));
  if (rest.includes('--text')) return console.log(textTable(decision));
  const out = resolve(outArg ?? join(tmpdir(), 'show-and-pick', choiceFileName(decision).replace('.choice.json', '.html')));
  const html = render(decision, { baseDir: dirname(resolve(file)) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  console.log(out);
}

// A non-file entry (stdin, `-e`) has no script path: it only imports, never runs the CLI.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`show-and-pick: ${error.message}`);
    process.exit(1);
  }
}
