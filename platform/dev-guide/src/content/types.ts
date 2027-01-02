/**
 * Data shapes of the developer education menu (ROO-146). Content is static TypeScript data in this package:
 * the runtime has no markdown renderer, and the lessons follow the repository, not a server.
 * Every screen (ROO-147–152) reads these types; the content itself is filled screen by screen.
 */
import type { Text } from '@ap/contracts';

/** Repository-relative path of a file or folder, e.g. `docs/INDEX.md` or `menus/mars/wafer-runs/`. */
export type RepoPath = string;

/** A document or file a learner opens in the repository. */
export type DocRef = { path: RepoPath; note?: Text };

/** The four parts of the curriculum, in reading order. */
export type PartId = 'basics' | 'reading' | 'debugging' | 'maintenance';

export type Part = { id: PartId; title: Text; summary: Text };

/** Stable lesson id, `l01`…`l16`. Progress is stored by this id, so never reuse or renumber one. */
export type LessonId = `l${number}`;

/** One block of a lesson body, drawn in order. `command` is shown as copyable code, never run. */
export type LessonBlock =
  | { kind: 'text'; body: Text }
  | { kind: 'command'; command: string; note?: Text }
  | { kind: 'doc'; ref: DocRef }
  | { kind: 'code'; path: RepoPath; excerpt: string; note?: Text };

/** `outline`: only the title exists yet; `ready`: goals, reading list and body are written. */
export type LessonStatus = 'outline' | 'ready';

/** One lesson: goals → what to read → key ideas → exercises → check questions (the curriculum Doc's order). */
export type Lesson = {
  id: LessonId;
  /** 1-based number shown to the learner; unique and contiguous across parts. */
  number: number;
  part: PartId;
  title: Text;
  /** One line under the title in the lesson list; written when the lesson is. */
  summary?: Text;
  status: LessonStatus;
  goals: readonly Text[];
  read: readonly DocRef[];
  body: readonly LessonBlock[];
  exercises: readonly Text[];
  questions: readonly Text[];
};

/** Where a learner keeps their progress: in the browser only, per lesson id (ROO-147). */
export type LessonProgress = Readonly<Partial<Record<LessonId, 'started' | 'done'>>>;

/** Setup checklist (ROO-148): one step of either setup path, with the commands to run and what to expect. */
export type SetupPath = 'in-repo' | 'start-kit';
export type SetupStep = {
  id: string;
  path: SetupPath;
  title: Text;
  commands: readonly string[];
  expect: Text;
  /** Known blockers met when the step was actually run (Node 26 without corepack, root user, long tests). */
  pitfalls: readonly Text[];
  lesson?: LessonId;
};

/** Repository map (ROO-149): one top-level area and what lives there. */
export type RepoArea = {
  id: string;
  path: RepoPath;
  title: Text;
  holds: Text;
  examples: readonly RepoPath[];
  guide?: RepoPath;
};

/** Pattern card (ROO-150, lesson 8): a recurring code shape with one real example. */
export type PatternCard = {
  id: string;
  title: Text;
  when: Text;
  example: { path: RepoPath; excerpt: string };
  rules: readonly Text[];
  lesson?: LessonId;
};

/** Layers a symptom can point to (ROO-151, lesson 11). */
export type Layer = 'screen' | 'kernel' | 'adapter' | 'server' | 'data' | 'build';

/** Symptom → files (ROO-151): from what the learner sees to where to look and what to run. */
export type Symptom = {
  id: string;
  title: Text;
  layers: readonly Layer[];
  lookAt: readonly DocRef[];
  check: readonly string[];
  /** Repository invariant ids that guard this area, e.g. `CPMENU-20`. */
  invariants: readonly string[];
  lesson?: LessonId;
};

/** Glossary entry (ROO-152). `GLOSSARY.md` stays the source; this is a learner's shortcut into it. */
export type Term = {
  id: string;
  term: string;
  meaning: Text;
  avoid: readonly string[];
  source: RepoPath;
};
