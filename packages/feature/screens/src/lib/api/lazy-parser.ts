import type { ApiParser } from './client';

/**
 * A parser in a file of its own (#4924), for reads only: `apiRequest` starts loading it with the request and gives out nothing unparsed.
 * A write takes its parser ready: a file that fails to load after the server committed would report a saved write as failed.
 * A class with a private member, so the types accept only what `apiRequest` recognises: a ready parser is never taken for one, whatever members it has.
 */
export class LazyApiParser<T> {
  readonly #file: () => Promise<ApiParser<T>>;

  constructor(file: () => Promise<ApiParser<T>>) {
    this.#file = file;
  }

  load(): Promise<ApiParser<T>> {
    return this.#file();
  }
}
