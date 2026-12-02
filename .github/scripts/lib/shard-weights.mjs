// apps/platform-e2e/shard-weights.json, the one source of test-time weights for select-e2e.mjs and e2e-shard.mjs. Node builtins only.
// Both scripts check the whole file before using any of it: a weight that is not a finite number > 0 would make the selector's estimate
// unusable or load one shard with the whole suite, so it fails the estimate (the PR runs the full suite) and every shard job alike
// (native sharding), never only the shards that would have noticed (#3471).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const WEIGHTS_FILE = 'apps/platform-e2e/shard-weights.json';

const isWeight = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Throws, naming the bad entry, unless `weights` is `{ default: <finite number > 0>, files: { <spec>: <finite number > 0> } }`. Returns `weights`. */
export function validateWeights(weights, source = WEIGHTS_FILE) {
  if (!isWeight(weights?.default)) throw new Error(`${source}: "default" must be a finite number > 0, got ${weights?.default}`);
  if (!isPlainObject(weights.files)) throw new Error(`${source}: "files" must be a plain object`);
  for (const [name, value] of Object.entries(weights.files)) {
    if (!isWeight(value)) throw new Error(`${source}: files[${JSON.stringify(name)}] must be a finite number > 0, got ${value}`);
  }
  return weights;
}

/** The weights file of the checkout at `cwd`, validated. Throws when it is unreadable, not JSON or invalid. */
export function readWeights(cwd) {
  return validateWeights(JSON.parse(readFileSync(join(cwd, WEIGHTS_FILE), 'utf8')));
}
