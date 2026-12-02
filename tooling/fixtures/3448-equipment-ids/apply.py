"""Apply map.tsv to a checkout: whole-token replace of every row whose class is not `skip` and has no TOO_LONG flag.

Usage: python3 -I apply.py <checkout> map.tsv [--dry-run] [--keep FILE ...]
--keep lists files left untouched (tests that use a deliberately invalid id on purpose).
Uses the same excluded paths and token boundaries as build-map.py; prints per-file counts.
"""
import re, subprocess, sys

root, table = sys.argv[1], sys.argv[2]
dry = '--dry-run' in sys.argv
keep = set(sys.argv[sys.argv.index('--keep') + 1:]) if '--keep' in sys.argv else set()
EXCLUDE = re.compile(r'(^|/)CHANGELOG\.md$|^\.planning/releases/|^docs/design/history/|^docs/reviews/|(^|/)changes/[^/]+\.md$|pnpm-lock\.yaml$|\.(png|jpe?g|webp|ico|woff2?|gz)$')
mapping = {}
for line in open(table, encoding='utf-8').read().splitlines()[1:]:
    cols = line.split('\t')
    if cols[2] != 'skip' and not any(c == 'TOO_LONG' for c in cols[4:]):
        mapping[cols[0]] = cols[1]
pattern = re.compile(r'(?<![A-Za-z0-9-])(' + '|'.join(sorted(map(re.escape, mapping), key=len, reverse=True)) + r')(?![A-Za-z0-9])')
files = subprocess.run(['git', '-C', root, 'ls-files', '-z'], capture_output=True, text=True, check=True).stdout.split('\0')
total = 0
for f in files:
    if not f or f in keep or EXCLUDE.search(f):
        continue
    path = f'{root}/{f}'
    try:
        text = open(path, encoding='utf-8').read()
    except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
        continue
    new, n = pattern.subn(lambda m: mapping[m.group(1)], text)
    if n:
        total += n
        print(f'{n}\t{f}')
        if not dry:
            open(path, 'w', encoding='utf-8').write(new)
print(f'{total} replacements', file=sys.stderr)
