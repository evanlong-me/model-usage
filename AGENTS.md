# Model Usage

Zero-config CLI for analyzing AI model usage & costs across all local TUI tools — pi, Claude Code, Codex, Antigravity CLI, OpenCode, Grok CLI, and more.

## Project Structure

```
├── src/
│   ├── cli.ts               # CLI entry point (Commander setup)
│   ├── display.ts            # Output formatting (tables, models, projects)
│   ├── usage.ts              # Read usage data (auto-detect all sources)
│   ├── aggregator.ts         # Aggregate messages by project/date
│   ├── filters.ts            # Time and project filtering
│   ├── sorter.ts             # Sorting by cost/time/tokens/project
│   ├── pricing.ts            # Fetch model pricing from LiteLLM
│   ├── project-detector.ts   # Auto-detect current project
│   ├── update-checker.ts     # Check for npm updates
│   ├── github-prompt.ts      # GitHub star prompt
│   ├── source-selector.ts    # Interactive TUI source picker
│   ├── util.ts               # Shared utilities (path, fetch)
│   ├── types.ts              # TypeScript type definitions
│   ├── cli-table3.d.ts       # Type declarations for cli-table3
│   └── sources/              # Auto-discovered source adapters (file or directory)
│       ├── index.ts          # Auto-discovery (single-file & folder/index.ts)
│       ├── common.ts         # Shared utilities for all sources
│       ├── pi.ts             # pi sessions
│       ├── claude.ts         # Claude Code sessions
│       ├── codex/            # Codex CLI sessions (index, parser, tokens)
│       ├── antigravity/      # Antigravity CLI / App / IDE / ACP (index, parser, proto, models, usage)
│       ├── opencode/         # OpenCode sessions (index, payload, sqlite-store, legacy-store)
│       └── grok/             # Grok Build / Grok CLI sessions (index, tokens, build-store, sqlite-store)
├── test/                     # TypeScript Node test runner suite (compiled to dist-test/)
│   ├── helpers/              # Shared env, fs, and protobuf fixture helpers
│   ├── sources/              # Per-source and auto-discovery tests
│   └── pricing.test.ts       # Model pricing matching tests
├── dist/                     # Compiled output (gitignored, published to npm)
├── dist-test/                # Compiled test output (gitignored, never published)
├── tsconfig.json
├── tsconfig.test.json
└── package.json
```

## Key Commands

```bash
# Default (interactive source selection if TTY, else all sources)
mu                     # Show all usage for auto-detected project
mu -a                  # Show all projects (skip auto-detection)

# Source selection
mu -s pi,opencode      # Only query specific TUI tools (long form: --sources)
mu --sources all          # Query all sources (skip selection)
mu                        # Interactive checkbox UI to pick sources

# Filtering
mu -t 7d               # Last 7 days (rolling, relative to "now"); also 30min, 2h, 1m, 1y
mu -t today            # Calendar keywords: today, yesterday, thisweek, lastweek,
                       # thismonth, lastmonth, thisyear, lastyear (week starts Monday;
                       # hyphenated aliases like this-week work too)
mu -t 10-12            # Month range this year; oct-dec or 2026-1-2026-12 also work
mu -t 2026-12-28       # A single date — that whole calendar day
mu -p <project>        # Filter by project (partial match: "model", "obix")
mu -m <model>          # Filter by model (partial match: "sonnet", "gpt-6", "gemini-4")

# Sorting
mu -k cost -o desc     # Sort by cost descending
mu -k time -o asc      # Sort by time ascending (default)

# View modes
mu -d                  # Detailed view (individual messages)
mu -b                  # Aggregate by date only (combines all projects)

# Lists
mu -P                  # List projects
mu -M                  # List models with pricing

# Combined
mu -m sonnet -t 7d     # Last 7 days, sonnet models only
mu -m haiku -p myproject --by-date  # Per-day, haiku only, specific project
```

## Supported TUI Tools (auto-detected)

| Tool | Data Source | Format |
|------|------------|--------|
| pi | `~/.pi/agent/sessions/` (`$PI_CODING_AGENT_DIR`, `$PI_CODING_AGENT_SESSION_DIR`) | JSONL |
| Claude Code | `~/.claude/projects/` (`$CLAUDE_CONFIG_DIR`, `$CLAUDE_CONFIG_DIRS`) | JSONL |
| Codex CLI | `~/.codex/sessions/`, `~/.codex/archived_sessions/`, `~/.codex/history.jsonl` (`$CODEX_HOME`) | JSONL / ZST |
| Antigravity CLI | `~/.gemini/antigravity-cli/conversations/` (+ App/IDE/ACP, `$ANTIGRAVITY_DATA_DIR`) | SQLite + Protobuf |
| OpenCode | `~/.local/share/opencode/opencode*.db` (`$OPENCODE_DATA_DIR`) + legacy `storage/` | SQLite (v1/v2) / JSON |
| Grok CLI | `~/.grok/agent-host/sessions/`, `~/.grok/sessions/`, `~/.grok/grok.db` (`$GROK_HOME`) | JSON / JSONL / SQLite |

## Adding a New Source

Create either a single file (`src/sources/newtool.ts`) or a directory entry (`src/sources/newtool/index.ts` with submodules alongside it) with named exports:

```ts
export const name = 'newtool';

export function isAvailable(): boolean {
  // sync check if data exists
}

export async function readSessions(): Promise<UsageResult> {
  // return { messages, totals }
}

export async function getProjects(): Promise<ProjectsResult> {
  // return { projects, messageCount }
}
```

Use shared utilities from `./common.ts` (or `../common.ts` from a directory adapter):

```ts
import {
  createMessage, buildUsageResult, buildProjectsResult,
  openReadOnlySqlite, sqliteTableExists, getSqliteTableColumns,
  collectFiles, listFilesSync, dedupePaths, safeNumber, safeCost,
  hasAnyTokens, isDirectory,
} from './common';
```

Keep every source and test file `<= 500` lines. No other files need changes — auto-discovery picks it up automatically.

## Development

```bash
npm install            # Install dependencies
npm run build          # Clean dist/ and compile TypeScript → dist/
npm run typecheck      # Build + strict unused-symbol checks on src/ and test/
npm test               # Build + compile test/ → dist-test/ + run node:test suite
npm run clean          # Remove dist/ and dist-test/
node dist/cli.js       # Run locally

# Or compile + run in one step:
npx tsc && node dist/cli.js
```

## Release Process

Releases are triggered by pushing a `v*` tag. The Agent decides the version bump.

### Version bump rules

Analyze the changes since the last tag and pick the appropriate bump:

| Bump | When to use |
|------|------------|
| **major** | Breaking CLI changes, removed options, renamed flags, dropped Node version support |
| **minor** | New feature, new source adapter, new CLI flag, significant internal refactor |
| **patch** | Bug fixes, dependency bumps, docs-only changes, minor perf improvements |

**Tie-breaking**: when in doubt, prefer the LOWER bump. A new source adapter is minor, not major. A TypeScript migration with zero CLI changes is minor (not major — users see no difference).

### Release steps (Agent executes)

```bash
# 1. Review changes, decide bump type
# 2. Bump version (creates commit + tag)
npm version <major|minor|patch>

# 3. Push code + tag → CI publishes to npm
git push --follow-tags
```

CI triggers on `v*` tags: upgrades npm to 11 (required for OIDC provenance),
runs `npm ci`, then `npm publish --provenance` (which triggers `prepublishOnly`
→ `npm run build` → `tsc`). It then renames the package to
`@evanlong-me/model-usage` and publishes the same version to GitHub Packages
(so the repo sidebar shows the package), restoring `package.json` afterwards.
GitHub Release is created automatically.

### Post-release

- Verify `npm view model-usage version` matches
- CI also creates a GitHub Release automatically

## Pricing

Model pricing is fetched dynamically from LiteLLM's pricing data. Sources with pre-computed costs (pi, OpenCode, Grok) use those directly; others (Claude Code, Codex, Antigravity CLI) calculate via LiteLLM.

## Project Memory

- The codebase is fully migrated to TypeScript 7 with `erasableSyntaxOnly` enabled (no enums, namespaces, or parameter properties). SQLite connections (antigravity/opencode/grok) are managed with the TS `using` keyword.
- When adding a new source adapter, keep the feature descriptions and supported-tools lists in README.md, AGENTS.md, `src/usage.ts`, CONTRIBUTING.md, `.github/ISSUE_TEMPLATE/bug_report.yml`, and GitHub repository metadata (description & topics via `gh repo edit`) in sync.
- package.json deliberately has no `main` field (CLI-only tool), and `files` is limited to `["dist"]` so devDependencies don't get packed into the npm tarball.
- Do not add `@types/chalk` — chalk 4 ships its own types.
- CI pins npm to 11 because npm 12 is engine-incompatible with Node 22.17.0; don't "fix" this by upgrading npm.
- All tests are TypeScript under `test/` and compiled separately via `tsconfig.test.json` into gitignored `dist-test/` so they type-check strictly and run on all Node >= 22 versions without polluting `dist/`.
- Keep every file under `src/` and `test/` at or below 500 lines; split large source adapters into `src/sources/<tool>/index.ts` plus cohesive submodules.
