import type { Manifest, Probe } from 'coldpath';
import { decodeBitset, hasHit } from 'coldpath/bitset';
import type { FlushPayload } from 'coldpath/runtime';

export type BranchCoverageState = 'warm' | 'cold';

export interface BranchStatus {
  readonly probe: Probe;
  readonly state: BranchCoverageState;
}

export type DecodeCoverageResult =
  | { readonly ok: true; readonly value: readonly BranchStatus[] }
  | {
      readonly ok: false;
      readonly reason: 'build-id-mismatch' | 'invalid-bitset';
    };

/**
 * Decodes a runtime Flush bitset against its build-time Manifest and classifies
 * every Probe as `'warm'` or `'cold'`. Rejects mismatched Build IDs or malformed
 * bitsets without throwing.
 */
export function decodeCoverage(
  manifest: Pick<Manifest, 'buildId' | 'probes'>,
  payload: Pick<FlushPayload, 'buildId' | 'bitset'>,
): DecodeCoverageResult {
  if (manifest.buildId !== payload.buildId) {
    return { ok: false, reason: 'build-id-mismatch' };
  }

  const decoded = decodeBitset(payload.bitset, manifest.probes.length, {
    allowShorter: true,
  });
  if (!decoded.ok) {
    return decoded;
  }

  const bitset = decoded.value;
  return {
    ok: true,
    value: manifest.probes.map((probe) => ({
      probe,
      state: hasHit(bitset, probe.probeId) ? 'warm' : 'cold',
    })),
  };
}
