// apps/platform-e2e/shard-weights.json, the one source of test-time weights for select-e2e.mjs and e2e-shard.mjs. Node builtins only.
// Both scripts check the whole file before using any of it: a weight outside (0, MAX_WEIGHT_SECONDS] would make the selector's estimate
// unusable or load one shard with the whole suite, so it fails the estimate (the PR runs the full suite) and every shard job alike
// (native sharding), never only the shards that would have noticed (#3471).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const WEIGHTS_FILE = 'apps/platform-e2e/shard-weights.json';
// The largest weight a test may have, in seconds. A real test takes seconds (the measured weights are 2–8 s); past this cap a typo such as
// `9e307` is still finite but makes the summed loads overflow to Infinity, and the partitioner would then put almost the whole suite on one
// shard. A weight above the cap is refused, never clamped, so the file gets fixed (#3471).
export const MAX_WEIGHT_SECONDS = 600;

const isWeight = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_WEIGHT_SECONDS;
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Any parsed or thrown value as text, without calling its own coercion methods: numbers as `String` (so `Infinity`, `NaN`), the rest as JSON. */
export function formatValue(value) {
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  try {
    const text = JSON.stringify(value);
    if (text !== undefined) return text;
  } catch {
    // Fall through: a cycle or a BigInt inside an object.
  }
  return Object.prototype.toString.call(value);
}

/** Why a thrown value failed: an Error's message, a string as it is, anything else through `formatValue`. */
export function formatThrown(value) {
  if (value instanceof Error) return value.message;
  return typeof value === 'string' ? value : formatValue(value);
}

const RANGE = `a number of seconds in (0, ${MAX_WEIGHT_SECONDS}]`;

/** Throws, naming the bad entry, unless `weights` is `{ default: <weight>, files: { <spec>: <weight> } }` with every weight in (0, MAX_WEIGHT_SECONDS]. Returns `weights`. */
export function validateWeights(weights, source = WEIGHTS_FILE) {
  if (!isWeight(weights?.default)) throw new Error(`${source}: "default" must be ${RANGE}, got ${formatValue(weights?.default)}`);
  if (!isPlainObject(weights.files)) throw new Error(`${source}: "files" must be a plain object`);
  for (const [name, value] of Object.entries(weights.files)) {
    if (!isWeight(value)) throw new Error(`${source}: files[${JSON.stringify(name)}] must be ${RANGE}, got ${formatValue(value)}`);
  }
  return weights;
}

/** The weights file of the checkout at `cwd`, validated. Throws when it is unreadable, not JSON or invalid. */
export function readWeights(cwd) {
  return validateWeights(JSON.parse(readFileSync(join(cwd, WEIGHTS_FILE), 'utf8')));
}
