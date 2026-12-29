// Node globals that the `vmForks` jsdom project lacks and `vm-project-setup.mjs` does not restore (#4451).
// `vm-project-setup.test.mjs` fails when a global is missing and not here, and when product source reads one that is here:
// then restore it in `vm-project-setup.mjs` and remove it from this list.

const NOT_READ = 'no product source reads it (the self-test checks)';

/** @type {Record<string, string>} global name -> why its absence cannot change a test */
export const UNRESTORED_NODE_GLOBALS = {
  ...Object.fromEntries([
    // Web streams
    'ReadableStream', 'ReadableStreamDefaultReader', 'ReadableStreamBYOBReader', 'ReadableStreamBYOBRequest',
    'ReadableByteStreamController', 'ReadableStreamDefaultController', 'WritableStream', 'WritableStreamDefaultController',
    'WritableStreamDefaultWriter', 'TransformStream', 'TransformStreamDefaultController', 'ByteLengthQueuingStrategy',
    'CountQueuingStrategy', 'TextEncoderStream', 'TextDecoderStream', 'CompressionStream', 'DecompressionStream',
    // Classes of the restored `performance` and `crypto` objects
    'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure', 'PerformanceObserver', 'PerformanceObserverEntryList',
    'PerformanceResourceTiming', 'CryptoKey', 'SubtleCrypto',
    'URLPattern', 'QuotaExceededError',
  ].map((name) => [name, NOT_READ])),
};

/** Members that today's isolated jsdom project has and the `vmForks` one lacks, as `global.member`. */
export const UNRESTORED_MEMBERS = {
  'performance.nodeTiming': 'Node only; no browser has it',
  'performance.onresourcetimingbufferfull': 'an event slot; nothing in jsdom fires it',
};
