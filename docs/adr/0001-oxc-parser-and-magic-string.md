# Parse with `oxc-parser` and patch source text with `magic-string`

`coldpath` instruments TypeScript, JavaScript, and JSX files during build time in Node and CI bundlers. We parse source files into standard ESTree ASTs using `oxc-parser` solely to locate control-flow spans, and inject probes directly into the original source string with `magic-string` so untouched formatting and exact VLQ source maps are preserved at native Rust parsing speeds.

## Considered Options

- **Full Babel pipeline (`@babel/core` + `@babel/generator`)**: Rejected because regenerating the entire file from a mutated AST alters original formatting, pulls in a heavy dependency tree, and produces coarser source maps.
- **`@babel/parser` + `magic-string`**: Pure JavaScript (runs in browsers without WebAssembly), but ~15x slower on large builds and emits Babel's proprietary AST shape instead of standard ESTree. If a browser-only playground ever needs client-side parsing, `oxc-parser`'s WebAssembly binding covers that case without slowing down Node builds.
