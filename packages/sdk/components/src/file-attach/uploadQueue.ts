import type { UploadFileResponse } from '@ap/contracts';

// The server defaults to four upload slots per process. Leave room for other uploaders.
const CONCURRENT_UPLOADS = 2;
const BUSY_RETRY_SECONDS = 5;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const MIN_RETRY_SECONDS = 1;
const MAX_TIMER_MS = 2 ** 31 - 1;

export function uploadRetryDelay(capacity: NonNullable<UploadFileResponse['capacity']>): number {
  const seconds = capacity.retryAfterSeconds;
  if (seconds === undefined || !Number.isSafeInteger(seconds) || seconds < 0) {
    return capacity.reason === 'busy' ? BUSY_RETRY_SECONDS : RATE_LIMIT_WINDOW_SECONDS;
  }
  return Math.max(seconds, MIN_RETRY_SECONDS);
}

type SendUpload = () => Promise<number | undefined>;

/** One queue per attachment session. A capacity refusal pauses dispatch across the whole queue. */
export function createUploadQueue() {
  const waiting = new Map<string, SendUpload>();
  const running = new Map<string, SendUpload>();
  let active = 0;
  let enabled = false;
  let retryAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function pump() {
    if (!enabled || !waiting.size || active >= CONCURRENT_UPLOADS) return;
    const remaining = retryAt - performance.now();
    if (remaining > 0) {
      timer ??= setTimeout(() => {
        timer = undefined;
        pump();
      }, Math.min(remaining, MAX_TIMER_MS));
      return;
    }

    for (const [id, send] of waiting) {
      if (!enabled || active >= CONCURRENT_UPLOADS) break;
      waiting.delete(id);
      running.set(id, send);
      active += 1;
      void run(id, send);
    }
  }

  async function run(id: string, send: SendUpload) {
    try {
      const seconds = await send();
      if (seconds !== undefined && running.get(id) === send) {
        retryAt = Math.max(retryAt, performance.now() + seconds * 1000);
        waiting.set(id, send);
      }
    } finally {
      if (running.get(id) === send) running.delete(id);
      active -= 1;
      pump();
    }
  }

  return {
    setEnabled(next: boolean) {
      enabled = next;
      pump();
    },
    add(id: string, send: SendUpload) {
      if (waiting.has(id) || running.has(id)) return;
      waiting.set(id, send);
      pump();
    },
    remove(id: string) {
      waiting.delete(id);
      running.delete(id);
    },
    clear() {
      enabled = false;
      waiting.clear();
      running.clear();
      clearTimeout(timer);
      timer = undefined;
      retryAt = 0;
    },
  };
}
