// A client that sends a request body slowly over a raw socket, for the request-body budget tests (#3807, rq12 Q49).

import net from 'node:net';

export interface SlowPostOptions {
  /** Body length (`Content-Length`), sent one byte per tick. */
  bytes: number;
  tickMs: number;
  /** The client closes the connection itself after this; reaching it means the server never cut the exchange. */
  giveUpMs: number;
  /** Without it the request asks the server to close the connection after its answer (`Connection: close`). */
  keepAlive: boolean;
}

export interface SlowPostExchange {
  /** The status line the server answered, if any. */
  status: string | undefined;
  /** Every status line the server wrote on the connection, in order: one answer per request, never a second one. */
  statuses: string[];
  /** Time from the end of the headers to the connection closing. */
  closedAfterMs: number;
  /** Body bytes written before the connection closed. */
  bytesSent: number;
}

/** Sends the headers at once, then the body one byte per tick, and reports how the exchange ended. */
export function sendSlowPost(port: number, path: string, options: SlowPostOptions): Promise<SlowPostExchange> {
  const { bytes, tickMs, giveUpMs, keepAlive } = options;
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let received = '';
    let bytesSent = 0;
    let started = 0;
    let ticker: NodeJS.Timeout | undefined;
    const giveUp = setTimeout(() => socket.destroy(), giveUpMs);
    // A reset by the server is one of the endings under test; `close` reports it.
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      received += chunk.toString('latin1');
    });
    socket.on('close', () => {
      clearInterval(ticker);
      clearTimeout(giveUp);
      resolve({ status: received ? received.split('\r\n')[0] : undefined, statuses: received.match(/^HTTP\/1\.1 \d{3}[^\r\n]*/gm) ?? [], closedAfterMs: Date.now() - started, bytesSent });
    });
    socket.on('connect', () => {
      socket.write(
        `POST ${path} HTTP/1.1\r\nHost: test\r\nContent-Type: text/plain\r\nContent-Length: ${bytes}\r\n` +
          `Connection: ${keepAlive ? 'keep-alive' : 'close'}\r\n\r\n`,
      );
      started = Date.now();
      ticker = setInterval(() => {
        if (bytesSent >= bytes || socket.destroyed) return clearInterval(ticker);
        socket.write('a');
        bytesSent += 1;
      }, tickMs);
    });
  });
}
