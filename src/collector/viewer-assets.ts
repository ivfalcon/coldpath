import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const VIEWER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <title>coldpath: Production Branch Radar</title>
  <link rel="stylesheet" href="/viewer.css">
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to source code</a>

  <header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true"></span>
      <h1 class="brand-title">coldpath</h1>
    </div>

    <div class="topbar-controls" role="group" aria-label="Report filters">
      <label class="control-field">
        <span class="control-label">Window</span>
        <select id="filter-window" name="window">
          <option value="all">All time</option>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
          <option value="90d">Last 90 days</option>
        </select>
      </label>

      <label class="control-field">
        <span class="control-label">Tenant</span>
        <select id="filter-tenant" name="tenant">
          <option value="">All tenants</option>
        </select>
      </label>

      <label class="control-field">
        <span class="control-label">Build</span>
        <select id="filter-build" name="build">
          <option value="">Latest build</option>
        </select>
      </label>

      <button type="button" id="sign-out-btn" class="btn-secondary" hidden>Clear API key</button>
    </div>
  </header>

  <div class="legend-bar" id="legend-bar" role="region" aria-label="Branch state legend and filters">
    <div class="legend-group" role="group" aria-label="Filter branches by state">
      <span class="legend-title">Show:</span>
      <button type="button" class="legend-chip legend-chip--mature" data-legend-filter="mature" aria-pressed="true">
        <span class="state-glyph" aria-hidden="true"><span class="glyph-mature"></span></span>
        <span>Never ran</span>
        <span class="legend-count tabular-nums" id="legend-count-mature">0</span>
      </button>
      <button type="button" class="legend-chip legend-chip--provisional" data-legend-filter="provisional" aria-pressed="true">
        <span class="state-glyph" aria-hidden="true"><span class="glyph-provisional"></span></span>
        <span>Provisional</span>
        <span class="legend-count tabular-nums" id="legend-count-provisional">0</span>
      </button>
      <button type="button" class="legend-chip legend-chip--warm" data-legend-filter="warm" aria-pressed="true">
        <span class="state-glyph" aria-hidden="true"><span class="glyph-warm">&#x2713;</span></span>
        <span>Ran</span>
        <span class="legend-count tabular-nums" id="legend-count-warm">0</span>
      </button>
    </div>

    <button type="button" class="help-trigger" id="help-btn" aria-expanded="false" aria-controls="help-popover">
      <span class="help-badge" aria-hidden="true">?</span>
      <span>How this works</span>
    </button>
  </div>

  <div class="workspace">
    <aside class="sidebar" aria-label="Instrumented files">
      <div class="sidebar-controls">
        <div class="search-wrap">
          <label class="sr-only" for="file-search">Filter files</label>
          <input id="file-search" type="search" placeholder="Filter files" autocomplete="off" spellcheck="false">
          <kbd class="search-shortcut" aria-hidden="true">/</kbd>
        </div>
        <div class="sidebar-filter-row">
          <label class="checkbox-label">
            <input id="filter-only-cold" type="checkbox" checked>
            <span>Only files with unused branches</span>
          </label>
          <span class="file-count tabular-nums" id="file-count"></span>
        </div>
      </div>

      <div id="file-list-container" class="file-list-container"></div>
    </aside>

    <main id="main-content" class="main-pane" tabindex="-1">
      <div id="coverage-banner-slot"></div>
      <div id="file-header" class="file-header"></div>
      <div id="triage-drawer" class="triage-drawer" hidden></div>
      <div id="file-body" class="editor-scroll"></div>
    </main>
  </div>

  <div
    class="hover-card"
    id="hover-card"
    role="dialog"
    aria-modal="false"
    aria-labelledby="hover-card-title"
    aria-hidden="true"
  >
    <div class="hover-card-header">
      <h2 class="hover-card-title" id="hover-card-title">Line details</h2>
      <div class="hover-card-actions">
        <button type="button" class="btn-subtle" id="hover-expand-btn">Expand inline</button>
        <button type="button" class="btn-subtle" id="hover-close-btn" aria-label="Close preview">Esc</button>
      </div>
    </div>
    <div class="hover-card-body" id="hover-card-body"></div>
    <div class="hover-card-footer">
      <span>Click line or press Enter to expand inline</span>
      <span class="tabular-nums" id="hover-card-window">all time</span>
    </div>
  </div>

  <div class="help-popover" id="help-popover" role="dialog" aria-labelledby="help-popover-title" hidden>
    <div class="help-popover-head">
      <h2 id="help-popover-title">Reading coldpath results</h2>
      <button type="button" class="btn-subtle" id="help-close-btn" aria-label="Close help">Esc</button>
    </div>
    <ul>
      <li><strong>Branch:</strong> a runtime path in your code, such as an <code>if</code> body, its skipped <code>false</code> path, a <code>switch</code> case, or the right side of <code>||</code>.</li>
      <li><strong>Window:</strong> every branch is classified from real production traffic collected in the selected observation window.</li>
      <li><strong>7-day confidence:</strong> a branch with zero hits needs at least 7 days of observation before it is marked <strong>Never ran</strong>. Younger branches are marked <strong>Provisional</strong> so rare paths are not deleted too early.</li>
      <li><strong>Mixed lines:</strong> a counter like <code>1/2</code> in the gutter means 1 of 2 branches on that line never ran. Hover to preview or click to expand inline without covering code.</li>
    </ul>
  </div>

  <div id="live-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>

  <footer class="statusbar">
    <div class="key-hints" aria-label="Keyboard shortcuts">
      <span class="key-hint"><kbd>n</kbd> / <kbd>p</kbd> next or previous unused</span>
      <span class="key-hint"><kbd>Enter</kbd> expand line inline</span>
      <span class="key-hint"><kbd>/</kbd> filter files</span>
      <span class="key-hint"><kbd>Esc</kbd> close</span>
    </div>
  </footer>

  <dialog id="auth-dialog" class="auth-dialog" aria-labelledby="auth-dialog-title">
    <form id="auth-form" method="dialog" class="auth-form">
      <h2 id="auth-dialog-title">Collector API Key Required</h2>
      <p class="auth-desc">
        This Collector is protected by an API key. Enter your key to load branch reports for this browser tab.
      </p>
      <label class="auth-label" for="auth-api-key">API Key</label>
      <input id="auth-api-key" name="apiKey" type="password" autocomplete="current-password" required>
      <p id="auth-error" class="auth-error" role="alert" hidden></p>
      <div class="auth-actions">
        <button type="submit" class="btn-primary">Unlock Viewer</button>
      </div>
    </form>
  </dialog>

  <script type="module" src="/viewer.js"></script>
</body>
</html>
`;

export const VIEWER_CSS = `:root {
  color-scheme: dark light;

  /* Core surfaces (dark default) */
  --bg-canvas: #12151b;
  --bg-surface: #191d26;
  --bg-elevated: #212734;
  --bg-hover: #262e3d;
  --bg-code-gutter: #151922;

  /* Borders (>=3:1 for interactive borders) */
  --border-hairline: #2a3140;
  --border-strong: #62708a;

  /* Text (WCAG AA >=4.5:1) */
  --text-primary: #eef2f7;
  --text-secondary: #b8c2d2;
  --text-muted: #939fb4;

  /* Okabe-Ito colorblind-safe 3-state palette */
  /* 1. Never ran (Cold mature, >=7d observed) */
  --cold-mature: #f58231;
  --cold-mature-text: #ffb37a;
  --cold-mature-bg: rgba(245, 130, 49, 0.14);
  --cold-mature-wash: rgba(245, 130, 49, 0.06);

  /* 2. Provisional (Cold immature, <7d observed) */
  --cold-provisional: #d9a45b;
  --cold-provisional-text: #ebd0a0;
  --cold-provisional-bg: rgba(217, 164, 91, 0.12);
  --cold-provisional-wash: rgba(217, 164, 91, 0.05);

  /* 3. Ran (Warm, quiet) */
  --warm-stroke: #7a879e;
  --warm-text: #a5b1c5;
  --warm-bg: rgba(147, 159, 180, 0.10);

  /* Focus ring (Okabe-Ito sky blue) */
  --focus-ring: #7cc4fa;
  --active-wash: rgba(124, 196, 250, 0.11);
  --active-border: rgba(124, 196, 250, 0.40);
  --error-text: #fca5a5;

  --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
  --font-mono: "SF Mono", ui-monospace, "JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace;
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-lg: 10px;
}

@media (prefers-color-scheme: light) {
  :root {
    --bg-canvas: #f6f8fa;
    --bg-surface: #ffffff;
    --bg-elevated: #ffffff;
    --bg-hover: #eef2f6;
    --bg-code-gutter: #f8fafc;

    --border-hairline: #d8dee6;
    --border-strong: #64748b;

    --text-primary: #0f172a;
    --text-secondary: #334155;
    --text-muted: #526072;

    --cold-mature: #c2410c;
    --cold-mature-text: #9a3412;
    --cold-mature-bg: rgba(194, 65, 12, 0.10);
    --cold-mature-wash: rgba(194, 65, 12, 0.06);

    --cold-provisional: #9a6700;
    --cold-provisional-text: #7c4a03;
    --cold-provisional-bg: rgba(154, 103, 0, 0.10);
    --cold-provisional-wash: rgba(154, 103, 0, 0.05);

    --warm-stroke: #64748b;
    --warm-text: #475569;
    --warm-bg: rgba(100, 116, 139, 0.08);

    --focus-ring: #0369a1;
    --active-wash: rgba(3, 105, 161, 0.08);
    --active-border: rgba(3, 105, 161, 0.35);
    --error-text: #b91c1c;
  }
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  height: 100%;
  background-color: var(--bg-canvas);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

body {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  overflow: hidden;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.tabular-nums {
  font-variant-numeric: tabular-nums;
}

:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.skip-link {
  position: absolute;
  left: -9999px;
  top: 8px;
  padding: 8px 14px;
  background: var(--focus-ring);
  color: #0e131b;
  font-weight: 600;
  border-radius: var(--radius-sm);
  text-decoration: none;
  z-index: 200;
}

.skip-link:focus {
  left: 8px;
}

/* Topbar */
.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 9px 16px;
  background-color: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
  flex-shrink: 0;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.brand-mark {
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 3px;
  background: var(--cold-mature);
  border: 2px solid var(--cold-mature-text);
  flex-shrink: 0;
}

.brand-title {
  margin: 0;
  font-weight: 700;
  font-size: 15px;
  letter-spacing: -0.015em;
  color: var(--text-primary);
}

.topbar-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.control-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
}

.control-label {
  color: var(--text-muted);
  font-weight: 500;
}

select,
input[type="search"],
input[type="password"] {
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background-color: var(--bg-canvas);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
}

select:hover,
input[type="search"]:hover {
  border-color: var(--text-muted);
}

/* Buttons */
.btn-primary,
.btn-secondary,
.btn-subtle,
.nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: var(--radius-sm);
  font-family: inherit;
  font-weight: 500;
  cursor: pointer;
}

.btn-primary {
  min-height: 34px;
  padding: 6px 14px;
  border: 1px solid var(--cold-mature);
  background: var(--cold-mature);
  color: #0e131b;
  font-size: 13px;
  font-weight: 600;
}

.btn-secondary,
.nav-btn {
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-size: 12.5px;
}

.btn-secondary:hover,
.nav-btn:hover {
  background: var(--bg-hover);
}

.nav-btn.is-active {
  border-color: var(--focus-ring);
  background: var(--active-wash);
}

.nav-count {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--cold-mature-bg);
  color: var(--cold-mature-text);
  font-size: 11px;
  font-weight: 600;
}

.btn-subtle {
  min-height: 24px;
  padding: 2px 8px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
}

.btn-subtle:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

kbd {
  display: inline-block;
  padding: 1px 5px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.3;
}

/* Fixed compact legend-as-filter bar */
.legend-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 7px 16px;
  background-color: var(--bg-canvas);
  border-bottom: 1px solid var(--border-hairline);
  flex-shrink: 0;
}

.legend-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.legend-title {
  font-size: 12px;
  color: var(--text-muted);
  margin-right: 4px;
}

.legend-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 28px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.legend-chip:hover {
  background: var(--bg-hover);
}

.legend-chip[aria-pressed="true"].legend-chip--mature {
  border-color: var(--cold-mature);
  background: var(--cold-mature-bg);
  color: var(--cold-mature-text);
}

.legend-chip[aria-pressed="true"].legend-chip--provisional {
  border: 1px dashed var(--cold-provisional);
  background: var(--cold-provisional-bg);
  color: var(--cold-provisional-text);
}

.legend-chip[aria-pressed="true"].legend-chip--warm {
  border-color: var(--warm-stroke);
  background: var(--warm-bg);
  color: var(--text-primary);
}

.legend-chip[aria-pressed="false"] {
  opacity: 0.48;
  border-color: var(--border-hairline);
  background: transparent;
  color: var(--text-muted);
}

.legend-count {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.16);
  color: inherit;
}

/* Consistent 3-state glyphs (survive grayscale) */
.state-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}

.glyph-mature {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background-color: var(--cold-mature);
  display: inline-block;
}

.glyph-provisional {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  border: 1.5px dashed var(--cold-provisional);
  background: transparent;
  display: inline-block;
}

.glyph-warm {
  color: var(--warm-text);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

.help-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.help-trigger:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.help-badge {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1px solid var(--text-muted);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

/* 7-segment confidence meter (Proposal E improvement) */
.confidence-meter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.confidence-ticks {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.confidence-seg {
  display: inline-block;
  width: 6px;
  height: 10px;
  border-radius: 1.5px;
}

.confidence-meter--mature .confidence-seg.is-filled {
  background: var(--cold-mature);
}

.confidence-meter--provisional .confidence-seg.is-filled {
  background: var(--cold-provisional);
}

.confidence-seg.is-empty {
  border: 1px dashed var(--border-strong);
  background: transparent;
}

.confidence-value {
  font-weight: 600;
  color: var(--text-primary);
}

/* Workspace split */
.workspace {
  display: grid;
  grid-template-columns: 276px minmax(0, 1fr);
  flex: 1 1 auto;
  min-height: 0;
}

@media (max-width: 820px) {
  body {
    overflow: auto;
  }
  .workspace {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* Sidebar */
.sidebar {
  display: flex;
  flex-direction: column;
  background-color: var(--bg-surface);
  border-right: 1px solid var(--border-hairline);
  min-height: 0;
}

.sidebar-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--border-hairline);
}

.search-wrap {
  position: relative;
}

.search-wrap input[type="search"] {
  width: 100%;
  padding-right: 32px;
}

.search-shortcut {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
}

.sidebar-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.file-count {
  color: var(--text-muted);
}

.file-list-container {
  overflow-y: auto;
  flex: 1 1 auto;
}

.file-list {
  list-style: none;
  margin: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.file-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  font-family: inherit;
}

.file-item:hover {
  background: var(--bg-hover);
}

.file-item.is-selected {
  background: var(--bg-elevated);
  border-color: var(--border-strong);
}

.file-item-path {
  font-family: var(--font-mono);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
}

.file-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px;
  border-radius: 999px;
  font-weight: 500;
}

.file-pill--mature {
  background: var(--cold-mature-bg);
  color: var(--cold-mature-text);
  border: 1px solid var(--cold-mature);
}

.file-pill--provisional {
  background: var(--cold-provisional-bg);
  color: var(--cold-provisional-text);
  border: 1px dashed var(--cold-provisional);
}

.file-pill--warm {
  color: var(--text-muted);
  padding-left: 0;
}

/* Main editor pane */
.main-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background-color: var(--bg-canvas);
}

/* Actionable provisional banner */
.provisional-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 16px;
  background: var(--cold-provisional-bg);
  border-bottom: 1px dashed var(--cold-provisional);
  color: var(--cold-provisional-text);
  font-size: 13px;
  flex-shrink: 0;
}

.provisional-banner-main {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

/* File header */
.file-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 10px 16px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
  flex-shrink: 0;
}

.file-header:empty {
  display: none;
}

.file-header-left {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px 14px;
}

.file-heading {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.file-summary-text {
  font-size: 13px;
  color: var(--text-secondary);
}

.file-header-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

/* Collapsible Triage Queue drawer (Proposal C improvement) */
.triage-drawer {
  max-height: 240px;
  overflow-y: auto;
  background: var(--bg-canvas);
  border-bottom: 1px solid var(--border-strong);
  padding: 10px 16px 12px;
  flex-shrink: 0;
}

.triage-drawer[hidden] {
  display: none;
}

.triage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.triage-header-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}

.triage-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.triage-subtitle {
  font-size: 12px;
  color: var(--text-muted);
}

.triage-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.triage-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
}

.triage-item:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.triage-item.is-active {
  border-color: var(--focus-ring);
  background: var(--active-wash);
}

.triage-item-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.triage-loc {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.triage-mixed {
  font-size: 11.5px;
  color: var(--text-muted);
}

.triage-sentence {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.triage-snippet {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.triage-empty {
  padding: 8px 0;
  font-size: 13px;
  color: var(--text-muted);
}

.triage-empty p {
  margin: 0;
}

/* Scrollable editor body */
.editor-scroll {
  flex: 1 1 auto;
  overflow: auto;
  min-height: 0;
  padding-bottom: 48px;
}

.all-warm-notice,
.filter-empty-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 16px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
  font-size: 13px;
  color: var(--text-secondary);
}

.all-warm-notice {
  justify-content: flex-start;
}

.code-table {
  width: 100%;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.7;
  background: var(--bg-surface);
}

.code-line {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  align-items: stretch;
  position: relative;
}

.code-line.is-mature {
  background: var(--cold-mature-wash);
}

.code-line.is-provisional {
  background: var(--cold-provisional-wash);
}

.code-line.is-active {
  background: var(--active-wash);
  box-shadow: inset 0 1px 0 var(--active-border), inset 0 -1px 0 var(--active-border);
}

.code-line.is-dimmed .gutter-stripe,
.code-line.is-dimmed .gutter-trigger,
.code-line.is-dimmed .inline-marker {
  opacity: 0.22;
}

/* IDE Gutter */
.gutter {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding: 0 10px 0 8px;
  background: var(--bg-code-gutter);
  border-right: 1px solid var(--border-hairline);
  user-select: none;
  position: relative;
}

.line-num {
  font-size: 12px;
  color: var(--text-muted);
  min-width: 26px;
  text-align: right;
}

.gutter-slot {
  width: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
}

.gutter-stripe {
  position: absolute;
  right: -1px;
  top: 1px;
  bottom: 1px;
  width: 4px;
  border-radius: 1px;
  pointer-events: none;
}

.gutter-stripe--mature {
  background: var(--cold-mature);
}

.gutter-stripe--provisional {
  background: repeating-linear-gradient(
    to bottom,
    var(--cold-provisional) 0px,
    var(--cold-provisional) 4px,
    transparent 4px,
    transparent 7px
  );
}

.gutter-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 28px;
  height: 20px;
  padding: 0 5px;
  border-radius: 4px;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.gutter-trigger--mature {
  background: var(--cold-mature-bg);
  color: var(--cold-mature-text);
  border: 1px solid var(--cold-mature);
}

.gutter-trigger--mature:hover,
.gutter-trigger--mature.is-open {
  background: rgba(245, 130, 49, 0.28);
}

.gutter-trigger--provisional {
  background: var(--cold-provisional-bg);
  color: var(--cold-provisional-text);
  border: 1px dashed var(--cold-provisional);
}

.gutter-trigger--provisional:hover,
.gutter-trigger--provisional.is-open {
  background: rgba(217, 164, 91, 0.24);
}

/* Warm lines stay silent until hovered or focused */
.gutter-trigger--warm {
  background: transparent;
  color: var(--text-muted);
  border: 1px solid transparent;
  opacity: 0;
}

.code-line:hover .gutter-trigger--warm,
.gutter-trigger--warm:focus-visible,
.gutter-trigger--warm.is-open {
  opacity: 1;
  border-color: var(--border-strong);
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* Code cell + exact-column markers */
.code-cell {
  padding: 0 16px;
  white-space: pre;
  overflow-x: visible;
}

.source-code {
  font-family: inherit;
}

.col-span--mature {
  text-decoration: underline solid var(--cold-mature) 2px;
  text-underline-offset: 4px;
}

.col-span--provisional {
  text-decoration: underline dashed var(--cold-provisional) 2px;
  text-underline-offset: 4px;
}

.inline-markers {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 12px;
  vertical-align: baseline;
  user-select: none;
}

.inline-marker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  vertical-align: baseline;
  margin: 0;
  padding: 0 7px;
  height: 19px;
  border-radius: 4px;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.inline-marker--mature {
  background: var(--cold-mature-bg);
  color: var(--cold-mature-text);
  border: 1px solid var(--cold-mature);
}

.inline-marker--mature:hover {
  background: rgba(245, 130, 49, 0.28);
}

.inline-marker--provisional {
  background: var(--cold-provisional-bg);
  color: var(--cold-provisional-text);
  border: 1px dashed var(--cold-provisional);
}

.inline-marker--provisional:hover {
  background: rgba(217, 164, 91, 0.24);
}

/* Inline pinned detail panel (Proposal E improvement: never occludes code) */
.pinned-subrow {
  padding: 10px 16px 12px 112px;
  background: var(--bg-canvas);
  border-top: 1px solid var(--border-hairline);
  border-bottom: 1px solid var(--border-strong);
  font-family: var(--font-sans);
}

.pinned-subrow-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.pinned-subrow-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

/* Shared branch detail entries (used in both hover card and inline panel) */
.branch-entry-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.branch-entry {
  padding: 8px 10px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.branch-entry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.state-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
}

.state-tag--mature {
  background: var(--cold-mature-bg);
  color: var(--cold-mature-text);
  border: 1px solid var(--cold-mature);
}

.state-tag--provisional {
  background: var(--cold-provisional-bg);
  color: var(--cold-provisional-text);
  border: 1px dashed var(--cold-provisional);
}

.state-tag--warm {
  background: var(--warm-bg);
  color: var(--text-secondary);
  border: 1px solid var(--warm-stroke);
}

.confidence-caption {
  font-size: 12px;
  color: var(--text-muted);
}

.branch-sentence {
  margin: 0;
  font-size: 13px;
  line-height: 1.48;
  color: var(--text-primary);
}

.tech-details {
  border-top: 1px solid var(--border-hairline);
  padding-top: 6px;
}

.tech-details summary {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  cursor: pointer;
  user-select: none;
}

.tech-details summary:hover {
  color: var(--text-primary);
}

.tech-grid {
  margin: 6px 0 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 3px 12px;
  font-size: 12px;
}

.tech-grid dt {
  color: var(--text-muted);
}

.tech-grid dd {
  margin: 0;
  font-family: var(--font-mono);
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

/* Floating hover preview card (WCAG 1.4.13, CSP-strict fixed position) */
.hover-card {
  position: fixed;
  right: 20px;
  bottom: 44px;
  z-index: 120;
  width: min(440px, calc(100vw - 32px));
  max-height: min(65vh, 460px);
  display: flex;
  flex-direction: column;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  box-shadow: 0 16px 38px rgba(0, 0, 0, 0.45);
  color: var(--text-primary);
  opacity: 0;
  transform: translateY(6px);
  pointer-events: none;
  transition: opacity 110ms ease, transform 110ms ease;
}

.hover-card.is-visible {
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
}

.hover-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-hairline);
}

.hover-card-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.hover-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.hover-card-body {
  padding: 10px 12px;
  overflow-y: auto;
}

.hover-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-top: 1px solid var(--border-hairline);
  font-size: 11.5px;
  color: var(--text-muted);
}

/* Help popover */
.help-popover {
  position: fixed;
  top: 96px;
  right: 16px;
  z-index: 150;
  width: min(400px, calc(100vw - 32px));
  padding: 14px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
  color: var(--text-primary);
}

.help-popover[hidden] {
  display: none;
}

.help-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.help-popover h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.help-popover ul {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.help-popover strong {
  color: var(--text-primary);
}

/* Unmapped branches (collapsed) */
.unmapped-wrap {
  margin: 16px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}

.unmapped-wrap summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  cursor: pointer;
  list-style: none;
  font-size: 13px;
  color: var(--text-secondary);
}

.unmapped-wrap summary::-webkit-details-marker {
  display: none;
}

.unmapped-summary-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  color: var(--text-primary);
}

.unmapped-chevron {
  display: inline-block;
  transition: transform 140ms ease;
  color: var(--text-muted);
}

.unmapped-wrap[open] .unmapped-chevron {
  transform: rotate(90deg);
}

.unmapped-body {
  padding: 0 14px 14px;
  border-top: 1px solid var(--border-hairline);
  font-size: 13px;
  color: var(--text-secondary);
}

.unmapped-explain {
  margin: 10px 0;
  color: var(--text-muted);
  font-size: 12.5px;
}

.unmapped-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.unmapped-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 10px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  font-size: 12.5px;
}

.unmapped-loc {
  font-family: var(--font-mono);
  color: var(--text-muted);
}

/* Fallback table (when source is unavailable on disk) */
.fallback-notice {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  font-size: 13px;
  color: var(--text-secondary);
}

.fallback-notice p {
  margin: 0;
}

.table-scroll {
  overflow-x: auto;
  padding: 12px 16px;
}

.fallback-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
}

.fallback-table th,
.fallback-table td {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--border-hairline);
}

.fallback-table th {
  background: var(--bg-code-gutter);
  font-weight: 600;
}

.sort-btn {
  background: none;
  border: none;
  padding: 0;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.kind-code {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.fallback-row--mature {
  background: var(--cold-mature-wash);
}

.fallback-row--provisional {
  background: var(--cold-provisional-wash);
}

/* Empty states */
.empty-state {
  margin: 32px auto;
  max-width: 480px;
  padding: 24px 28px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
}

.empty-state h2 {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
}

.empty-state p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13.5px;
}

.empty-hint {
  padding: 16px;
  color: var(--text-muted);
  font-size: 13px;
  margin: 0;
}

/* Fixed bottom keyboard bar */
.statusbar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 90;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 5px 16px;
  background: var(--bg-surface);
  border-top: 1px solid var(--border-hairline);
  font-size: 12px;
  color: var(--text-muted);
}

.key-hints {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.key-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* Auth modal dialog */
.auth-dialog {
  max-width: 420px;
  width: calc(100vw - 32px);
  padding: 20px 22px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  color: var(--text-primary);
}

.auth-dialog::backdrop {
  background: rgba(0, 0, 0, 0.62);
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.auth-form h2 {
  margin: 0;
  font-size: 16px;
}

.auth-desc {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.auth-label {
  font-size: 12.5px;
  font-weight: 600;
}

.auth-error {
  margin: 0;
  font-size: 12.5px;
  color: var(--error-text);
}

.auth-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 4px;
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
  }
}

@media (forced-colors: active) {
  .gutter-stripe--mature,
  .gutter-stripe--provisional,
  .glyph-mature {
    background: Highlight;
  }

  .state-tag,
  .file-pill,
  .gutter-trigger,
  .inline-marker,
  .legend-chip,
  .confidence-seg {
    border-color: ButtonText;
  }
}
`;

let cachedViewerScriptPromise: Promise<string> | undefined;

async function readViewerBundleFromDisk(): Promise<string> {
  const candidates = [
    new URL('./viewer.js', import.meta.url),
    new URL('../../dist/viewer.js', import.meta.url),
  ];

  for (const candidate of candidates) {
    try {
      return await readFile(fileURLToPath(candidate), 'utf8');
    } catch (error) {
      if (
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: unknown }).code === 'ENOENT'
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new Error(
    'Compiled viewer bundle (dist/viewer.js) not found. Run `pnpm build` first.',
  );
}

/**
 * Loads the compiled browser viewer script (`dist/viewer.js`), caching the
 * read promise across requests and clearing the cache if a read fails.
 */
export function loadViewerScript(): Promise<string> {
  if (cachedViewerScriptPromise === undefined) {
    cachedViewerScriptPromise = readViewerBundleFromDisk().catch(
      (error: unknown) => {
        cachedViewerScriptPromise = undefined;
        throw error;
      },
    );
  }
  return cachedViewerScriptPromise;
}
