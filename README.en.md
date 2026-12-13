<div align="center">

# dsh-db-plugin

English | [中文](https://github.com/cloudmusing/dsh-db-plugin/blob/main/README.md)

**Connect to databases, write SQL, read results and inspect execution plans inside DSH — as smooth as SSMS or Navicat, and AI works with you in the same workspace.**

[![Release](https://img.shields.io/github/v/release/cloudmusing/dsh-db-plugin?label=release)](https://github.com/cloudmusing/dsh-db-plugin/releases)
[![npm](https://img.shields.io/npm/v/dsh-db-plugin?label=npm)](https://www.npmjs.com/package/dsh-db-plugin)
[![License](https://img.shields.io/github/license/cloudmusing/dsh-db-plugin)](https://github.com/cloudmusing/dsh-db-plugin/blob/main/LICENSE)

12 engine entries: SQL Server / Azure SQL / MySQL / MariaDB / TiDB / OceanBase ·
PostgreSQL / KingbaseES · SQLite · ClickHouse · Oracle · Trino

[Install](#install-into-dsh) · [Screenshots](#screenshots) · [AI collaboration](#ai-and-workbench-collaboration) · [What it does](#what-it-does) · [Features](#features-v03) · [Security](#security-model) · [Contributing](#contributing)

</div>

## What it is

A **database client** plugin for **DeepSeek Harness (DSH)**.

After installing, a "Database" panel appears in the DSH left sidebar, where everyday SQL work happens:

1. **Connect**: create a connection to any of 12 databases; passwords are encrypted and stored on
   your machine by the host — the browser never keeps plaintext.
2. **Browse**: expand server → database → tables / views / stored procedures → columns; right-click
   for "Top 1000 rows" or "Generate CREATE / DROP".
3. **Write SQL**: a multi-tab editor with dialect highlighting, completion for tables, columns and
   JOIN conditions, plus linting and formatting.
4. **Read results**: an Excel-like grid with selection, copy, filter, sort, and CSV / Excel export.
5. **Inspect performance**: open "Execution Plan" to see the costliest operator, actual vs estimated
   rows, and missing-index suggestions.

The same capabilities are exposed to AI: let the model in DSH query data, inspect schemas and analyze
slow SQL. **AI is not a side channel with its own database connection** — it uses the same
connections, the same tabs and the same results as you; the difference is only the input method: you
click, it calls tools. **But by default it can touch nothing** — you grant access per connection,
every write needs approval, and every operation is audited.

## Screenshots

> Captured against a built-in SQLite demo database (orders / products / customers); no real customer data.

### New connection

![New connection](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/connect.png)

Fields switch with the database type: SQLite just needs a file, server engines need a host and
credentials; the AI access level can be chosen right here (denied by default).

### Object tree

![Object tree](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/object-tree.png)

Connection → database → tables / views / stored procedures → columns, with PK and identity badges;
right-click for "Top 1000 rows" or generated CREATE / DROP.

### Catalog-aware completion

![Catalog-aware completion](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/completion.png)

Typing `SELECT * FROM ord` suggests the real table `orders` (labelled "main · table") alongside
keywords — candidates come from the live catalog, not a static word list.

### Result grid

![Result grid](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/results.png)

Results appear under "Results / Messages" tabs, with selection, copy and a bottom quick filter;
export CSV / Excel from the top right. The sample query returns 20 rows.

### Execution plan

![SQL Server estimated plan](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/sqlserver-plan.png)

SQL Server plans are interactive graphs: data flows right to left, nodes are labelled with relative
cost, and you can export the `.sqlplan` or switch to a tree view; actual plans also show actual vs
estimated rows and missing-index hints. (The example is a `sys.objects` catalog query — no business
data.)

![SQLite execution plan](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/plan.png)

Other engines use the EXPLAIN channel: SQLite / ClickHouse / Trino / Oracle show text trees, while
MySQL / PostgreSQL show interactive plan graphs.

### AI access grants

![AI access grants](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/ai-access.png)

AI tools are granted per connection profile and denied by default; switch read-only / read-write
here, and writes still require per-call approval.

## AI and workbench collaboration

This is what sets the plugin apart from a plain database client — and from tools that just give an AI
its own database connection: **humans and AI share one workspace instead of querying separately.**

### Scenario 1: diagnosing a slow query together

1. Select a statement in the editor and ask the AI "why is this slow?".
2. The AI calls `db_plan` for the actual / estimated plan, `db_schema` for the table structure, and
   `db_analyze` for a compile-only check.
3. It points out the bottleneck — full scan, actual rows off by 10x from the estimate, a missing
   index — and you verify it in the "Execution Plan" tab using the same plan before changing anything.

> The AI sees the same plan you see, not a conclusion from a separate black-box connection.

### Scenario 2: let AI change data, but you make the call

1. The AI drafts an `UPDATE` / `DELETE` and calls `db_execute`.
2. The system checks access first: read-only → rejected; read-write → an approval card shows the
   target connection and the full SQL.
3. Nothing runs until you approve; switching connections during approval voids it. Everything is
   audited (SQL hash only, never the text).

### Scenario 3: taking over an unfamiliar database

1. You ask "help me map the order-related tables in this database".
2. The AI uses `db_schema` / `db_metadata` to list tables, columns, foreign keys and procedures, then
   drafts a query.
3. It writes the SQL into a new tab (`db_new_tab` + `db_editor_write`) so you can keep editing it —
   completion, formatting and execution all still work.

> The AI hands you SQL you can keep editing, not a block of text you have to copy out of a chat.

### Scenario 4: results stay usable in the grid

1. The AI runs `db_query`; results appear in the result area (when "echo" is enabled in settings).
2. You filter, sort and export to Excel; later the AI can page through the same result via
   `db_result_read` to keep analyzing.

> Human and AI share one result snapshot instead of computing separately.

### Scenario 5: AI can't change things you aren't looking at

- Tools follow your active tab by default; operating on another tab is blocked once and requires
  explicit confirmation (`confirmTab`).
- As soon as you switch tabs, previous confirmations are voided, so the AI can't keep working on a tab
  you no longer care about.

### Compared with other approaches

| | Traditional DB client | AI-only database tools | This plugin |
|---|---|---|---|
| Full human UI (tree / editor / grid / plans) | ✅ | ❌ | ✅ |
| AI can query directly | ❌ | ✅ | ✅ (with a per-connection grant) |
| Human and AI share connections, tabs, results | ❌ | ❌ | ✅ |
| Human approval for writes | — | Depends | ✅ per call |
| Operation audit | Rare | Usually none | ✅ by default |

## What it does

| Your situation | What the plugin does |
|---|---|
| Just want a quick look at a table | Right-click "Top 1000 rows" in the object tree — no SQL needed |
| Can't remember table or column names | Completion while you type; even whole `JOIN … ON` conditions are suggested |
| Want to check a statement without running it | Click "Analyze" for a syntax / compile-only check |
| Need to send results to a colleague | Export CSV / Excel with the current filter; hundreds of thousands of rows won't crash DSH |
| A query is slow | Execution plan graph: cost heat map, actual vs estimated rows, missing-index hints |
| Want to revisit earlier results | Results stay per tab and remain browsable/exportable after disconnecting |
| Want AI to query for you | Grant "read-only" to a connection, then just ask in chat |
| Want AI to change data | Requires "read-write" grant, and every write still needs your approval |
| Don't want passwords in the browser | Passwords are decrypted only on the host side; browser storage keeps non-sensitive fields only |

## Supported engines (12 product entries)

SQL Server / Azure SQL / MySQL / MariaDB / TiDB / OceanBase (MySQL) / PostgreSQL /
KingbaseES (openGauss as a hidden alias) / SQLite / ClickHouse / Oracle / Trino.

- Drivers are dispatched by family (a single descriptor table in `src/shared/engines.js`); unknown
  engines fail closed.
- Execution plans: SQL Server uses an XML graph; MySQL/PostgreSQL use a docs graph (JSON/text →
  planir); SQLite/ClickHouse/Trino/Oracle use EXPLAIN text plans.
- Language services: full T-SQL (syntax-tree completion/lint/hover/parameter hints); unified
  completion + validation/formatting for the MySQL/PG families; highlighting, unified completion
  and EXPLAIN analysis validation for SQLite/ClickHouse/Oracle/Trino.
- Maturity: SQL Server/MySQL/PostgreSQL have real-database regression; the rest are marked
  experimental until real-database records exist.

## Layout

```
cordis.patch.yml      # bundle manifest (host plugin entry db-workbench)
src/shared/           # engine descriptor table shared by host/browser (engine → family → capabilities)
src/host/             # host side (Node): connections / driver catalog / catalog queries / plans / /api/db/* routes / db_* tools
src/client/           # browser side (React + CodeMirror 6): panel / object tree / editor / completion / results / plan views
lib/client.js         # build artifact (esbuild bundle in DSH browser module-loader format, committed)
lib/client.engine.js  # browser language-service chunk (dt-sql-parser / sql-formatter, loaded on demand)
scripts/build-client.mjs
```

- Host entry: `src/host/index.js` (ESM, a cordis plugin `{ name, inject, apply }`).
- Client entry: `src/client/entry.jsx` → build → `lib/client.js`
  (`window.__ModuleLoader__.load({ id, factory })` format; `react` and `@deepseek-ai/*` are
  platform externals).

## Development

```sh
pnpm install --store-dir ./.pnpm-store-local   # the machine-wide store is broken; always use the project-local store
node scripts/build-client.mjs                  # rebuild lib/client.js
```

## Install into DSH

This plugin is a DSH bundle and requires a DSH host (developed and verified against 0.2.2-rc.5).

### Let an AI install it

Send this to an agent that can operate this machine:

> Install the latest version of https://github.com/cloudmusing/dsh-db-plugin into my running DSH. First read the repository's README "Install into DSH" section and AGENTS.md, then pick one of the documented installation methods (prefer the Release TGZ); if an older version is already installed, upgrade in place and keep existing settings. When done, tell me the installed version and the profile it was installed into; I will restart DSH myself.

### Way 1: In-session install (recommended)

In a DSH session, use the `plugin_manager` tool with the Release TGZ as target:

```text
install_bundle  target: https://github.com/cloudmusing/dsh-db-plugin/releases/latest/download/dsh-db-plugin.tgz
```

### Way 2: npm registry

The plugin is published to npm ([dsh-db-plugin](https://www.npmjs.com/package/dsh-db-plugin)). Install it by package name in a DSH session: `dsh-db-plugin` for the latest version, `dsh-db-plugin@0.3.3` to pin one:

```text
install_bundle  target: dsh-db-plugin
```

### Way 3: Plugin market

1. Open DSH "Plugins → Discover → Add index source" (if Discover is missing, first enable
   "Custom plugin index" under "Plugins → Experimental plugins").
2. Paste the index URL, save, then find "Multi-database SQL Workbench" in the list and install:

```text
https://cloudmusing.github.io/dsh-db-plugin/index.json
```

3. The confirmation dialog shows the source as the Git repository `cloudmusing/dsh-db-plugin` at a
   pinned commit; verify it before confirming.

### Way 4: Local source (development)

Clone the repository and use the absolute path to the repository directory as target:

```text
install_bundle  target: <absolute path to this repository>
```

After enabling, a "Database" panel appears in the left sidebar.

## Getting started

1. Open the "Database" panel → New connection → pick an engine and fill in server / credentials
   (for SQLite, just choose a file).
2. Expand the object tree, double-click a table for the top rows, or right-click "New query".
3. Start typing — completion pops up; run the whole script or a selection and results appear below.
4. Switch to the "Execution Plan" tab to inspect performance; to let AI use the connection, grant it
   under **Settings → AI Access**.

## Features (v0.3)

- Connection dialog: 12 engine entries show/hide fields from the descriptor table — SQLite file
  path + read-only toggle, Oracle service name/SID + schema, Trino catalog + schema, per-engine
  port/SSL/encryption defaults; connection profiles are stored locally and passwords are encrypted
  by the host into `~/.dsh-db-plugin/secrets.enc`; browser storage no longer keeps plaintext (old
  profiles' plaintext passwords migrate automatically after the host updates).
- Object tree on the left: server → database (schema for Oracle) → tables/views/stored
  procedures/functions → columns (PK/IDENTITY badges); context menu: new query / top 1000 rows /
  generate CREATE/DROP / copy connection string; double-click inserts into the editor.
- Multi-tab SQL editor: dialect highlighting (T-SQL/MySQL/PG/SQLite/Oracle/Trino…), dirty marker,
  Ctrl+S save/open .sql files on the host machine; context menu = copy / paste / select all
  (Ctrl+A) / format code / reference selected code into the session.
- Catalog-aware completion: keywords/multi-word phrases/objects/columns (alias-aware, built-in sys
  and INFORMATION_SCHEMA lists, PK first)
  - JOIN … ON join conditions (ported from LegacySQL SqlJoinPlanner): whole-term conditions by
    in-scope table pairs — foreign keys (composite keys joined with AND, child table first, hover
    shows column type and ON DELETE/UPDATE), same-name column pairing (FK priority,
    de-duplicated); `ON t.` member position omits the already-typed left qualifier; `ON … AND/OR`
    continuation keeps suggesting.
- Execution (whole script or selection) → result grid + messages + elapsed time
  - **SQL Server executes in GO batches** (vscode-mssql / SSMS behavior): GO is a client-side
    batch separator the server does not understand, so the host splits by `GO` (including `GO n`
    and trailing comments; GO inside `'…'`/`"…"` strings, `[…]` bracket names, and line/block
    comments is not a separator), then runs each batch through **execSqlBatch**, sharing one
    connection and one run (results of the same runId are merged): module DDL as the first
    statement of a batch (no Msg 111), `SET QUOTED_IDENTIFIER / ANSI_NULLS …` truly applies to
    later batches, `#temp` tables are visible across batches; stops at the first error, and error
    line numbers are mapped back into document lines using the batch's start line. "Analyze" and
    `db_analyze` use the same batch-wise PARSEONLY/NOEXEC behavior. (Execution plans are still
    captured per single batch; scripts containing GO prompt you to select one batch.)
  - Grid interaction (modeled on LegacySQL SqlResultGrid): row hover; click/drag/Shift contiguous
    cell selection; row-number column selects whole rows; corner button or Ctrl+A selects all;
    right-click / Ctrl+C copies (TAB columns + CRLF rows, optional column headers, NULL as empty).
  - Export (CSV / XLSX): when a filter is active (bottom quick filter or column filter), only
    filtered rows are exported — inline results are filtered in the browser, while large host-side
    results push the same filter down for streaming row selection; the dialog and the export
    receipt both count filtered rows.
  - **Tiered result residency (host memory decoupled from total rows)**: small results are
    returned in full; medium results (whole batch ≤256MB and ≤500k rows per set) stay in host
    memory; only beyond that is everything spilled to `~/.dsh-db-plugin/spill/` (JSONL + row-offset
    index, 2GB disk budget). Regardless of tier, responses to the browser are page-capped
    (≤5000 rows/8MB per set), and the grid pages on demand via `/api/db/result-page` (memory-
    resident results incur zero disk cost); before filtering/sorting, the full result is loaded in
    the background, and large CSVs are streamed from the host — response size is decoupled from
    result size (the earlier buffered mode had once pushed the host into OOM with three full copies
    of a 378k-row × multi-column result). `db_result_read` also reads the full result page by
    page. Result lifetime is decoupled from the connection (SSMS behavior): disconnecting keeps
    results browsable/exportable; they are cleaned up when the tab closes or on that tab's next
    execution (spill directory + registry; plugin start/stop and DSH restart sweep everything).
- Execution plans: non-mssql families use the EXPLAIN channel — interactive plan graphs for
  MySQL/PG, text trees for SQLite/ClickHouse/Trino/Oracle (shown as a sibling "Execution Plan"
  tab); the "Analyze" button and `db_analyze` share the non-executing validation channel.
- Estimated/actual plan graph (SQL Server, vscode-mssql behavior): horizontal operator tree (root
  on the left, data flowing right to left), cost-share heat, edge thickness by row count, actual
  vs estimated rows with deviation hints, runtime counts, full node properties, missing-index
  suggestions, multi-statement switching, zoom; the actual plan is shown alongside result sets
  returned by the same batch in the "Execution Plan" tab.
- AI model tools: `db_query` (read-only gate; SQL Server additionally allows #temp-table /
  @table-variable workspace scripts), `db_schema`, `db_metadata` (search/details/native CREATE
  definition), `db_analyze` (syntax / syntax+compile check, no execution), `db_result_read`
  paginated results, `db_metadata_read` paginated large definitions, `db_plan` estimated/actual
  plan text trees, `db_execute` execution (read-write SQL needs write authorization + approval;
  read-only / temp-worktable batches pass through with read-only authorization), and workbench
  read/write via `db_get_state` / `db_new_tab` / `db_editor_read` / `db_editor_write`. Data-plane
  tools have no access by default and must be authorized per connection profile (see next section).
- **AI follows the user's active tab**: a tool's `tab` defaults to the active tab (recommended);
  the model only passes a tab explicitly when the user names one. Every tab-scoped tool result ends
  with a `[tab]` context line — the tab this call hit vs the user's current active tab (including
  "the user switched here 12 seconds ago") — so the model notices tab switches. `db_query` /
  `db_execute` / `db_plan` / `db_editor_write` explicitly targeting a non-active tab are first
  blocked (`tab check failed`, nothing happens) and must be retried with
  `confirmTab: "<tab>@<active tab>"`; confirmation is remembered per "session × tool" (as long as
  the user does not switch tabs again, later calls of the same tool against that tab do not need
  the token; read results' context line then says "confirmed background tab"; a read-only query's
  confirmation does not allow writes), and it is invalidated and re-blocked as soon as the user
  switches tabs; the approval card also notes the target is a background tab. Read-scoped tools
  (`db_get_state` / `db_editor_read` / `db_schema` / `db_metadata` / `db_result_read` /
  `db_analyze`) are not blocked, only flagged with ⚠.
- **Large-definition artifacts**: `db_metadata` returns the definition body directly when it is
  ≤32KB UTF-8; otherwise it atomically writes it to `~/.dsh-db-plugin/metadata/` and returns an
  opaque `artifactId`, byte size, SHA-256, and a `db_metadata_read` pagination hint. Pagination
  uses 16KB UTF-8 safe blocks; limits are 16MB per artifact, 64MB/10 per tab, 128MB/200 globally,
  TTL 2 hours. Artifacts keep the original profile's authorization, remain readable after
  disconnect, and are cleaned up when the tab closes or the plugin unloads.

## Security model

- **Credential vault**: passwords are encrypted with AES-256-GCM in
  `~/.dsh-db-plugin/secrets.enc`, with the key in `secrets.key`, readable only by the local user;
  passwords are only decrypted on the host side, and browser localStorage no longer keeps
  plaintext. A saved password is bound to the connection target fingerprint (engine/server/port/
  auth method/user/connection string; Oracle additionally includes service/SID and connectType);
  after the target changes the old password is no longer used (fail closed).
- **Profile-level authorization (deny by default)**: AI tools are granted read-only / read-write
  per "connection profile × target fingerprint", persisting across DSH sessions; new profiles are
  denied by default and are managed under Settings → AI Access or in the connection dialog.
  Changing the server/account/auth method invalidates the authorization automatically. `db_execute`
  and `db_plan(mode=actual)` still require per-call human approval even with read-write
  authorization (native approval card; without an agent it falls back to the panel approval card,
  and 300s without a decision counts as denial). Switching connections during approval voids it.
  Read-only queries and #temp-table / @table-variable workspace scripts count as read-only batches
  and can run through `db_execute` directly with read-only authorization, without approval.
- **Analyze never executes**: `db_analyze` needs only read-only authorization, does not trigger
  write approval, and does not change result snapshots. For SQL Server it sends PARSEONLY/NOEXEC
  settings, the user script, and the reset as three batches, and rejects `SET PARSEONLY/NOEXEC`
  inside the script; when enabling protection fails, the user script is not sent.
  MySQL/PostgreSQL run EXPLAIN per statement with session-level lexical settings and reject MySQL
  executable comments, avoiding wrapping only the first statement and letting the rest run
  unprotected. Non-SQL-Server engines have no pure syntax mode, so they uniformly report the actual
  compile-check mode.
- **#temp tables / @table variables are not writes**: SQL Server `#` / `##` temp tables and `@`
  table variables are session-scoped worktables (in tempdb); with read-only authorization,
  `CREATE TABLE #t`, INSERT/UPDATE/DELETE, `CREATE INDEX … ON #t`, and `DROP TABLE #t` can run
  through `db_query` / the panel's read-only channel; SET NOCOUNT, DECLARE, IF/ELSE, WHILE, PRINT
  are also allowed to organize multi-statement, multi-result scripts (`db_query` returns only the
  first result set). Targets that are not `#` tables / `@` table variables — `SELECT INTO`
  permanent tables, `OUTPUT … INTO` permanent tables, EXEC/dynamic SQL, cursors, transactions,
  etc. — are still rejected: the temp-workspace exemption never leaks into permanent tables.
- **Audit**: AI data-plane operations are appended to `~/.dsh-db-plugin/audit.jsonl` (rotated at
  5MB), recording only the SQL SHA-256, byte size, and fixed metadata — never SQL text, passwords,
  connection strings, search terms, definition bodies, defaults, comments, or artifact paths.
  Metadata reads discard results when the audit log is not writable; write operations fail closed
  the same way. Recent records are visible under Settings → Audit Log.
- **Result isolation**: result snapshots and metadata artifacts carry the identity of the profile
  that produced them; `db_result_read` / `db_metadata_read` authorize against that original
  identity — after switching connections you cannot read another profile's results;
  `db_new_tab(connect=true)` requires read-only authorization for the source profile.
- **Boundaries**: full editor text (`db_get_state` / `db_editor_read`) is not authorization-gated
  (the AI needs context to draft SQL); do not paste long-lived credentials there. Local
  `/api/db/*` trusts pages already authenticated by the host; the security boundary applies to the
  AI tool surface.

## Completion engine architecture (syntax-tree channel)

> The differential-testing pipeline is described in
> [scripts/difftest/README.md](https://github.com/cloudmusing/dsh-db-plugin/blob/main/scripts/difftest/README.md).

Completion uses **two competing channels with score-based selection** (semantics modeled on
LegacySQL SqlScopeAnalyzer's Score):

- **Channel A (primary)**: a purpose-built structured T-SQL Lezer grammar
  (`src/client/grammar/tsql.grammar`, ~180 lines of skeleton syntax — building only the structures
  completion consumes: Statement/SelectStmt/FromClause/NamedTable/CteDef/DerivedTable/UnionTail…,
  with all expressions sunk). Each completion parses synchronously **per batch** (split on GO/;/
  blank lines; measured ~2ms for a 5KB batch) and produces true hierarchical frame scopes:
  SelectStmt nested frame chains, UNION counterparts isolated via UnionTail, CTE (explicit
  columns/output columns, aliases first) and derived tables with their own columns, TVF dual
  forms, orphan targets of INSERT/UPDATE/DELETE, UPDATE…FROM two tables. Case-insensitive keyword
  matching uses `@external specialize` in `keywords.js` (canShift-gated — context keywords).
  Incomplete input (trailing dot/half-typed/nested) keeps structural nodes alive; errors are
  localized as ⚠ without losing the tree.
- **Channel B (fallback)**: the original regex/rescan implementation (aliasMap/keywordgate/
  classify) is kept as-is; both channels run on every keypress, and the higher
  `Score = errorFree4 + inFrame2 + min(distinctTables,3)` wins — A yields only when it fails or is
  barren ("never break completion").
- Highlighting and completion are decoupled: the editor still uses the official
  `sql({dialect: MSSQL})` highlighting (unchanged); the custom grammar only serves completion.

Engineering notes:

- Grammar artifacts are committed: `tsql-parser.js/.terms.js` are generated by
  `node_modules/.bin/lezer-generator`; the build regenerates them and does a **byte comparison**
  (drift fails and asks you to regenerate, preventing a generator version from silently changing
  the tree).
- Coordinate contract: all treescope functions take and return intra-batch coordinates;
  ±batchStart at the complete.js seam.
- Two switches: `TREE_CLASSIFY_ENABLED` / `TREE_SCOPE_ENABLED` at the top of `complete.js`
  (recognition layer / scope layer can be disabled independently; disabling reverts to main
  behavior).
- Tests: `node scripts/test-treescope.mjs` — 41 syntax scenarios, scope goldens (UNION isolation/
  CTE/derived table/frame chains/orphans/batch boundaries), member positions, gate vs Channel B
  equivalence (H group), score selection, performance budget (10/50-unit batches), end-to-end
  integration simulation (stub catalog).
- Known limits: MERGE falls back to OtherStmt (not structured); `TOP (n) WITH TIES` is locally ⚠;
  cross-database table db segments are captured but columns are not traversed (columns are fetched
  from the current database).

## Roadmap

- Plan-graph interaction improvements (zoom-to-fit, parallel-thread details, plan XML export)
- Full completion-engine port (usage-frequency RankBoost, snippet Tab stops)
- Ghost suggestions (LLM word-by-word acceptance), parameter hints, hover details, lint
- Per-tab connection-string editor, host-side tabs.json persistence, execution history

## Troubleshooting

- **Database connection fails: `createRequire.resolve.paths is not a function or its return value is not iterable`**
  readable-stream (a transitive dependency of mssql → tedious) references built-in modules with
  old-style slash names such as `require('process/')` and `require('string_decoder/')`; the DSH
  host's CJS hook (dsh-hmr) does not allow such names, and after entering dsh-app-boot's package
  relocation routing, `require.resolve.paths()` returns null for built-in module names, crashing
  the route without a fallback. Since v0.3.1 the SQL Server driver rewrites both occurrences in
  place to the equivalent `node:` prefix before the first `require('mssql')`
  (`src/host/patch-readable-stream.js`: idempotent, writes a temp file then renames to break the
  pnpm store hard link, logs failures only), with no manual script needed;
  `src/host/drivers/mssql/connection.js` still loads mssql via `createRequire`, bypassing the same
  crash for third-party bare package names in the host's ESM resolution hook. (0.3.0 used a
  postinstall running `scripts/patch-readable-stream.mjs`, but the files whitelist excludes
  scripts/, so tarball installs inevitably hit MODULE_NOT_FOUND — that approach was abandoned.)

- **Desktop app fails to start: `desktop welcome: Web authentication failed`**
  The host issues a `dsh-auth-<sha256(host:port)>` cookie on a new random port at every start; old
  cookies expire after about 30 days and are never overwritten; after about 70 accumulate, the
  `Cookie` request header exceeds Node http's default 16KB limit (the host returns 431), and
  Electron treats any non-2xx as authentication failure, so the app cannot start. Fully quit
  DeepSeek Harness and run `node scripts/clear-auth-cookies.mjs` to clean up (the script backs up
  the cookie database first); a proper fix requires the upstream to stop deriving cookie names
  from the port, or to clean old cookies before startup.

## Keywords

sql workbench · database client · dsh plugin · sql server · mysql · postgresql · sqlite ·
clickhouse · oracle · trino · execution plan · database tools · ai database query

## Contributing

Issues and pull requests are welcome; see
[CONTRIBUTING.md](https://github.com/cloudmusing/dsh-db-plugin/blob/main/CONTRIBUTING.md) for the
workflow and code discipline. Key points:

- This repository is a DSH plugin; `@deepseek-ai/*` are platform externals, and running it fully
  requires the DSH platform host.
- After changing `src/client/**`, rebuild the artifact and commit `lib/client.js`
  (`node scripts/build-client.mjs`).
- Do not paste real connection strings, passwords, or customer data in issues/PRs.

## License

[MIT](https://github.com/cloudmusing/dsh-db-plugin/blob/main/LICENSE).
