// Types of the 합성 fixture reference worker (validation-worker-mock.mjs).
export const MOCK_QUEUE_PREFIX: string;
export const MODES: readonly string[];
export interface MockClaimBody {
  request: { id: string; roundId?: string; sampleManifestDigest: string; sampleSet: { sourceOwner?: string; files: { fileRef: string; order: number; sha256: string }[] } };
  attempt: { id: string; attemptNo: number };
}
export interface MockResponse {
  status: number;
  body: any;
}
export type MockSend = (method: 'POST', path: string, body: unknown) => Promise<MockResponse>;
export function syntheticResult(claim: MockClaimBody, mode?: string): Record<string, unknown>;
export function syntheticReviewSnapshot(claim: MockClaimBody, resultBody: Record<string, unknown>): Record<string, unknown>;
export function claimMockVfFollowup(opts: { send: MockSend; carriedDecisions?: boolean }): Promise<MockResponse>;
export function runMockWorker(opts: {
  send: MockSend;
  /** Fetch the worker file path and return the SHA-256 of its response bytes. */
  readFile?: (path: string) => Promise<string>;
  mode?: string;
  heartbeats?: number;
  build?: (claim: MockClaimBody, mode: string) => Record<string, unknown>;
  /** The engine profiles declared on claim (#3521); omitted = only unprofiled requests. */
  engineProfiles?: string[];
  publishReview?: boolean;
}): Promise<{ claimed: boolean; request?: any; attempt?: any; resultBody?: Record<string, unknown>; result?: MockResponse; heartbeat?: MockResponse; snapshot?: MockResponse; error?: MockResponse }>;
