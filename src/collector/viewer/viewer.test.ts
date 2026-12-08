import { describe, expect, test } from 'vitest';

import type { EvaluatedBranch, FileSummary } from '../report.ts';
import {
  escapeHtml,
  renderCoverageBanner,
  renderFallbackTable,
  renderFileList,
  renderLineDetailContent,
  renderSourceView,
  renderTriageQueue,
} from './render.ts';
import {
  buildBuildSelectOptions,
  buildTriageQueue,
  filterFiles,
  findAdjacentColdLine,
  groupBranchesByLine,
  parseViewerHash,
  serializeViewerHash,
  sortBranchesForTable,
} from './state.ts';

const BASE_TIME_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

function createBranchFixture(
  options: Partial<EvaluatedBranch> = {},
): EvaluatedBranch {
  return {
    probeId: 0,
    branchHash: 'a'.repeat(16),
    kind: 'if-consequent',
    filePath: 'src/app.ts',
    line: 1,
    column: 0,
    status: 'cold',
    maturity: 'mature',
    firstObservedAt: BASE_TIME_MS,
    lastSeenAt: null,
    observedDays: 14,
    tenants: [],
    ...options,
  };
}

describe('viewer state', () => {
  describe('when parsing and serializing URL hash deep links', () => {
    test('should parse valid filter and file parameters and fall back safely on invalid values', () => {
      expect(
        parseViewerHash(
          '#file=src%2Fpayment.ts&window=30d&build=sha-abc123&tenant=acme&line=42',
        ),
      ).toEqual({
        file: 'src/payment.ts',
        window: '30d',
        buildId: 'sha-abc123',
        tenant: 'acme',
        line: 42,
      });

      expect(
        parseViewerHash('#window=999d&line=-5&file=%20%20&build=&tenant='),
      ).toEqual({
        file: null,
        window: 'all',
        buildId: null,
        tenant: null,
        line: null,
      });

      expect(parseViewerHash('')).toEqual({
        file: null,
        window: 'all',
        buildId: null,
        tenant: null,
        line: null,
      });
    });

    test('should omit default values when serializing and round-trip non-default state', () => {
      expect(
        serializeViewerHash({
          file: null,
          window: 'all',
          buildId: null,
          tenant: null,
          line: null,
        }),
      ).toBe('');

      const serialized = serializeViewerHash({
        file: 'src/billing/tax.ts',
        window: '7d',
        buildId: 'build-42',
        tenant: 'globex',
        line: 18,
      });
      expect(serialized).toBe(
        '#file=src%2Fbilling%2Ftax.ts&window=7d&build=build-42&tenant=globex&line=18',
      );
      expect(parseViewerHash(serialized)).toEqual({
        file: 'src/billing/tax.ts',
        window: '7d',
        buildId: 'build-42',
        tenant: 'globex',
        line: 18,
      });
    });
  });

  describe('when filtering sidebar files', () => {
    const filesFixture: readonly FileSummary[] = [
      {
        filePath: 'src/legacy/Checkout.ts',
        totalBranches: 4,
        coldBranches: 2,
        matureColdBranches: 2,
        warmBranches: 2,
      },
      {
        filePath: 'src/warm-only.ts',
        totalBranches: 3,
        coldBranches: 0,
        matureColdBranches: 0,
        warmBranches: 3,
      },
      {
        filePath: 'src/billing/checkout-tax.ts',
        totalBranches: 5,
        coldBranches: 3,
        matureColdBranches: 0,
        warmBranches: 2,
      },
    ];

    test('should exclude zero-cold files when onlyCold is true, match search case-insensitively, and preserve server order', () => {
      expect(
        filterFiles(filesFixture, { onlyCold: true, search: '' }).map(
          (f) => f.filePath,
        ),
      ).toEqual(['src/legacy/Checkout.ts', 'src/billing/checkout-tax.ts']);

      expect(
        filterFiles(filesFixture, { onlyCold: false, search: '' }).map(
          (f) => f.filePath,
        ),
      ).toEqual([
        'src/legacy/Checkout.ts',
        'src/warm-only.ts',
        'src/billing/checkout-tax.ts',
      ]);

      expect(
        filterFiles(filesFixture, {
          onlyCold: true,
          search: '  CHECKOUT ',
        }).map((f) => f.filePath),
      ).toEqual(['src/legacy/Checkout.ts', 'src/billing/checkout-tax.ts']);

      expect(
        filterFiles(filesFixture, { onlyCold: false, search: 'warm' }).map(
          (f) => f.filePath,
        ),
      ).toEqual(['src/warm-only.ts']);
    });
  });

  describe('when grouping branches by source line, ranking triage queue, and navigating Cold Branches', () => {
    test('should classify line statuses, flag cold implicit-else, sort probes by column, rank triage queue, and keep unmapped branches', () => {
      const sourceFixture = [
        'export function evaluate(a, b) {',
        '  if (a) { return 1; }',
        '  const v = b ? 2 : 3;',
        '  if (b) { return 4; }',
        '  return v;',
        '}',
      ].join('\r\n');

      const branchesFixture: readonly EvaluatedBranch[] = [
        // Line 2: warm if-consequent + mature cold if-implicit-else (10d) -> mixed
        createBranchFixture({
          probeId: 2,
          line: 2,
          column: 10,
          kind: 'if-implicit-else',
          status: 'cold',
          maturity: 'mature',
          observedDays: 10,
        }),
        createBranchFixture({
          probeId: 1,
          line: 2,
          column: 2,
          kind: 'if-consequent',
          status: 'warm',
          maturity: 'mature',
          lastSeenAt: BASE_TIME_MS + 1_000,
        }),
        // Line 3: immature cold probe (2d) -> cold-immature
        createBranchFixture({
          probeId: 3,
          line: 3,
          column: 16,
          kind: 'ternary-consequent',
          status: 'cold',
          maturity: 'immature',
          observedDays: 2,
        }),
        // Line 4: mature cold probe (34d) -> cold-mature (oldest, should rank #1 in triage)
        createBranchFixture({
          probeId: 4,
          line: 4,
          column: 2,
          kind: 'if-consequent',
          status: 'cold',
          maturity: 'mature',
          observedDays: 34,
        }),
        // Line 5: warm only -> warm
        createBranchFixture({
          probeId: 5,
          line: 5,
          column: 2,
          kind: 'logical-or',
          status: 'warm',
          maturity: 'mature',
          lastSeenAt: BASE_TIME_MS + 2_000,
        }),
        // Line 99: source shrank on disk -> unmappedBranches
        createBranchFixture({
          probeId: 6,
          line: 99,
          column: 0,
          kind: 'catch',
          status: 'cold',
          maturity: 'mature',
        }),
      ];

      const grouped = groupBranchesByLine(sourceFixture, branchesFixture);

      expect(grouped.lines).toHaveLength(6);
      expect(grouped.lines[0]?.status).toBe('none');
      expect(grouped.lines[1]).toMatchObject({
        lineNumber: 2,
        text: '  if (a) { return 1; }',
        status: 'mixed',
        coldCount: 1,
        matureColdCount: 1,
        immatureColdCount: 0,
        warmCount: 1,
        hasColdImplicitElse: true,
      });
      expect(grouped.lines[1]?.probes.map((p) => p.probeId)).toEqual([1, 2]);
      expect(grouped.lines[2]?.status).toBe('cold-immature');
      expect(grouped.lines[3]?.status).toBe('cold-mature');
      expect(grouped.lines[4]?.status).toBe('warm');
      expect(grouped.unmappedBranches.map((p) => p.probeId)).toEqual([6]);

      // Triage queue ranks reliable (mature) before provisional, then observedDays descending
      const queue = buildTriageQueue(grouped);
      expect(queue.map((item) => item.branch.probeId)).toEqual([4, 2, 3]);
      expect(queue[1]?.isMixedLine).toBe(true);
      expect(queue[1]?.totalBranchesOnLine).toBe(2);
      expect(queue[0]?.snippet).toBe('if (b) { return 4; }');

      // Navigation across cold lines [2, 3, 4] with wrap-around
      expect(findAdjacentColdLine(grouped.lines, null, 'next')).toBe(2);
      expect(findAdjacentColdLine(grouped.lines, null, 'previous')).toBe(4);
      expect(findAdjacentColdLine(grouped.lines, 2, 'next')).toBe(3);
      expect(findAdjacentColdLine(grouped.lines, 4, 'next')).toBe(2);
      expect(findAdjacentColdLine(grouped.lines, 2, 'previous')).toBe(4);
      expect(findAdjacentColdLine(grouped.lines, 3, 'previous')).toBe(2);

      // Filtering navigation by legend state (only mature cold lines: [2, 4])
      expect(
        findAdjacentColdLine(grouped.lines, 2, 'next', {
          mature: true,
          provisional: false,
          warm: true,
        }),
      ).toBe(4);

      // No cold lines -> null
      const warmOnly = groupBranchesByLine('return 1;', []);
      expect(findAdjacentColdLine(warmOnly.lines, null, 'next')).toBeNull();
    });
  });

  describe('when sorting branches for the tabular fallback', () => {
    const branchesFixture: readonly EvaluatedBranch[] = [
      createBranchFixture({
        probeId: 10,
        line: 20,
        column: 4,
        kind: 'switch-case',
        status: 'warm',
        maturity: 'mature',
        observedDays: 30,
        lastSeenAt: BASE_TIME_MS + 5_000,
        tenants: ['globex'],
      }),
      createBranchFixture({
        probeId: 11,
        line: 3,
        column: 8,
        kind: 'catch',
        status: 'cold',
        maturity: 'immature',
        observedDays: 2,
        lastSeenAt: null,
        tenants: [],
      }),
      createBranchFixture({
        probeId: 12,
        line: 3,
        column: 2,
        kind: 'if-implicit-else',
        status: 'cold',
        maturity: 'mature',
        observedDays: 14,
        lastSeenAt: BASE_TIME_MS + 1_000,
        tenants: ['acme', 'beta'],
      }),
    ];

    test('should sort deterministically by line:column, status, maturity, observedDays, lastSeenAt, kind, and tenants', () => {
      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'line',
          direction: 'asc',
        }).map((b) => b.probeId),
      ).toEqual([12, 11, 10]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'line',
          direction: 'desc',
        }).map((b) => b.probeId),
      ).toEqual([10, 11, 12]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'observedDays',
          direction: 'desc',
        }).map((b) => b.probeId),
      ).toEqual([10, 12, 11]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'lastSeenAt',
          direction: 'desc',
        }).map((b) => b.probeId),
      ).toEqual([10, 12, 11]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'status',
          direction: 'asc',
        }).map((b) => b.probeId),
      ).toEqual([12, 11, 10]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'maturity',
          direction: 'asc',
        }).map((b) => b.probeId),
      ).toEqual([11, 12, 10]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'kind',
          direction: 'asc',
        }).map((b) => b.probeId),
      ).toEqual([11, 12, 10]);

      expect(
        sortBranchesForTable(branchesFixture, {
          column: 'tenants',
          direction: 'desc',
        }).map((b) => b.probeId),
      ).toEqual([10, 12, 11]);
    });
  });
});

describe('viewer render', () => {
  describe('when escaping dynamic strings and rendering sidebar and coverage banner', () => {
    test('should escape HTML special characters, prevent XSS in file paths, and render plain-language counts', () => {
      expect(escapeHtml(`<img src=x onerror="alert('xss')">&`)).toBe(
        '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;',
      );

      const xssPath = 'src/<script>alert("x")</script>.ts';
      const html = renderFileList(
        [
          {
            filePath: xssPath,
            totalBranches: 3,
            coldBranches: 2,
            matureColdBranches: 1,
            warmBranches: 1,
          },
        ],
        xssPath,
      );

      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('aria-current="page"');
      expect(html).toContain('translate="no"');
      expect(html).toContain('1 never ran');
      expect(html).toContain('1 provisional');
      expect(html).not.toContain('style=');
    });

    test('should render actionable provisional banner with 7-day meter and without duplicate help button when incomplete or provisional branches exist', () => {
      const partialHtml = renderCoverageBanner(
        { windowDays: 30, observedDays: 4, isComplete: false },
        3,
      );
      expect(partialHtml).toContain('3 results are provisional');
      expect(partialHtml).toContain('4 of 30 days');
      expect(partialHtml).not.toContain('What does this mean?');
      expect(partialHtml).not.toContain('data-open-help');
      expect(partialHtml).toContain('confidence-meter');
      expect(partialHtml).not.toContain('style=');

      expect(
        renderCoverageBanner(
          { windowDays: 7, observedDays: 14, isComplete: true },
          0,
        ),
      ).toBe('');
    });

    test('should avoid duplicating the latest option when only one build exists', () => {
      expect(buildBuildSelectOptions([], null)).toEqual([
        { value: '', label: 'Latest build' },
      ]);

      expect(
        buildBuildSelectOptions(
          [{ buildId: 'dev', ingestedAt: BASE_TIME_MS, probeCount: 13 }],
          'dev',
        ),
      ).toEqual([{ value: '', label: 'dev (latest · 13 probes)' }]);

      expect(
        buildBuildSelectOptions(
          [
            {
              buildId: 'sha-2',
              ingestedAt: BASE_TIME_MS + 1000,
              probeCount: 15,
            },
            { buildId: 'sha-1', ingestedAt: BASE_TIME_MS, probeCount: 13 },
          ],
          'sha-2',
        ),
      ).toEqual([
        { value: '', label: 'Latest (sha-2)' },
        { value: 'sha-2', label: 'sha-2 (15 probes)' },
        { value: 'sha-1', label: 'sha-1 (13 probes)' },
      ]);
    });
  });

  describe('when rendering IDE source view, inline markers, pinned sub-row, hover detail, and triage queue', () => {
    test('should escape source, place inline plain-language marker, expand inline detail panel with 7-day meter and technical details, and surface unmapped branches', () => {
      const sourceFixture = [
        '  if (x < 1 && "<tag>") { return x; }',
        '  return 0;',
      ].join('\n');

      const grouped = groupBranchesByLine(sourceFixture, [
        createBranchFixture({
          probeId: 1,
          line: 1,
          column: 2,
          kind: 'if-consequent',
          status: 'warm',
          maturity: 'mature',
          lastSeenAt: BASE_TIME_MS + 10_000,
          tenants: ['acme<script>'],
        }),
        createBranchFixture({
          probeId: 2,
          line: 1,
          column: 24,
          kind: 'if-implicit-else',
          status: 'cold',
          maturity: 'immature',
          observedDays: 3,
        }),
        createBranchFixture({
          probeId: 3,
          line: 40,
          column: 0,
          kind: 'catch',
          status: 'cold',
          maturity: 'mature',
          observedDays: 20,
        }),
      ]);

      const collapsedHtml = renderSourceView(grouped, {
        activeLine: 1,
        expandedLines: new Set(),
        filters: { mature: true, provisional: true, warm: true },
      });
      expect(collapsedHtml).toContain('data-line="1"');
      expect(collapsedHtml).toContain('aria-expanded="false"');
      expect(collapsedHtml).toContain('1/2');
      expect(collapsedHtml).toContain('false path (if skipped)');
      expect(collapsedHtml).not.toContain('implicit else');
      expect(collapsedHtml).toContain('3/7d');
      expect(collapsedHtml).not.toContain('<tag>');
      expect(collapsedHtml).toContain('&lt;tag&gt;');
      expect(collapsedHtml).not.toContain('id="subrow-1"');
      expect(collapsedHtml).toContain('Unmapped branches');
      expect(collapsedHtml).toContain('line 40, col 0');
      expect(collapsedHtml).not.toContain('style=');

      const expandedHtml = renderSourceView(grouped, {
        activeLine: 1,
        expandedLines: new Set([1]),
        filters: { mature: true, provisional: true, warm: true },
      });
      expect(expandedHtml).toContain('aria-expanded="true"');
      expect(expandedHtml).toContain('id="subrow-1"');
      expect(expandedHtml).toContain('Technical details');
      expect(expandedHtml).toContain('if-implicit-else');
      expect(expandedHtml).toContain('confidence-meter');
      expect(expandedHtml).toContain('acme&lt;script&gt;');
      expect(expandedHtml).not.toContain('<script>');
      expect(expandedHtml).not.toContain('style=');

      const line1 = grouped.lines[0];
      expect(line1).toBeDefined();
      if (line1 !== undefined) {
        const hoverHtml = renderLineDetailContent(line1);
        expect(hoverHtml).toContain('Provisional');
        expect(hoverHtml).toContain('3 of 7 days');
        expect(hoverHtml).toContain('Ran');
        expect(hoverHtml).not.toContain('style=');
      }

      const triageHtml = renderTriageQueue(buildTriageQueue(grouped), 1);
      expect(triageHtml).toContain('data-jump-line="1"');
      expect(triageHtml).toContain('Provisional');
      expect(triageHtml).toContain('1 of 2 branches on line');
      expect(triageHtml).not.toContain('style=');
    });

    test('should show an explicit all-ran banner when a file has only Warm Branches', () => {
      const grouped = groupBranchesByLine('if (ok) { run(); }', [
        createBranchFixture({
          probeId: 1,
          line: 1,
          column: 0,
          kind: 'if-consequent',
          status: 'warm',
          maturity: 'mature',
          lastSeenAt: BASE_TIME_MS + 1_000,
        }),
      ]);

      const html = renderSourceView(grouped, {
        activeLine: null,
        expandedLines: new Set(),
        filters: { mature: true, provisional: true, warm: true },
      });
      expect(html).toContain('All branches in this file ran');
      expect(html).not.toContain('style=');
    });

    test('should append inline markers at end of line without splitting source tokens', () => {
      const grouped = groupBranchesByLine("    case 'legacy': {", [
        createBranchFixture({
          probeId: 6,
          line: 1,
          column: 4,
          kind: 'switch-case',
          status: 'cold',
          maturity: 'immature',
          observedDays: 0,
        }),
      ]);

      const html = renderSourceView(grouped, {
        activeLine: null,
        expandedLines: new Set(),
        filters: { mature: true, provisional: true, warm: true },
      });
      expect(html).toContain(
        '<span class="col-span col-span--provisional">c</span>ase &#39;legacy&#39;: {<span class="inline-markers"><button',
      );
      expect(html).toContain('switch case not run yet (0/7d)');
    });
  });

  describe('when rendering the sortable tabular fallback when source is unavailable', () => {
    test('should emit accessible table markup with aria-sort on active th only, sortable button descriptions, and data-probe-id rows', () => {
      const html = renderFallbackTable(
        'src/missing<x>.ts',
        [
          createBranchFixture({
            probeId: 7,
            line: 12,
            column: 4,
            kind: 'if-alternate',
            status: 'cold',
            maturity: 'mature',
            observedDays: 14,
          }),
        ],
        { column: 'line', direction: 'asc' },
      );

      expect(html).toContain('role="region"');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('<caption');
      expect(html).toContain('src/missing&lt;x&gt;.ts');
      expect(html).toContain('aria-sort="ascending"');
      expect(html).toContain('aria-description="Sortable"');
      expect(html).toContain('data-probe-id="7"');
      expect(html).toContain('Never ran');
      expect(html).not.toContain('style=');
    });
  });
});
