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
  type SwitchStatement,
} from 'oxc-parser';

import {
  createBranchHasher,
  TRANSPARENT_WRAPPER_TYPES,
  type BranchHasher,
} from './branch-hash.ts';

const IF_BRANCH_KINDS = ['if-consequent', 'if-alternate'] as const;
type IfBranchKind = (typeof IF_BRANCH_KINDS)[number];

const STATEMENT_INSERT_KINDS = [
  ...IF_BRANCH_KINDS,
  'switch-case',
  'switch-default',
  'catch',
] as const;
type StatementInsertKind = (typeof STATEMENT_INSERT_KINDS)[number];

const EXPRESSION_BRANCH_KINDS = [
  'ternary-consequent',
  'ternary-alternate',
  'logical-and',
  'logical-or',
  'logical-nullish',
] as const;
type ExpressionBranchKind = (typeof EXPRESSION_BRANCH_KINDS)[number];

/** All supported control-flow Branch kinds emitted by `instrument()`. */
export const BRANCH_KINDS = [
  ...STATEMENT_INSERT_KINDS,
  'if-implicit-else',
  ...EXPRESSION_BRANCH_KINDS,
] as const;

export type BranchKind = (typeof BRANCH_KINDS)[number];

/** Metadata for a single instrumented branch point. */
export interface Probe {
  readonly probeId: number;
  /** Deterministic 16-character lowercase hex Branch Hash. */
  readonly branchHash: string;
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
      readonly branchHash: string;
      readonly patch: 'insert-statement';
      readonly patchOffset: number;
      readonly locOffset: number;
    }
  | {
      readonly kind: IfBranchKind;
      readonly branchHash: string;
      readonly patch: 'wrap-statement';
      readonly patchOffset: number;
      readonly locOffset: number;
    }
  | {
      readonly kind: 'if-implicit-else';
      readonly branchHash: string;
      readonly patch: 'append-implicit-else';
      readonly patchOffset: number;
      readonly locOffset: number;
    }
  | {
      readonly kind: ExpressionBranchKind;
      readonly branchHash: string;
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

interface WalkContext {
  readonly steps: PatchStep[];
  readonly hasher: BranchHasher;
  readonly scopeStack: string[];
}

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

function isSwitchStatement(value: unknown): value is SwitchStatement {
  return isAstNode(value) && value.type === 'SwitchStatement';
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
  condition: Expression,
  ctx: WalkContext,
): void {
  const isBlock = statement.type === 'BlockStatement';
  const branchHash = ctx.hasher.nextHash(ctx.scopeStack, kind, condition);
  const site: BranchSite = isBlock
    ? {
        kind,
        branchHash,
        patch: 'insert-statement',
        patchOffset: statement.start + 1,
        locOffset: statement.start,
      }
    : {
        kind,
        branchHash,
        patch: 'wrap-statement',
        patchOffset: statement.start,
        locOffset: statement.start,
      };

  ctx.steps.push({ step: 'probe', site });
  walkNode(statement, ctx);
  if (!isBlock) {
    // Emit closing brace in post-order so nested braceless ifs sharing the same
    // end offset close their inner implicit-else before the outer block closes.
    ctx.steps.push({
      step: 'close-wrap',
      wrap: 'statement',
      offset: statement.end,
    });
  }
}

function walkIfStatement(node: IfStatement, ctx: WalkContext): void {
  walkNode(node.test, ctx);
  collectBranchStatement(node.consequent, 'if-consequent', node.test, ctx);

  if (node.alternate === null) {
    ctx.steps.push({
      step: 'probe',
      site: {
        kind: 'if-implicit-else',
        branchHash: ctx.hasher.nextHash(
          ctx.scopeStack,
          'if-implicit-else',
          node.test,
        ),
        patch: 'append-implicit-else',
        patchOffset: node.consequent.end,
        locOffset: node.start,
      },
    });
    return;
  }

  if (node.alternate.type === 'IfStatement') {
    walkIfStatement(node.alternate, ctx);
    return;
  }

  collectBranchStatement(node.alternate, 'if-alternate', node.test, ctx);
}

function walkSwitchCase(
  node: SwitchCase,
  discriminant: Expression,
  ctx: WalkContext,
): void {
  if (node.test !== null) {
    walkNode(node.test, ctx);
  }

  const kind = node.test === null ? 'switch-default' : 'switch-case';
  const firstStatement = node.consequent[0];
  ctx.steps.push({
    step: 'probe',
    site: {
      kind,
      branchHash: ctx.hasher.nextHash(ctx.scopeStack, kind, [
        discriminant,
        node.test,
      ]),
      patch: 'insert-statement',
      patchOffset:
        firstStatement !== undefined ? firstStatement.start : node.end,
      locOffset: node.start,
    },
  });

  for (const statement of node.consequent) {
    walkNode(statement, ctx);
  }
}

function walkSwitchStatement(node: SwitchStatement, ctx: WalkContext): void {
  walkNode(node.discriminant, ctx);
  for (const switchCase of node.cases) {
    walkSwitchCase(switchCase, node.discriminant, ctx);
  }
}

function walkCatchClause(node: CatchClause, ctx: WalkContext): void {
  ctx.steps.push({
    step: 'probe',
    site: {
      kind: 'catch',
      branchHash: ctx.hasher.nextHash(ctx.scopeStack, 'catch', null),
      patch: 'insert-statement',
      patchOffset: node.body.start + 1,
      locOffset: node.start,
    },
  });

  if (node.param !== null) {
    walkNode(node.param, ctx);
  }
  walkNode(node.body, ctx);
}

function collectBranchExpression(
  expression: Expression,
  kind: ExpressionBranchKind,
  condition: Expression,
  ctx: WalkContext,
): void {
  ctx.steps.push({
    step: 'probe',
    site: {
      kind,
      branchHash: ctx.hasher.nextHash(ctx.scopeStack, kind, condition),
      patch: 'wrap-expression',
      patchOffset: expression.start,
      locOffset: expression.start,
    },
  });
  walkNode(expression, ctx);
  ctx.steps.push({
    step: 'close-wrap',
    wrap: 'expression',
    offset: expression.end,
  });
}

function walkConditionalExpression(
  node: ConditionalExpression,
  ctx: WalkContext,
): void {
  walkNode(node.test, ctx);
  collectBranchExpression(
    node.consequent,
    'ternary-consequent',
    node.test,
    ctx,
  );
  collectBranchExpression(node.alternate, 'ternary-alternate', node.test, ctx);
}

function walkLogicalExpression(
  node: LogicalExpression,
  ctx: WalkContext,
): void {
  walkNode(node.left, ctx);
  collectBranchExpression(
    node.right,
    LOGICAL_BRANCH_KIND[node.operator],
    node.left,
    ctx,
  );
}

const SCOPE_NODE_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ClassDeclaration',
  'ClassExpression',
]);

function readIdentifierName(node: unknown): string | undefined {
  if (
    isAstNode(node) &&
    node.type === 'Identifier' &&
    typeof node['name'] === 'string'
  ) {
    return node['name'];
  }
  return undefined;
}

function formatKeyName(key: unknown, computed: boolean): string {
  if (computed) {
    return '<computed>';
  }
  const ident = readIdentifierName(key);
  if (ident !== undefined) {
    return ident;
  }
  if (
    isAstNode(key) &&
    key.type === 'PrivateIdentifier' &&
    typeof key['name'] === 'string'
  ) {
    return `#${key['name']}`;
  }
  if (isAstNode(key) && key.type === 'Literal') {
    const literalValue = key['value'];
    if (
      typeof literalValue === 'string' ||
      typeof literalValue === 'number' ||
      typeof literalValue === 'bigint' ||
      typeof literalValue === 'boolean'
    ) {
      return String(literalValue);
    }
  }
  return '<computed>';
}

function resolveMemberScopeName(node: AstNode): string {
  const computed = node['computed'] === true;
  const baseName = formatKeyName(node['key'], computed);
  const kind = node['kind'];
  const kindPrefix = kind === 'get' || kind === 'set' ? `${kind}:` : '';
  const staticPrefix = node['static'] === true ? 'static:' : '';
  return `${staticPrefix}${kindPrefix}${baseName}`;
}

function walkChildren(
  node: AstNode,
  ctx: WalkContext,
  namedChildKey?: string,
  inferredScopeName?: string,
): void {
  const keys = visitorKeys[node.type];
  if (keys === undefined) {
    return;
  }

  for (const key of keys) {
    const childScopeName =
      key === namedChildKey ? inferredScopeName : undefined;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        walkNode(item, ctx, childScopeName);
      }
    } else {
      walkNode(child, ctx, childScopeName);
    }
  }
}

function walkNode(
  node: unknown,
  ctx: WalkContext,
  inferredScopeName?: string,
): void {
  if (isIfStatement(node)) {
    walkIfStatement(node, ctx);
    return;
  }
  if (isSwitchStatement(node)) {
    walkSwitchStatement(node, ctx);
    return;
  }
  if (isCatchClause(node)) {
    walkCatchClause(node, ctx);
    return;
  }
  if (isConditionalExpression(node)) {
    walkConditionalExpression(node, ctx);
    return;
  }
  if (isLogicalExpression(node)) {
    walkLogicalExpression(node, ctx);
    return;
  }

  if (!isAstNode(node)) {
    return;
  }

  if (SCOPE_NODE_TYPES.has(node.type)) {
    const scopeName =
      readIdentifierName(node['id']) ?? inferredScopeName ?? '<anonymous>';
    ctx.scopeStack.push(scopeName);
    walkChildren(node, ctx);
    ctx.scopeStack.pop();
    return;
  }

  if (TRANSPARENT_WRAPPER_TYPES.has(node.type)) {
    walkChildren(node, ctx, 'expression', inferredScopeName);
    return;
  }

  if (node.type === 'VariableDeclarator') {
    walkChildren(node, ctx, 'init', readIdentifierName(node['id']));
    return;
  }

  if (
    node.type === 'MethodDefinition' ||
    node.type === 'PropertyDefinition' ||
    node.type === 'Property'
  ) {
    walkChildren(node, ctx, 'value', resolveMemberScopeName(node));
    return;
  }

  if (node.type === 'ExportDefaultDeclaration') {
    walkChildren(node, ctx, 'declaration', 'default');
    return;
  }

  walkChildren(node, ctx);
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

function collectPatchSteps(program: Program, filePath: string): PatchStep[] {
  const ctx: WalkContext = {
    steps: [],
    hasher: createBranchHasher(filePath),
    scopeStack: [],
  };
  walkNode(program, ctx);
  return ctx.steps;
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
      branchHash: step.site.branchHash,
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

  const steps = collectPatchSteps(parsed.program, filePath);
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
