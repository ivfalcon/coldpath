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
A **Branch** whose **Probe** recorded zero executions across an **Observation Window**. Marked _provisional_ (`immature`) until observed for at least 7 days, then _never ran_ (`mature`).
_Avoid_: Dead code, unused branch

**Warm Branch**:
A **Branch** whose **Probe** recorded at least one execution across an **Observation Window**.
_Avoid_: Live branch, hot path

**Observation Window**:
The trailing time span over which **Flush** hits are evaluated to classify each **Branch** as a **Cold Branch** or **Warm Branch**.
_Avoid_: Retention period, lookback, time range

**Branch Hash**:
The deterministic structural identity of a **Branch** that persists across commits and line-number shifts as long as its scope and condition remain unchanged.
_Avoid_: Fingerprint, branch ID

**Manifest**:
The build-time catalog mapping each **Probe** in a build to its source location and **Branch Hash**.
_Avoid_: Coverage map, symbol table

**Build ID**:
The identifier that ties a runtime **Flush** to the exact **Manifest** produced by that build.
_Avoid_: Release ID, bundle hash

**Flush**:
A snapshot of **Probe** hits emitted by the runtime for a **Build ID** when a lifecycle signal or manual trigger fires.
_Avoid_: Beacon, event, ping

**Transport**:
The delivery mechanism that sends a **Flush** out of the application to a **Collector** or existing telemetry pipeline.
_Avoid_: Sender, uploader, client

**Collector**:
The server and persistent store that ingests **Manifest**s and **Flush**es, aggregates **Branch** execution history across builds by **Branch Hash**, and serves the web viewer.
_Avoid_: Backend, aggregator, dashboard server

**Tenant**:
An optional customer or organization label attached to a **Flush** to attribute **Warm Branch** hits to specific consumers.
_Avoid_: Account, client, workspace
