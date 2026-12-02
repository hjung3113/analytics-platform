"""Build map.tsv (old<TAB>new<TAB>class<TAB>files) for #3448 from the tracked files of a checkout.

Usage: python3 -I build-map.py <checkout> > map.tsv
Classes: mem (MEM-<proc>-<n> -> <proc><n>), eqv (lower-case eq-synth-<n>/eq-new-<n>/eq-demo-<n>/eq-unknown -> hyphens removed), site (FDRY/XIA-<proc>-<n>, rule pending), eq (EQ-... -> hyphens removed),
bare (<proc>-<n> used as an equipment id -> hyphens removed), skip (not an equipment id; kept as is).
"""
import collections, re, subprocess, sys

ROOT = sys.argv[1]
EXCLUDE = re.compile(r'(^|/)CHANGELOG\.md$|^\.planning/releases/|^docs/design/history/|^docs/reviews/|(^|/)changes/[^/]+\.md$|pnpm-lock\.yaml$|\.(png|jpe?g|webp|ico|woff2?|gz)$')
TOKEN = re.compile(r'(?<![A-Za-z0-9-])((?:MEM|FDRY|XIA)-[A-Z][A-Z0-9]*-[0-9]+|EQ-[A-Z0-9]+(?:-[A-Z0-9]+)*|eq-(?:synth|new|demo)-[0-9]+|eq-unknown|(?:PHOTO|ETCH|CVD|DIFF|CMP|IMP)-[0-9]{2,})(?![A-Za-z0-9])')
# Not equipment ids: log-dev model codes and an issue-local finding id.
SKIP = {'ETCH-300', 'CMP-120', 'IMP-02'}

files = subprocess.run(['git', '-C', ROOT, 'ls-files', '-z'], capture_output=True, text=True, check=True).stdout.split('\0')
where = collections.defaultdict(set)
for f in files:
    if not f or EXCLUDE.search(f):
        continue
    try:
        text = open(f'{ROOT}/{f}', encoding='utf-8').read()
    except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
        continue
    for tok in TOKEN.findall(text):
        where[tok].add(f)

def classify(tok):
    if tok in SKIP:
        return tok, 'skip'
    m = re.fullmatch(r'(MEM|FDRY|XIA)-([A-Z][A-Z0-9]*)-([0-9]+)', tok)
    if m:
        new = m.group(2) + m.group(3)
        return new, 'mem' if m.group(1) == 'MEM' else 'site'
    if re.fullmatch(r'eq-(?:synth|new|demo)-[0-9]+|eq-unknown', tok):
        return tok.replace('-', ''), 'eqv'  # lower-case eqv seed ids (eq-synth-01 -> eqsynth01); case twin of `eq` rows
    if tok.startswith('EQ-'):
        # EQ-0207-0 is a lane id built from EQ-0207 plus a lane index: only the equipment part changes.
        lane = re.fullmatch(r'(EQ-[0-9]{4})-([0-9]+)', tok)
        if lane:
            return lane.group(1).replace('-', '') + '-' + lane.group(2), 'eq-lane'
        return tok.replace('-', ''), 'eq'
    return tok.replace('-', ''), 'bare'

rows, news = [], collections.defaultdict(list)
for tok in sorted(where):
    new, cls = classify(tok)
    rows.append((tok, new, cls, len(where[tok])))
    if cls != 'skip':
        news[new].append(tok)
print('old\tnew\tclass\tfiles')
for tok, new, cls, n in rows:
    flag = ''
    core = new.split('-')[0]
    if cls != 'skip' and len(core) > 10:
        flag = '\tTOO_LONG'
    if cls != 'skip' and len(news[new]) > 1:
        flag += '\tCOLLIDES:' + ','.join(news[new])
    print(f'{tok}\t{new}\t{cls}\t{n}{flag}')
