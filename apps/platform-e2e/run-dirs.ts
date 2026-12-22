import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Names this run's folders: the ID of its main process. Workers load the config again and inherit it. */
const run = process.env.AP_E2E_RUN ??= String(process.pid);

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * This run's own folder under `root`, so two runs never write, serve or clear each other's files. `remove` drops it when the run exits.
 * A kept folder stays until `clearEndedRuns`: a start that yields no results must not take the earlier report away.
 */
export function runDir(root: string, afterRun: 'keep' | 'remove'): string {
  const dir = join(root, run);
  if (run !== String(process.pid)) return dir;
  if (afterRun === 'remove') {
    clearEndedRuns(root); // what a killed run could not remove
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  return dir;
}

/** Removes the folders under `root` whose run is gone. */
export function clearEndedRuns(root: string): void {
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    if (/^\d+$/.test(name) && !isRunning(Number(name))) rmSync(join(root, name), { recursive: true, force: true });
  }
}
