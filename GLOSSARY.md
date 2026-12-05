# Coldpath

Production branch-coverage and dead-code radar for TypeScript and JavaScript.

## Language

**Branch**:
A distinct control-flow path through source code whose execution can diverge at runtime, including implicit fallthrough paths such as an omitted `else`.
_Avoid_: Path, block, line

**Probe**:
An instrumentation point placed on a **Branch** that reports whether execution entered that **Branch**.
_Avoid_: Counter, marker, tombstone

**Cold Branch**:
A **Branch** whose **Probe** recorded zero executions across an observation window.
_Avoid_: Dead code, unused branch

**Warm Branch**:
A **Branch** whose **Probe** recorded at least one execution across an observation window.
_Avoid_: Live branch, hot path

**Branch Hash**:
The deterministic structural identity of a **Branch** that persists across commits and line-number shifts as long as its scope and condition remain unchanged.
_Avoid_: Fingerprint, branch ID

**Manifest**:
The build-time catalog mapping each **Probe** in a build to its source location and **Branch Hash**.
_Avoid_: Coverage map, symbol table
