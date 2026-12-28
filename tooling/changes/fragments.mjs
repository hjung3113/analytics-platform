// Per-PR change fragments (`changes/<issue>.md` or `changes/<issue>-<name>.md`), shared by the SDK (tooling/sdk/sdk-changelog.mjs) and
// menus (./menus.mjs). A second PR of the same issue adds `<issue>-<name>.md`, because two PRs that edit one file conflict.
// This module owns the file rules: a positive-integer leading issue number (with an optional lowercase ASCII/digit/single-hyphen suffix),
// a non-empty body, stable order (issue number, then filename), deletion after the release fold. Each caller owns its row format and CHANGELOG.
// Node built-ins only, so CI runs it before install.
import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const ISSUE_FILE = /^([1-9]\d*)(?:-[a-z0-9]+)*\.md$/;

export function fragmentFiles(directory, { label = (file) => file, readme = false } = {}) {
  if (!existsSync(directory)) return [];
  const found = [];
  for (const file of readdirSync(directory).sort()) {
    if (readme && file === 'README.md') continue;
    const match = ISSUE_FILE.exec(file);
    if (!match) throw new Error(`${label(file)}: expected <issue>.md or <issue>-<name>.md`);
    const content = readFileSync(join(directory, file), 'utf8').trim();
    if (!content) throw new Error(`${label(file)}: fragment is empty`);
    found.push({ file, issue: Number(match[1]), content });
  }
  return found.sort((a, b) => a.issue - b.issue || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function deleteFragmentFiles(directory, files) {
  for (const file of new Set(files)) unlinkSync(join(directory, file));
}
