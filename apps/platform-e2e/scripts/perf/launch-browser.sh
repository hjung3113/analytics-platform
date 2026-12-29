#!/bin/sh
# Records the detached browser process group BEFORE exec'ing Chromium (#4443, design §7, C2).
# Pairs with supervisor K's stop.flag (write stop.flag -> SIGSTOP worker -> read pgidDir -> SIGKILL):
#   - if wrapper reaches step 3 before K writes stop.flag, step 2 happened before K reads pgidDir;
#   - if wrapper reaches step 3 after K writes stop.flag, wrapper exits without exec'ing Chromium.
if [ -n "$AP_BENCH_STOP_FLAG" ] && [ -f "$AP_BENCH_STOP_FLAG" ]; then
  exit 1
fi
if [ -n "$AP_BENCH_PGID_DIR" ]; then
  mkdir -p "$AP_BENCH_PGID_DIR"
  : > "$AP_BENCH_PGID_DIR/$$"
fi
if [ -n "$AP_BENCH_STOP_FLAG" ] && [ -f "$AP_BENCH_STOP_FLAG" ]; then
  rm -f "$AP_BENCH_PGID_DIR/$$"
  exit 1
fi
exec "$AP_BENCH_REAL_CHROME" "$@"
