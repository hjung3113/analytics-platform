// Detached stand-in child process representing Chromium's own process group in perf tests (#4443).
import { writeFileSync } from 'node:fs';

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
