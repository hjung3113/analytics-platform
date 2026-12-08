/**
 * The only host APIs contracts may use. WHATWG URL, URLSearchParams and AbortSignal exist in browsers and Node, so they are declared
 * here instead of pulling in DOM or @types/node (which would also admit window, Buffer, process, …).
 * Declare only the members contracts use; widen deliberately.
 */
declare class URLSearchParams {
  constructor(init?: string | [string, string][]);
  getAll(name: string): string[];
  entries(): IterableIterator<[string, string]>;
  toString(): string;
}

/** Standard UTF-8 encoder, available in browsers and Node. */
declare class TextEncoder {
  encode(input: string): Uint8Array;
}

/** WHATWG URL, available in browsers and Node. */
declare class URL {
  constructor(url: string, base?: string);
  readonly origin: string;
  readonly username: string;
  readonly password: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly pathname: string;
}

/** Passed through adapter signatures only; contracts never inspect it. */
interface AbortSignal {
  readonly aborted: boolean;
}

/** The file handed to `uploadFile`; browsers and Node have it. An interface, so it merges with the DOM one where DOM is present. */
interface Blob {
  readonly size: number;
  readonly type: string;
}

/**
 * Web Crypto — used to generate opaque ids; exists in browsers and Node. `randomUUID` is absent outside a secure
 * context (plain HTTP), so it is optional here.
 */
declare var crypto: {
  getRandomValues<T extends Uint8Array>(array: T): T;
  randomUUID?(): string;
} | undefined;
