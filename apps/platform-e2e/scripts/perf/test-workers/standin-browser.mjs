// Detached stand-in child process representing Chromium's own process group in perf tests (#4443).
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Same stop-flag + pgidDir handshake as launch-browser.sh (design §7, C2).
const pgidDir = process.env.AP_BENCH_PGID_DIR;
const stopFlag = process.env.AP_BENCH_STOP_FLAG;
if (stopFlag && existsSync(stopFlag)) process.exit(1);
let pgidFile = null;
if (pgidDir) {
  mkdirSync(pgidDir, { recursive: true });
  pgidFile = join(pgidDir, String(process.pid));
  writeFileSync(pgidFile, '');
}
if (stopFlag && existsSync(stopFlag)) {
  if (pgidFile) {
    try { unlinkSync(pgidFile); } catch { /* ignore */ }
  }
  process.exit(1);
}

const pidFile = process.env.STANDIN_PID_FILE;
if (pidFile) {
  writeFileSync(pidFile, `${process.pid}\n`, { flag: 'a' });
}

// Stay alive until SIGKILL arrives from kill procedure K.
const timer = setInterval(() => {}, 60_000);
process.on('SIGTERM', () => {
  clearInterval(timer);
  process.exit(0);
});
