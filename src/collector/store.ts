import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { BranchKind } from '../core/instrument.ts';
import type { Manifest } from '../core/manifest.ts';
import type {
  BranchHitRow,
  BuildProbeRow,
  BuildSnapshot,
  BuildSummary,
  IngestManifestResult,
} from './report.ts';

export interface CollectorStore {
  upsertManifest(manifest: Manifest, nowMs: number): IngestManifestResult;
  getBuildProbeCount(buildId: string): number | null;
  recordFlushHits(
    buildId: string,
    hitProbeIds: readonly number[],
    tenant: string,
    nowMs: number,
  ): number;
  getBuildSnapshot(buildId?: string): BuildSnapshot | null;
  close(): void;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS builds (
    build_id TEXT PRIMARY KEY,
    ingested_at INTEGER NOT NULL,
    seq INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS probes (
    build_id TEXT NOT NULL,
    probe_id INTEGER NOT NULL,
    branch_hash TEXT NOT NULL,
    kind TEXT NOT NULL,
    file_path TEXT NOT NULL,
    line INTEGER NOT NULL,
    column INTEGER NOT NULL,
    PRIMARY KEY (build_id, probe_id),
    FOREIGN KEY (build_id) REFERENCES builds(build_id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_probes_build_file
    ON probes (build_id, file_path);

  CREATE TABLE IF NOT EXISTS branches (
    branch_hash TEXT PRIMARY KEY,
    first_observed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS branch_hits (
    branch_hash TEXT NOT NULL,
    tenant TEXT NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (branch_hash, tenant)
  );
`;

export function openCollectorStore(dbPath: string): CollectorStore {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(SCHEMA_SQL);

  const selectNextSeq = db.prepare(
    'SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM builds',
  );
  const upsertBuildStmt = db.prepare(`
    INSERT INTO builds (build_id, ingested_at, seq)
    VALUES (?, ?, ?)
    ON CONFLICT(build_id) DO UPDATE SET
      ingested_at = excluded.ingested_at,
      seq = excluded.seq
  `);
  const deleteBuildProbesStmt = db.prepare(
    'DELETE FROM probes WHERE build_id = ?',
  );
  const insertProbeStmt = db.prepare(`
    INSERT INTO probes (build_id, probe_id, branch_hash, kind, file_path, line, column)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertBranchStmt = db.prepare(`
    INSERT INTO branches (branch_hash, first_observed_at)
    VALUES (?, ?)
    ON CONFLICT(branch_hash) DO NOTHING
  `);

  const selectBuildExistsStmt = db.prepare(
    'SELECT build_id FROM builds WHERE build_id = ?',
  );
  const selectProbeCountStmt = db.prepare(
    'SELECT COUNT(*) AS count FROM probes WHERE build_id = ?',
  );
  const selectProbeHashStmt = db.prepare(
    'SELECT branch_hash FROM probes WHERE build_id = ? AND probe_id = ?',
  );
  const upsertHitStmt = db.prepare(`
    INSERT INTO branch_hits (branch_hash, tenant, last_seen_at)
    VALUES (?, ?, ?)
    ON CONFLICT(branch_hash, tenant) DO UPDATE SET
      last_seen_at = MAX(branch_hits.last_seen_at, excluded.last_seen_at)
  `);

  const selectLatestBuildIdStmt = db.prepare(
    'SELECT build_id FROM builds ORDER BY seq DESC LIMIT 1',
  );
  const selectBuildProbesStmt = db.prepare(`
    SELECT
      p.probe_id,
      p.branch_hash,
      p.kind,
      p.file_path,
      p.line,
      p.column,
      b.first_observed_at
    FROM probes p
    INNER JOIN branches b ON b.branch_hash = p.branch_hash
    WHERE p.build_id = ?
    ORDER BY p.probe_id ASC
  `);
  const selectBuildHitsStmt = db.prepare(`
    SELECT h.branch_hash, h.tenant, h.last_seen_at
    FROM branch_hits h
    WHERE h.branch_hash IN (
      SELECT DISTINCT branch_hash FROM probes WHERE build_id = ?
    )
  `);
  const selectBuildsStmt = db.prepare(`
    SELECT
      b.build_id,
      b.ingested_at,
      COUNT(p.probe_id) AS probe_count
    FROM builds b
    LEFT JOIN probes p ON p.build_id = b.build_id
    GROUP BY b.build_id
    ORDER BY b.seq DESC
  `);
  const selectTenantsStmt = db.prepare(`
    SELECT DISTINCT tenant
    FROM branch_hits
    WHERE tenant != ''
    ORDER BY tenant ASC
  `);

  let closed = false;

  function runInTransaction<T>(fn: () => T): T {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function listBuilds(): readonly BuildSummary[] {
    const rows = selectBuildsStmt.all() as {
      build_id: string;
      ingested_at: number;
      probe_count: number;
    }[];
    return rows.map((row) => ({
      buildId: row.build_id,
      ingestedAt: row.ingested_at,
      probeCount: row.probe_count,
    }));
  }

  function listTenants(): readonly string[] {
    const rows = selectTenantsStmt.all() as { tenant: string }[];
    return rows.map((row) => row.tenant);
  }

  return {
    upsertManifest(manifest: Manifest, nowMs: number): IngestManifestResult {
      return runInTransaction(() => {
        const seqRow = selectNextSeq.get() as { next_seq: number };
        upsertBuildStmt.run(manifest.buildId, nowMs, seqRow.next_seq);
        deleteBuildProbesStmt.run(manifest.buildId);

        for (const probe of manifest.probes) {
          insertBranchStmt.run(probe.branchHash, nowMs);
          insertProbeStmt.run(
            manifest.buildId,
            probe.probeId,
            probe.branchHash,
            probe.kind,
            probe.filePath,
            probe.line,
            probe.column,
          );
        }

        return {
          buildId: manifest.buildId,
          probeCount: manifest.probes.length,
        };
      });
    },

    getBuildProbeCount(buildId: string): number | null {
      const buildRow = selectBuildExistsStmt.get(buildId);
      if (buildRow === undefined) {
        return null;
      }
      const countRow = selectProbeCountStmt.get(buildId) as { count: number };
      return countRow.count;
    },

    recordFlushHits(
      buildId: string,
      hitProbeIds: readonly number[],
      tenant: string,
      nowMs: number,
    ): number {
      if (hitProbeIds.length === 0) {
        return 0;
      }
      return runInTransaction(() => {
        let recorded = 0;
        for (const probeId of hitProbeIds) {
          const row = selectProbeHashStmt.get(buildId, probeId) as
            { branch_hash: string } | undefined;
          if (row !== undefined) {
            upsertHitStmt.run(row.branch_hash, tenant, nowMs);
            recorded += 1;
          }
        }
        return recorded;
      });
    },

    getBuildSnapshot(buildId?: string): BuildSnapshot | null {
      let targetBuildId = buildId;
      if (targetBuildId === undefined) {
        const latest = selectLatestBuildIdStmt.get() as
          { build_id: string } | undefined;
        if (latest === undefined) {
          return null;
        }
        targetBuildId = latest.build_id;
      } else if (selectBuildExistsStmt.get(targetBuildId) === undefined) {
        return null;
      }

      const probeRows = selectBuildProbesStmt.all(targetBuildId) as {
        probe_id: number;
        branch_hash: string;
        kind: BranchKind;
        file_path: string;
        line: number;
        column: number;
        first_observed_at: number;
      }[];
      const probes: BuildProbeRow[] = probeRows.map((row) => ({
        probeId: row.probe_id,
        branchHash: row.branch_hash,
        kind: row.kind,
        filePath: row.file_path,
        line: row.line,
        column: row.column,
        firstObservedAt: row.first_observed_at,
      }));

      const hitRows = selectBuildHitsStmt.all(targetBuildId) as {
        branch_hash: string;
        tenant: string;
        last_seen_at: number;
      }[];
      const hits: BranchHitRow[] = hitRows.map((row) => ({
        branchHash: row.branch_hash,
        tenant: row.tenant,
        lastSeenAt: row.last_seen_at,
      }));

      return {
        buildId: targetBuildId,
        probes,
        hits,
        builds: listBuilds(),
        allTenants: listTenants(),
      };
    },

    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      db.close();
    },
  };
}
