import MagicString from 'magic-string';
import {
  parseSync,
  visitorKeys,
  type CatchClause,
  type ConditionalExpression,
  type Expression,
  type IfStatement,
  type LogicalExpression,
  type OxcError,
  type Program,
  type Statement,
  type SwitchCase,
} from 'oxc-parser';

type IfBranchKind = 'if-consequent' | 'if-alternate';

type StatementInsertKind =
  IfBranchKind | 'switch-case' | 'switch-default' | 'catch';

type ExpressionBranchKind =
  | 'ternary-consequent'
  | 'ternary-alternate'
  | 'logical-and'
  | 'logical-or'
  | 'logical-nullish';

export type BranchKind =
  StatementInsertKind | 'if-implicit-else' | ExpressionBranchKind;

/** Metadata for a single instrumented branch point. */
export interface Probe {
  readonly probeId: number;
  readonly kind: BranchKind;
  readonly filePath: string;
  /** 1-based line number in the original source. */
  readonly line: number;
  /** 0-based column offset in the original source. */
  readonly column: number;
}

export interface SourceMap {
  readonly version: number;
  readonly sources: readonly string[];
  readonly names: readonly string[];
  readonly mappings: string;
}

export interface ParseError {
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}

export interface InstrumentOptions {
  /** First `probeId` to assign. Defaults to `0`; must be a non-negative safe integer. */
  readonly startProbeId?: number;
  /**
   * Module specifier for the injected `import { __cp }` statement.
   * Defaults to `'coldpath/runtime'`. Pass `false` to omit the import.
   */
  readonly runtimeImport?: string | false;
}

export interface InstrumentOutput {
  readonly code: string;
  readonly map: SourceMap;
  readonly probes: readonly Probe[];
}

export type InstrumentResult =
  | { readonly ok: true; readonly value: InstrumentOutput }
  | {
      readonly ok: false;
      readonly reason: 'parse-error';
      readonly errors: readonly ParseError[];
    };

type BranchSite =
  | {
      readonly kind: StatementInsertKind;
      readonly patch: 'insert-statement';
      readonly patchOffset: number;
      readonly locOffset: number;
    }
  | {
      readonly kind: IfBranchKind;
      readonly patch: 'wrap-statement';
      readonly patchOffset: number;
      readonly locOffset: number;
    }
  | {
      readonly kind: 'if-implicit-else';
      readonly patch: 'append-implicit-else';
      readonly patchOffset: number;
      readonly locOffset: number;
    }
  | {
      readonly kind: ExpressionBranchKind;
      readonly patch: 'wrap-expression';
      readonly patchOffset: number;
      readonly locOffset: number;
    };

type PatchStep =
  | { readonly step: 'probe'; readonly site: BranchSite }
  | {
      readonly step: 'close-wrap';
      readonly wrap: 'statement' | 'expression';
      readonly offset: number;
    };

const DEFAULT_RUNTIME_IMPORT = 'coldpath/runtime';
const LF_CHAR_CODE = 10;
const LOGICAL_BRANCH_KIND = {
  '&&': 'logical-and',
  '||': 'logical-or',
  '??': 'logical-nullish',
} as const satisfies Record<
  LogicalExpression['operator'],
  ExpressionBranchKind
>;

interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

function isAstNode(value: unknown): value is AstNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string'
  );
}

function isIfStatement(value: unknown): value is IfStatement {
  return isAstNode(value) && value.type === 'IfStatement';
}

function isSwitchCase(value: unknown): value is SwitchCase {
  return isAstNode(value) && value.type === 'SwitchCase';
}

function isCatchClause(value: unknown): value is CatchClause {
  return isAstNode(value) && value.type === 'CatchClause';
}

function isConditionalExpression(
  value: unknown,
): value is ConditionalExpression {
  return isAstNode(value) && value.type === 'ConditionalExpression';
}

function isLogicalExpression(value: unknown): value is LogicalExpression {
  return isAstNode(value) && value.type === 'LogicalExpression';
}

function buildLineStarts(code: string): number[] {
  const lineStarts = [0];
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === LF_CHAR_CODE) {
      lineStarts.push(i + 1);
    }
  }
  return lineStarts;
}

function offsetToLocation(
  lineStarts: readonly number[],
  offset: number,
): { readonly line: number; readonly column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const midStart = lineStarts[mid];
    if (midStart !== undefined && midStart <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const lineStart = lineStarts[low] ?? 0;
  return {
    line: low + 1,
    column: Math.max(0, offset - lineStart),
  };
}

function toParseErrors(
  errors: readonly OxcError[],
  code: string,
): readonly ParseError[] {
  const lineStarts = buildLineStarts(code);
  return errors.map((error): ParseError => {
    const firstLabel = error.labels[0];
    if (firstLabel === undefined) {
      return { message: error.message };
    }
    const { line, column } = offsetToLocation(lineStarts, firstLabel.start);
    return { message: error.message, line, column };
  });
}

function collectBranchStatement(
  statement: Statement,
  kind: IfBranchKind,
  steps: PatchStep[],
): void {
  const isBlock = statement.type === 'BlockStatement';
  const site: BranchSite = isBlock
    ? {
        kind,
        patch: 'insert-statement',
        patchOffset: statement.start + 1,
        locOffset: statement.start,
      }
    : {
        kind,
        patch: 'wrap-statement',
        patchOffset: statement.start,
        locOffset: statement.start,
      };

  steps.push({ step: 'probe', site });
  walkNode(statement, steps);
  if (!isBlock) {
    // Emit closing brace in post-order so nested braceless ifs sharing the same
    // end offset close their inner implicit-else before the outer block closes.
    steps.push({
      step: 'close-wrap',
      wrap: 'statement',
      offset: statement.end,
    });
  }
}

function walkIfStatement(node: IfStatement, steps: PatchStep[]): void {
  walkNode(node.test, steps);
  collectBranchStatement(node.consequent, 'if-consequent', steps);

  if (node.alternate === null) {
    steps.push({
      step: 'probe',
      site: {
        kind: 'if-implicit-else',
        patch: 'append-implicit-else',
        patchOffset: node.consequent.end,
        locOffset: node.start,
      },
    });
    return;
  }

  if (node.alternate.type === 'IfStatement') {
    walkIfStatement(node.alternate, steps);
    return;
  }

  collectBranchStatement(node.alternate, 'if-alternate', steps);
}

function walkSwitchCase(node: SwitchCase, steps: PatchStep[]): void {
  if (node.test !== null) {
    walkNode(node.test, steps);
  }

  const firstStatement = node.consequent[0];
  steps.push({
    step: 'probe',
    site: {
      kind: node.test === null ? 'switch-default' : 'switch-case',
      patch: 'insert-statement',
      patchOffset:
        firstStatement !== undefined ? firstStatement.start : node.end,
      locOffset: node.start,
    },
  });

  for (const statement of node.consequent) {
    walkNode(statement, steps);
  }
}

function walkCatchClause(node: CatchClause, steps: PatchStep[]): void {
  steps.push({
    step: 'probe',
    site: {
      kind: 'catch',
      patch: 'insert-statement',
      patchOffset: node.body.start + 1,
      locOffset: node.start,
    },
  });

  if (node.param !== null) {
    walkNode(node.param, steps);
  }
  walkNode(node.body, steps);
}

function collectBranchExpression(
  expression: Expression,
  kind: ExpressionBranchKind,
  steps: PatchStep[],
): void {
  steps.push({
    step: 'probe',
    site: {
      kind,
      patch: 'wrap-expression',
      patchOffset: expression.start,
      locOffset: expression.start,
    },
  });
  walkNode(expression, steps);
  steps.push({
    step: 'close-wrap',
    wrap: 'expression',
    offset: expression.end,
  });
}

function walkConditionalExpression(
  node: ConditionalExpression,
  steps: PatchStep[],
): void {
  walkNode(node.test, steps);
  collectBranchExpression(node.consequent, 'ternary-consequent', steps);
  collectBranchExpression(node.alternate, 'ternary-alternate', steps);
}

function walkLogicalExpression(
  node: LogicalExpression,
  steps: PatchStep[],
): void {
  walkNode(node.left, steps);
  collectBranchExpression(
    node.right,
    LOGICAL_BRANCH_KIND[node.operator],
    steps,
  );
}

function walkNode(node: unknown, steps: PatchStep[]): void {
  if (isIfStatement(node)) {
    walkIfStatement(node, steps);
    return;
  }
  if (isSwitchCase(node)) {
    walkSwitchCase(node, steps);
    return;
  }
  if (isCatchClause(node)) {
    walkCatchClause(node, steps);
    return;
  }
  if (isConditionalExpression(node)) {
    walkConditionalExpression(node, steps);
    return;
  }
  if (isLogicalExpression(node)) {
    walkLogicalExpression(node, steps);
    return;
  }

  if (!isAstNode(node)) {
    return;
  }

  const keys = visitorKeys[node.type];
  if (keys === undefined) {
    return;
  }

  for (const key of keys) {
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        walkNode(item, steps);
      }
    } else {
      walkNode(child, steps);
    }
  }
}

function findRuntimeImportOffset(program: Program): number {
  let insertAt = program.hashbang?.end ?? 0;
  for (const statement of program.body) {
    if (
      statement.type === 'ExpressionStatement' &&
      statement.directive !== null
    ) {
      insertAt = statement.end;
    } else {
      break;
    }
  }
  return insertAt;
}

function collectPatchSteps(program: Program): PatchStep[] {
  const steps: PatchStep[] = [];
  walkNode(program, steps);
  return steps;
}

const CLOSE_WRAP_TEXT = {
  statement: ' }',
  expression: ')',
} as const;

function applyBranchPatch(
  magicString: MagicString,
  site: BranchSite,
  probeId: number,
): void {
  const probeCall = `__cp(${String(probeId)})`;
  switch (site.patch) {
    case 'insert-statement':
      magicString.appendLeft(site.patchOffset, ` ${probeCall}; `);
      return;
    case 'wrap-statement':
      magicString.appendLeft(site.patchOffset, `{ ${probeCall}; `);
      return;
    case 'append-implicit-else':
      magicString.appendLeft(site.patchOffset, ` else { ${probeCall}; }`);
      return;
    case 'wrap-expression':
      magicString.appendLeft(site.patchOffset, `(${probeCall}, `);
      return;
  }
}

function applyPatches(
  code: string,
  filePath: string,
  steps: readonly PatchStep[],
  startProbeId: number,
  runtimeImport: string | false,
  runtimeImportOffset: number,
): InstrumentOutput {
  const lineStarts = buildLineStarts(code);
  const magicString = new MagicString(code);
  const probes: Probe[] = [];
  let nextProbeId = startProbeId;

  for (const step of steps) {
    if (step.step === 'close-wrap') {
      magicString.appendLeft(step.offset, CLOSE_WRAP_TEXT[step.wrap]);
      continue;
    }

    const probeId = nextProbeId;
    nextProbeId += 1;
    const { line, column } = offsetToLocation(lineStarts, step.site.locOffset);
    probes.push({
      probeId,
      kind: step.site.kind,
      filePath,
      line,
      column,
    });
    applyBranchPatch(magicString, step.site, probeId);
  }

  if (runtimeImport !== false) {
    const importDeclaration = `import { __cp } from ${JSON.stringify(runtimeImport)};`;
    if (runtimeImportOffset === 0) {
      magicString.prepend(`${importDeclaration}\n`);
    } else {
      magicString.appendLeft(runtimeImportOffset, `\n${importDeclaration}`);
    }
  }

  const rawMap = magicString.generateMap({
    hires: 'boundary',
    source: filePath,
    includeContent: false,
  });

  return {
    code: magicString.toString(),
    map: {
      version: rawMap.version,
      sources: rawMap.sources,
      names: rawMap.names,
      mappings: rawMap.mappings,
    },
    probes,
  };
}

function validateOptions(
  startProbeId: number,
  runtimeImport: string | false,
): void {
  if (!Number.isSafeInteger(startProbeId) || startProbeId < 0) {
    throw new RangeError(
      `startProbeId must be a non-negative safe integer, received ${String(startProbeId)}`,
    );
  }
  if (typeof runtimeImport === 'string' && runtimeImport.trim().length === 0) {
    throw new RangeError('runtimeImport must be a non-empty module specifier');
  }
}

/**
 * Instruments control-flow branches in JavaScript, TypeScript, or JSX source
 * with `__cp(probeId)` calls and generates a v3 source map.
 *
 * Returns `{ ok: false, reason: 'parse-error', errors }` on invalid syntax,
 * returns the original source untouched when no branches are present, and
 * throws `RangeError` if `options` are invalid.
 */
export function instrument(
  code: string,
  filePath: string,
  options?: InstrumentOptions,
): InstrumentResult {
  const startProbeId = options?.startProbeId ?? 0;
  const runtimeImport = options?.runtimeImport ?? DEFAULT_RUNTIME_IMPORT;
  validateOptions(startProbeId, runtimeImport);

  const parsed = parseSync(filePath, code);
  if (parsed.errors.length > 0) {
    return {
      ok: false,
      reason: 'parse-error',
      errors: toParseErrors(parsed.errors, code),
    };
  }

  const steps = collectPatchSteps(parsed.program);
  if (steps.length === 0) {
    return {
      ok: true,
      value: {
        code,
        map: {
          version: 3,
          sources: [filePath],
          names: [],
          mappings: '',
        },
        probes: [],
      },
    };
  }

  return {
    ok: true,
    value: applyPatches(
      code,
      filePath,
      steps,
      startProbeId,
      runtimeImport,
      findRuntimeImportOffset(parsed.program),
    ),
  };
}
