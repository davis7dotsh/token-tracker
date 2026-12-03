# Token tracker

A TypeScript usage tracker for Claude Code, Codex, Pi, [Grok Build](https://github.com/xai-org/grok-build), Muse, Cursor, and Google Antigravity. Effect 4 powers the CLI, collection engine, HTTP/RPC transport, and SQLite persistence. The SvelteKit 3 dashboard and CLI share typed Effect RPC contracts. [Alchemy](https://alchemy.run) deploys the dashboard either as a self-hosted Bun service or to Cloudflare. Vite+ manages the development toolchain, linting, and formatting. Bun runs the server, tests, and standalone macOS/Linux/Windows CLI builds.

The dashboard can run as a self-hosted service, e.g. at [https://tracker.example.ts.net:10007](https://tracker.example.ts.net:10007) on a Tailscale network.

## Setup

Use [Vite+](https://viteplus.dev/guide/) with Node 24.21.0 or later and Bun 1.4.2 (selected by `packageManager`):

```sh
vp install --frozen-lockfile
bun run dev
```

Open http://localhost:5173. For the production dashboard:

```sh
bun run build
HOST=127.0.0.1 PORT=8787 bun run start
```

The dashboard at `/` is one view: headline totals against the previous period, a trend chart coloured by model, device, project, provider, or harness, a breakdown of all five, and sessions. Hover a time bucket to see every series; click one to select it and re-scope the breakdown to that bucket while the chart stays put. Click a breakdown row to filter by it, or open the filter palette with Ctrl/⌘ K. Sessions always cover the whole range.

The URL keeps the range, colour, filters, metric, selected bucket, and session page. Bookmarked `/usage` links redirect to the same view at `/`. Switch between today, seven, 30, and 90 days, and six months; today shows hourly buckets in the browser’s timezone, and 90 days and six months show Monday-aligned weeks. Export the filtered sessions as CSV or visit **Settings → Data** for source diagnostics.

The theme defaults to System, with persistent Light and Dark overrides. Initial loading, refreshes, empty results, and connection failures have separate states; existing results remain visible during refreshes.

## Deploy

Alchemy manages both targets from this repository. `alchemy.local.ts` runs the hub on your own machine; `alchemy.run.ts` hosts a passcode-protected dashboard on Cloudflare. Alchemy state lives in `.alchemy/` (local) or your Cloudflare account (cloud) and is never committed.

When upgrading an existing deployment, update the hub before its collectors. Releases that add a harness change every upgraded collector's sync payload, even on machines without logs for that harness, so all of an upgraded collector's syncs will fail and retry until the hub recognizes the new category; no records are lost. After a hub has stored records in a newer category, do not roll it back to a version that cannot read that category.

### Your own machine

```sh
bun run deploy:local
```

- Builds the dashboard, installs it with its production dependencies in `${XDG_DATA_HOME:-~/.local/share}/token-tracker-dashboard`, and runs it with a pinned Bun as a user service: `token-tracker-dashboard.service` on Linux (systemd) or `sh.davis.token-tracker-dashboard` on macOS (LaunchAgent). The deploy finishes once `/api/health` responds.
- Serves `http://127.0.0.1:8787` by default. Set `HOST`, `PORT`, and `ORIGIN` when deploying; `ORIGIN` is the public URL when a proxy such as Tailscale Serve terminates HTTPS. Data, configuration, download, and log directory overrides set at deploy time (`TOKEN_TRACKER_DATA_DIR`, `TOKEN_TRACKER_CONFIG_DIR`, `TOKEN_TRACKER_DOWNLOAD_DIR`, `CLAUDE_CONFIG_DIR`, …) are passed to the service.
- The hub collects this machine's logs directly and keeps usage, the pairing secret, and pricing in its private data directory, as described below.
- Rerun `bun run deploy:local` after pulling changes; it rebuilds and restarts only when sources changed. The installed copy is independent of the checkout, so switching branches or deleting a worktree does not affect the running service.
- `bun run destroy:local` stops and removes the service and the installed app. Usage data stays in the data directory.
- On Linux, enable lingering (`loginctl enable-linger`) so user services keep running after logout.
- To require dashboard login in local development or on an HTTPS self-hosted server, set `TOKEN_TRACKER_DASHBOARD_PASSCODE` before starting or deploying it. Without this variable, access remains private to your local network or tailnet.
- Other stages get separate services and install directories: `bun alchemy deploy --config alchemy.local.ts --stage test` installs `token-tracker-dashboard-test`.

### Cloudflare

```sh
bun alchemy profile edit --add Cloudflare   # once: OAuth or an API token, saved to ~/.alchemy
export TOKEN_TRACKER_PAIRING_SECRET="$(openssl rand -base64 32)"   # or put it in .env
read -rs 'TOKEN_TRACKER_DASHBOARD_PASSCODE?Dashboard passcode: '; export TOKEN_TRACKER_DASHBOARD_PASSCODE
bun run deploy:cloud
```

- Deploys the `prod` stage and prints the dashboard's `workers.dev` URL. The first deploy asks to create Alchemy's state store in your account.
- Two Workers: `Dashboard` serves SvelteKit and forwards `/rpc` and `/api/health` through a service binding to `Hub`, an Effect Worker with no public URL. `Hub` routes every request to one SQLite-backed Durable Object, the single writer for usage, devices, and pricing.
- `TOKEN_TRACKER_PAIRING_SECRET` (at least 16 characters) is read from your shell or `.env` at deploy time and bound as a Worker secret. Keep it: devices need it to pair, and pricing changes need it. Deploying with a different value rotates it.
- `TOKEN_TRACKER_DASHBOARD_PASSCODE` is required, between 16 and 1024 characters. Set a private passphrase in your shell or the ignored `.env`; Alchemy binds it as a Worker secret. Deployment fails if it is missing, and the dashboard fails closed if its runtime binding is missing.
- Enter the passcode at `/login`. The server issues a signed, HttpOnly, SameSite=Strict cookie lasting 30 days (Secure on HTTPS). Dashboard pages, usage, device lists, and pricing reads require that session. Sign out clears the cookie; changing the passcode invalidates all existing sessions. Cloudflare limits sign-in attempts to five per minute per IP.
- The passcode grants dashboard viewing; pricing changes still require the separate pairing secret in the Model pricing dialog. It is never sent to collectors or included in a cookie.
- The hosted hub has no machine of its own. Every computer, including the one you deploy from, pairs as a client with `bun run cli connect <dashboard-url>`.
- Collectors use their device token, and migration uses the pairing secret, without browser cookies. Upgrade collectors to this version when enabling dashboard authentication: pricing-policy reads now send their device credentials. Unauthenticated RPC only exposes these credential-checked collector and administration methods, never dashboard usage or device reads. Public health probes return status only.
- Package downloads (`/downloads/*`) are served only by self-hosted hubs.
- `bun run dev:cloud` runs the same Workers and Durable Object locally in workerd at http://localhost:1337, without a Cloudflare account.
- `bun run destroy:cloud` deletes both Workers and the Durable Object, including its usage history.

Large histories exceed the Workers Free plan. A Free account has 5 GB of Durable Object storage in total, and a dashboard read over a million records takes several seconds of CPU. Use Workers Paid for a hub of that size.

To move an existing hub's history into another hub, stop the old hub (or copy its data directory) and replay it:

```sh
TOKEN_TRACKER_PAIRING_SECRET='the-new-hub-secret' bun scripts/migrate-hub.ts ~/.local/share/token-tracker https://your-dashboard.workers.dev
```

The script copies devices, missing usage records with their pricing snapshots, source diagnostics, and pricing rules through the new hub's RPCs. The target must run a version that supports `ImportUsage`. It checks source pricing before copying: unreadable or invalid pricing state, different source/target catalog rates, and target pricing rules absent from the source stop the migration before writing to the target. Align the catalogs and reconcile target-only rules before retrying; the script does not delete target rules automatically. Rerunning preserves existing target records and credentials for collectors already connected to the target. Then reconnect each device to the new URL; its uploads match the migrated records instead of adding usage again. A self-hosted hub's own machine does not upload to itself, so connect that machine as a client too.

## Local usage checks

```sh
bun run cli
bun run cli check --range 7d
bun run cli check --days 14 --project .
bun run cli check --range all --harness codex,pi --model gpt-6.1-sol --json
bun run cli check --harness grok
bun run cli check --since 2026-09-01 --until 2026-10-01
```

- The bare command and `check` report this machine over the last **30 rolling days** by default.
- Checks are read-only: no uploads, device identity creation, or sync checkpoint updates, including when a remote is configured.
- Terminal output shows total tokens, estimated API cost, harness totals, and the top five models with token counts and costs. `--json` returns the complete dashboard response.
- `--range` accepts `today`, `7d`, `30d`, `6m`, `90d`, and `all`. Six months uses calendar months. `--days` accepts a custom rolling interval; `--since`/`--until` accept ISO dates and define a start-inclusive, end-exclusive interval.
- `--project <path>` resolves repository identity, including worktrees. Harness/model filters accept comma-separated values. `--timezone` overrides the machine timezone for calendar grouping.

Git origin remotes are normalized across SSH/HTTPS and credential differences. Clones and worktrees of the same repository combine across machines. Projects without a discoverable origin fall back to local directory paths.

On macOS, optional Git metadata lookup skips Documents, Desktop, Downloads, and managed cloud storage, including links pointing into those locations. Background sync does not request access to historical project folders just to identify a repository. Usage still comes from the configured log directories; skipped repository lookups retain the recorded project path for grouping.

## Connect machines and sync

Run the dashboard on one machine, then pair each other machine once. When storage initializes, the server creates a private pairing secret at `${XDG_DATA_HOME:-~/.local/share}/token-tracker/pairing-secret`. `TOKEN_TRACKER_DATA_DIR` overrides the server data directory; `TOKEN_TRACKER_PAIRING_SECRET` supplies your own secret, at least 16 characters long.

Use that secret on the client machine:

```sh
export TOKEN_TRACKER_PAIRING_SECRET='the-secret-from-your-dashboard-machine'
bun run cli connect https://tracker.example.ts.net:10007
unset TOKEN_TRACKER_PAIRING_SECRET
```

Alternatively pass `--pairing-secret <secret>`. `--name <name>` sets the device label, `--interval <minutes>` changes the schedule, and `--no-schedule` leaves scheduling to you.

- `connect` registers the device, enables a scheduled push every **five minutes**, and uploads all available history. Terminal report timeframes do not limit syncing.
- Linux uses a user systemd timer; macOS uses a LaunchAgent; Windows uses a Task Scheduler task (`Token Tracker Sync`) for the current user, no administrator rights needed. Scheduled native clients keep a durable executable copy independent of the npm cache. Configured log directories are preserved.
- Later runs send only new or changed accounting records. Stable IDs and content fingerprints detect corrections and newly imported historical logs without relying on a timestamp watermark.
- Genuine subagent calls count once. Inherited Codex counters, Claude sidechain message replays, and Pi fork entries retain their original ownership instead of adding usage again. Codex fork accounting uses native task creation metadata because copied records can have rewritten timestamps.
- Acknowledged batches append a small checkpoint journal; a successful changed sync compacts it into an atomic snapshot. Failed uploads retry later; replaying an accepted batch does not increase totals. Archiving/removing local logs does not erase uploaded history.
- When source metadata proves a previously uploaded record was copied history, sync withdraws that identity after uploading its replacement. Withdrawals have durable acknowledgements and safe retries, including after an upload checkpoint is reset. Missing files alone never trigger withdrawals.
- Each machine pushes independently. The server does not poll machines or require incoming connections to laptops.
- Before collecting, sync downloads changed pricing rules and catalog rates from the hub into a validated local cache. Manual checks use that cache offline and remain read-only.
- Uploads contain token/cost counters and session/project metadata, never prompts, responses, tool output, or provider credentials.
- Pairing and every sync report the collector build (e.g. `0.4.1+0cebd19`), shown in **Settings → Devices**; collectors older than 0.4.1 show `collector version unknown`.

```sh
bun run cli sync                 # One push
bun run cli sync --watch         # Repeated foreground pushes
bun run cli status --json        # Connection/checkpoint status
bun run cli disconnect          # Remove credentials and scheduled job
```

Disconnecting leaves existing history on the server. Client configuration and checkpoints live under `${XDG_CONFIG_HOME:-~/.config}/token-tracker` (`%APPDATA%\token-tracker` on Windows), or `TOKEN_TRACKER_CONFIG_DIR` when set. Credential/checkpoint files use mode `0600`; on Windows they rely on the user profile's permissions.

### Windows

Native Windows (x64 or arm64, no WSL) pairs the same way. The hub's package tarball bundles the Windows binary. In PowerShell:

```powershell
$hub = 'https://tracker.example.ts.net:10007'
$dir = "$env:LOCALAPPDATA\token-tracker-cli"
New-Item -ItemType Directory -Force $dir | Out-Null
curl.exe -fL -o "$dir\token-tracker.tgz" "$hub/downloads/token-tracker-0.4.1.tgz"
tar -xzf "$dir\token-tracker.tgz" -C $dir
$env:TOKEN_TRACKER_PAIRING_SECRET = 'the-secret-from-your-dashboard-machine'
& "$dir\package\dist\token-tracker-windows-x64.exe" connect $hub
Remove-Item Env:TOKEN_TRACKER_PAIRING_SECRET
```

- `connect` copies the executable to `%APPDATA%\token-tracker\bin\token-tracker.exe`, writes a `sync.cmd` wrapper beside it with the configured log directories, and schedules it every five minutes through a headless console. The extracted download can be deleted afterwards.
- Scheduled output goes to `%APPDATA%\token-tracker\sync.log`. `schtasks /Query /TN "Token Tracker Sync"` shows the task; `disconnect` deletes it.
- The task runs while you are signed in, including on battery power; missed runs start once the machine is available again. The server stores synchronized usage in `usage.sqlite` in its data directory. This version uses tailnet access for the dashboard and paired credentials for uploads; hosted-account login is not implemented.

## Native CLI and npm packaging

```sh
bun run build:cli
./dist/token-tracker --range 30d
./dist/token-tracker sync
```

Native local checks, pairing, sync, status, and disconnect need no installed Bun, Node, Go, or npm runtime. Building requires Bun. Cross-build the binaries used by the npm launcher:

```sh
bun run build:cli bun-linux-x64
bun run build:cli bun-linux-arm64
bun run build:cli bun-darwin-x64
bun run build:cli bun-darwin-arm64
bun run build:cli bun-windows-x64   # dist/token-tracker-windows-x64.exe
bun run build:cli bun-windows-arm64 # dist/token-tracker-windows-arm64.exe
```

The npm `token-tracker` executable selects its bundled platform binary. This draft is private and has not been published to npm. After building the dashboard and platform binaries, `bun pm pack` creates a local tarball for npm/npx:

```sh
npx --yes --package ./davis7-token-tracker-0.4.1.tgz token-tracker check --range 7d
```

The dashboard also hosts the package for a quick check from another machine on the tailnet:

```sh
bunx --package https://tracker.example.ts.net:10007/downloads/token-tracker-0.4.1.tgz token-tracker check --range 30d
npx --yes --allow-remote=root --package https://tracker.example.ts.net:10007/downloads/token-tracker-0.4.1.tgz token-tracker check --range 30d
```

The `--allow-remote=root` option permits this URL package on npm 12.

The dashboard runs as a separate Bun server. Native `serve` launches the packaged SvelteKit build and requires Bun on `PATH`, or an explicit `BUN_EXEC_PATH`. It defaults to `127.0.0.1:8787`; `--host`, `--port`, and `--entry <build/index.js>` override those values.

```sh
./dist/token-tracker serve --host 127.0.0.1 --port 8787
```

## Sources and calculations

| Harness     | Default log locations                                                                                                | Override                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Claude Code | `~/.claude/projects/**/*.jsonl`; also XDG Claude projects when present                                               | `CLAUDE_CONFIG_DIR`        |
| Codex       | `~/.codex/sessions/**/*.jsonl`, `~/.codex/archived_sessions/**/*.jsonl`                                              | `CODEX_HOME`               |
| Pi          | `~/.pi/agent/sessions/**/*.jsonl`                                                                                    | `PI_CODING_AGENT_DIR`      |
| Grok Build  | `~/.grok/sessions/**/usage.json`; legacy `updates.jsonl` fallback                                                    | `GROK_HOME`                |
| Muse        | Session JSONL logs under `~/.local/share/muse/sessions` (or `$XDG_DATA_HOME`)                                        | `MUSE_HOME`                |
| Antigravity | `~/.gemini/antigravity/conversations/*.db`, `~/.gemini/antigravity-cli/conversations/*.db`, T3 ACP profile databases | `ANTIGRAVITY_HOME`         |
| Cursor      | Local personal billing CSV import or Cloud Agents API snapshot (opt-in)                                              | `TOKEN_TRACKER_CONFIG_DIR` |

File-source directory overrides accept comma-separated roots. Malformed records are skipped with diagnostics; incomplete JSONL records are reread on later checks. Collection does not follow arbitrary nested directory symlinks.

### Cursor billing reports

For account token usage, download a **personal unified usage CSV** and import it on **one collector**:

```sh
token-tracker cursor import path/to/personal-unified-usage.csv
```

No API key is needed. Only `Product=cursor` usage items count; Grok API and bot items are excluded. Tokens are dated by billing event time and include input, output, cache reads and writes. Blank models stay unknown. Billing items do not identify sessions or request counts and aren't treated as spend estimates. Email and principal fields are not retained.

Import additional exports to cover more dates. Billing item IDs deduplicate overlapping exports; a newer export replaces an item with the same ID. Switching to billing keeps the agent snapshot but excludes **all** agent totals, even outside the report dates, because the sources cannot be reliably joined. To switch back, explicitly run `cursor connect`; `cursor sync` won't silently replace billing. On paired collectors run the regular device sync to publish the change.

### Cursor Cloud Agents

On **one collector** (or the self-hosted dashboard machine), sign in to [Cursor → API Keys](https://cursor.com/dashboard/api) and create a **user** key with agent read access. You don't need to run the Cursor editor on that machine.

```sh
token-tracker cursor connect          # hidden key prompt; imports immediately
token-tracker check --harness cursor --range all
token-tracker cursor sync             # refresh once; add --watch to repeat in the foreground
token-tracker cursor disconnect       # forget the local key; keep imported history
```

On the self-hosted HTTPS dashboard (`ORIGIN` configured), **Settings → Data → Cursor usage** lets you verify and save or replace the hub’s agent API key. The saved key is never displayed. Saving does not import history or switch away from billing reports.

For a one-off import without storing a key, supply `CURSOR_API_KEY` privately to `cursor sync` instead. Never put a key in a command argument or commit it. The key stays on the collector (mode `0600` on POSIX). To revoke access, also revoke the key at Cursor. `cursor sync --watch` defaults to 15 minutes between completed imports. Regular `check`, dashboard reads, and device `sync` use the last local snapshot without contacting Cursor. A paired collector pushes those records on its next regular sync; update the receiving hub first. A standalone hub reads the snapshot directly. No new background service is installed.

- **Coverage:** The [v1 Cloud Agents API](https://cursor.com/docs/cloud-agent/api/endpoints.md#get-agent-usage) lists the authenticated user's agents, including archived ones. We import Cursor-hosted runs, not IDE/Tab usage or self-hosted pool/machine runs. Agents no longer visible are retained if imported before. An unsuccessful refresh doesn't replace the last good snapshot.
- **Counting:** Input, output, cache reads and cache writes add up to Cursor's reported total. Runs are dated to run creation; the difference between an agent's total and its run totals (e.g. side chats and subagents) is counted once on the agent's creation date. This is not per-request timing. Runs for which the API returns zero are not evidence of zero account usage. The importer reports their count; it does not fill gaps with estimated tokens. Later refreshes replace corrected records rather than adding them again.
- **Privacy and limits:** Only accounting metadata and IDs are retained, not prompts, replies, generated agent names, or repository contents. The REST usage response doesn't identify the model, bill, reasoning split, or number of model calls; the tracker doesn't infer these from token counts. This is a [public-beta API for plans with Cloud Agents](https://cursor.com/docs/api.md). Cursor's separate [enterprise usage-events API](https://cursor.com/docs/account/teams/admin-api.md#get-usage-events-data) offers billing/model detail but needs team access and overlaps these tokens; the tracker doesn't add both feeds. To spot-check an agent, compare its all-time tracker total to `totalUsage.totalTokens` from `GET /v1/agents/{id}/usage`, not to total account spend.

### Local harness logs

Grok Build's native CLI stores a compact accounting ledger for each session under its [session directory](https://docs.x.ai/build/features/sessions). `GROK_HOME` can point to the Grok home directory or directly to its `sessions` directory. The collector prefers `usage.json` per-turn/model counters and reads `summary.json` session metadata, with the parent directory's `.cwd` file as a fallback for long project paths. If the ledger is missing or invalid, it streams accounting updates from the session's legacy `updates.jsonl`, including history written by Grok Build 1.0.13. Only accounting and session metadata are cached or uploaded; conversation text is discarded.

Scheduled sync and dashboard collection stream JSONL or read compact Grok accounting ledgers, caching only parsed accounting metadata. File identity, size, and nanosecond modification/change times invalidate changed files; each collection reapplies current pricing and resolves repository identity. Changed files are reparsed completely so late model metadata and corrected counters remain accurate. Manual checks read directly from source files and remain read-only.

Sessions created in T3 Code retain their thread title and attached project. The collector matches native harness session IDs against T3's local metadata, including worktrees and scratch directories; it never guesses a thread ID from a path. The session link opens the installed T3 app using `t3code://threads/<environment-id>/<thread-id>` (including namespaced IDs such as `mcp:<uuid>`). The web fallback uses `https://app.t3.codes/<environment-id>/<thread-id>` for mobile or any browser connected to the owning environment. Native links use the same verified environment and thread binding as the web route; they require the T3 app to handle the protocol. CSV exports include the web link and a credential-free HTTPS repository link. Sessions without T3 metadata keep their repository or directory name.

- T3 metadata defaults to `~/.t3/userdata`. Set `TOKEN_TRACKER_T3_DATA_DIR` to another T3 userdata directory on each collecting machine.
- Set `TOKEN_TRACKER_T3_URL` to your T3 web base URL if you use a private address instead of `https://app.t3.codes`.
- Upgrade the collector on each device and run `token-tracker sync` to backfill available historical sessions. Title and project edits refresh on later collections even when the usage logs have not changed. Old clients and stored records remain readable; missing, incompatible, or unreadable T3 metadata leaves accounting intact.

The hub keeps previously synced titles, thread links, and attached remote repositories when optional T3 metadata is unavailable. A scratch-directory fallback cannot overwrite a saved remote without a current thread binding; confirmed bindings and newly resolved cwd remotes still update repository attribution. Confirmed T3 thread deletions clear their conversation links; migrated legacy records cannot restore them.

SQLite metadata reads run in an isolated Bun process; the one-second collection deadline kills and waits for that process to exit, so a slow query cannot block the dashboard event loop.

Only thread IDs, titles, project names, and generated links accompany accounting uploads. T3 conversations, tool output, and credentials are not queried or uploaded. CSV exports include the thread and repository links.

Accounting follows [ccusage](https://github.com/ccusage/ccusage) as an upstream reference; this app uses its own TypeScript collector rather than invoking the ccusage CLI. Total tokens are uncached input plus output plus cache reads plus cache writes. Reasoning is already part of output and is never added again.

Claude streamed records and Codex response identities are deduplicated. Claude advisor iterations count as additional calls under their own model; ordinary iterations repeat the main usage and are not added again. Native Claude message identities remain stable across streamed timestamps and transcript UUIDs. Codex cached input is separated from total input; cumulative-only records use deltas, with compaction-aware baselines and per-response counters where available. Copied records can be deduplicated across devices while device filters preserve individual-machine views. Pi preserves one-hour cache-write counts for pricing without adding them again to token totals.

Grok Build's input counters include cached tokens, so the collector separates cache reads/writes from uncached input before totaling usage. Reasoning is already included in output. A ledger row can represent several model calls; its request count preserves those calls rather than counting the row as a single request. Grok costs use complete positive native USD accounting by default. These aggregate rows do not expose each call's context size, so automatic catalog estimates are not applied. Explicit saved pricing rules can override native costs; resetting a rule restores the original reported cost without requiring another device sync. Without an explicit pricing rule, absent or partial native costs remain unpriced. Subscription sessions may omit native costs, which do not represent subscription charges.

Inherited Grok fork turns retain their original session ownership and are counted once. Parent turns already include subagent usage, so child sessions are excluded; missing readable parent accounting produces a partial-source warning. Subagent totals can lag until the parent writes its next durable turn.

Muse writes one `session.jsonl` event log per session under its XDG data directory (`$XDG_DATA_HOME/muse/sessions`, defaulting to `~/.local/share/muse/sessions` on Linux and macOS). On Windows, `%LOCALAPPDATA%\muse` and `%APPDATA%\muse` are also read when present; `MUSE_HOME` can point to the Muse data directory or directly to its `sessions` directory. The collector counts each session stream's `model_completed` records once. The paired `goal_usage_attribution` provider rows repeat the same counters without a model or cache split, so they are not added again. Muse input counters include cached tokens, so cache reads/writes are separated from uncached input before totaling, and reasoning is already included in output. Nested subagent and reminder sessions keep their own session IDs and inherit the enclosing session's project when they do not record a workspace. Approval-review judge streams are excluded because they record a synthetic sequence clock instead of wall time, so their usage cannot be dated. Model IDs are preserved exactly as logged; catalog pricing applies when an ID is available in the pricing catalog, while other IDs remain unpriced until a pricing rule is saved.

Google Antigravity writes one SQLite database per conversation (`conversations/<uuid>.db`) across Antigravity Desktop (`~/.gemini/antigravity`), the `agy` CLI (`~/.gemini/antigravity-cli`), and T3 Code's Antigravity ACP provider profiles (`~/.t3/userdata/providers/antigravity/*/antigravity-acp`). `ANTIGRAVITY_HOME` accepts comma-separated app-data or `conversations` roots. The collector opens each database read-only and extracts only per-call `ModelUsageStats`, canonical response model IDs, step timestamps, workspace/repository metadata, and session titles (from `conversation_summaries.title` or subagent role labels in `trajectory_metadata_blob`, which accompany synced usage events just like T3 thread titles); prompt payloads, tool arguments, and preview text are never read or uploaded. Antigravity reports uncached input separately from cache reads/writes, and `output_tokens` already includes `thinking_output_tokens`. Native subagent conversations are stored in separate databases and counted as their own sessions, inheriting the parent project when needed. T3 Code threads bind automatically by conversation UUID.

Costs are **API-equivalent costs**, using native Grok accounting as described above and estimates from a cached LiteLLM catalog and saved model rules for other harnesses. The bundled snapshot in `src/lib/server/usage/pricing.json` is the initial catalog fallback. These costs are not subscription charges or invoices. Supported cache TTL, service-tier, and context-length rates are accounted for. Unknown models or unavailable costs retain their tokens with cost reported as unpriced.

Open **Model pricing** beside the cost metric or in the footer. The small notification indicates models that need pricing in the selected view. The dialog shows original IDs and lets you:

- Attach an ID to an existing model. Its usage, model filters, provider, sessions, and CSV then use the target model, including its catalog pricing rules.
- Set a display nickname and custom input, output, cache-read, five-minute cache-write, and one-hour cache-write rates in USD per million tokens. Custom rates apply across service tiers and context sizes; blank cache rates stay unknown and explicit zero means free.
- Mark a model free, edit saved rules, or reset to default pricing.

The server stores rules and catalog data atomically in private `pricing-state.json` in its data directory. It checks for new catalog prices daily and retains the previous catalog and all rules if refreshing fails. **Refresh prices** requests an immediate update. Updated collectors preserve the original model ID, service tier, cache duration, and complete native Grok cost so historical usage can be repriced consistently on the hub; older synchronized records without enough metadata keep their reported costs until their machine resyncs with the updated collector. Token totals are unaffected by pricing changes.

On a self-hosted hub, anyone who can access the dashboard through the tailnet can manage pricing. Browser writes require a same-origin request; direct RPC writes require the hub pairing secret. The public Cloudflare dashboard always requires the pairing secret. Hosted accounts will need owner roles before broader sharing.

To update the initial bundled fallback for a distribution, rebuild after running:

```sh
bun run update:pricing
```

### Trace source (self-hosted)

If every model call already goes through a proxy that records usage in ClickHouse, a self-hosted hub can read that instead of collectors. Set these when deploying (`alchemy.local.ts` passes them to the service):

- `TOKEN_TRACKER_TRACES_URL`: the ClickHouse HTTP(S) endpoint, e.g. `http://127.0.0.1:8123` (plain `http://` is limited to loopback hosts; remote hosts require `https://`). The database must provide the `traces.v_usage_events(since, until)` view: one row per usage record, with tokens already in this tracker's classes and session machine, harness, folder, repository, and title.
- `TOKEN_TRACKER_TRACES_USER` (default `agent_reader`) and `TOKEN_TRACKER_TRACES_PASSWORD_FILE`: a read-only user.
- `TOKEN_TRACKER_TRACES_SINCE`: the cutover instant. Traces are imported from it on; collector uploads and imports keep succeeding, but non-trace records from that instant on are neither stored nor read in trace mode. Earlier history stays as it is.
- `TOKEN_TRACKER_TRACES_INTERVAL_MINUTES` (default 5) and, for a hub without collector history, `TOKEN_TRACKER_TRACES_PROJECTS`: path to a JSON file containing `{ machine, path, repository }` pairs.

The hub then stops collecting its own machine's logs and shows its stored rows instead. It pulls on a timer, re-reads the last two hours, and re-reads sessions whose metadata arrived later, so replays update records (`trace:<usage id>`) instead of adding them. Machines continue under the device of the same name; new machines get a device. Projects come from the session folder: a reported remote, the folder-to-repository pairs collectors stored, the same T3 Code project, or an enclosing folder on that machine. Only the six harnesses count; failed calls and containers on the proxy host do not. A pull that changes nothing keeps every cache; one that does re-warms the last viewed dashboard. Traces carry no T3 thread binding, so their sessions have titles but no thread links.

## Tailscale access

On the host machine, Bun listens on `127.0.0.1:8787` and Tailscale Serve terminates HTTPS on port `10007`. This keeps the dashboard private to the tailnet and leaves the host's other HTTPS services untouched. The public origin lets browser pricing edits pass the same-origin check:

```sh
ORIGIN=https://tracker.example.ts.net:10007 \
TOKEN_TRACKER_DOWNLOAD_DIR=$HOME/services/token-tracker/artifacts/downloads \
bun run deploy:local
tailscale serve --bg --https=10007 http://127.0.0.1:8787
tailscale serve status
curl -fsS https://tracker.example.ts.net:10007/api/health
```

To switch the host from the previous hand-installed unit, stop it first (`systemctl --user disable --now token-tracker.service`), then deploy. Both use the same data directory, so no data moves.

The hub's durable state is `usage.sqlite`, `pairing-secret`, and `pricing-state.json` in `${XDG_DATA_HOME:-~/.local/share}/token-tracker`, or `TOKEN_TRACKER_DATA_DIR` when configured. Keep an immutable migration backup separate from the live data directory. Stop the old hub before taking the final SQLite backup so no acknowledged uploads arrive after the snapshot; use SQLite's backup API or copy only after the database has closed, accounting for any WAL files.

When moving an existing hub, migrate its database, pairing secret, and pricing state together. Each client retains its own `device-id`, connection token, and checkpoint digests. Pause scheduled and interactive sync before atomically changing `connection.json.url`, `checkpoint.json.remote`, and matching `checkpoint-journal.jsonl` entries to the new canonical URL, then resume the existing schedule. Changing only the connection URL safely replays available history but loses incremental checkpoint matching; reconnecting also rotates that client's token.

Keep the new host's existing device identity distinct from the old host's; do not copy the old host's client configuration onto the new host. The dashboard collects its host's own logs directly and excludes that same device's stored rows. Verify those logs cover its stored history before changing hosts. The old host can continue as a scheduled client so its local usage remains visible on the new host, alongside the other devices.

## Verification and structure

To measure the running dashboard without changing its data:

```sh
bun run bench https://tracker.example.ts.net:10007 30d 9 page # workbench: first 12 sessions
bun run bench https://tracker.example.ts.net:10007 30d 9 full # legacy clients and full CSV data
```

Changing the metric, colour, or selected bucket reuses results for the same scope. Session pages are live: an upload between reads can shift rows; CSV export uses one full result. Within the workbench, recently viewed pages are reused for up to a minute (eight pages, 8 MiB estimated response budget); **Refresh** bypasses that cache. SQLite reuses decoded UTC days across overlapping reads, and an upload invalidates both the old and new days of a moved record. Dense hours reuse session rollups; hours crossing a filter’s time boundary use the underlying events.

On a self-hosted hub, `dashboard-view.json` in the data directory stores only the last short range (today, 7 or 30 days) and timezone. The next hub startup can prepare that view in the background. Upload bursts also precompute a recently viewed short range after the writes settle. Neither path makes a reader wait for speculative work to start; a cold query still calculates the current result. Removing the hint is safe.

On the first request after this upgrade, SQLite builds a device/time index. Allow extra time and disk space on large hubs (about 67 MiB per million events in our benchmark). Warm a representative dashboard range after deployment. If deploying the Cloudflare components separately, upgrade the hub before the dashboard so it recognizes the new paged RPC.

```sh
bun run lint          # Oxlint, including type-aware rules and TypeScript checks
bun run format        # Oxfmt, including Svelte components
bun run format:check  # Check formatting without writing files
bun run check
bun test
bun run build
bun run build:cli
```

Zed uses the project settings in `.zed/settings.json` to format supported source files on save through the local `vp fmt` command. It reads the same `fmt` settings in `vite.config.ts` as the command-line checks.

`check` synchronizes SvelteKit types, runs `vp check` for formatting/linting/TypeScript diagnostics, then runs `svelte-check --tsgo` for component types, Svelte compiler diagnostics, and CSS. `bun run check:svelte` runs just the Svelte check; `bun run lint:fix` applies safe lint fixes. Lint correctness diagnostics and Svelte warnings fail checks.

The toolchain is pinned to Vite+ 1.0.0 and the latest stable native TypeScript compiler verified during setup, 7.0.2, installed as `@typescript/native` via an npm alias. This is the released Go compiler previously published as `@typescript/native-preview`; its executable is now named `tsc`. TypeScript 6 remains installed for SvelteKit and Svelte Check's JavaScript tooling APIs. Vite+ bundles its own Go-based `oxlint-tsgolint` 7.0.2003 for type-aware linting. Formatting/lint settings live in `vite.config.ts`, with Svelte formatting enabled and generated builds, the pricing snapshot, and third-party license text excluded from formatting.

Client UI and reactivity are built with `@effect/ui` (Effect 4.2.0) mounted inside thin SvelteKit 3 route shells that handle HTTP routing, server loads, form actions, and progressive-enhancement fallbacks.

Tests cover parser deduplication/compaction, cache and pricing accounting, filtering/timezone boundaries, authenticated RPC and atomic SQLite writes, retry-safe checkpoints, historical imports/corrections, and read-only CLI checks. Linux scheduled pushes have also been exercised with the compiled binary. macOS and Windows binaries cross-compile; LaunchAgent and Task Scheduler execution need verification on an actual Mac and Windows machine.

- `src/lib/server/usage`: shared collection, accounting, repository identity, and aggregation.
- `src/lib/shared`: validated data and Effect RPC contracts.
- `src/lib/server/rpc`: SQLite persistence, pairing, and HTTP/RPC handlers.
- `src/lib/client`: scoped RPC client, URL/cache helpers, and shared chart/format logic.
- `src/lib/ui`: Effect UI components, queries, commands, and shared atoms.
- `src/cli`: Effect commands, configuration, incremental sync, and scheduling.
- `src/routes`: SvelteKit 3 server routes, form actions, and thin Effect UI mount hosts.
- `src/lib/server/host`: the `#hub` request handler for each host. Bun builds use `bun.ts`; the Cloudflare stack aliases `cloudflare.ts`.
- `src/cloud`: the Cloudflare Hub Worker and its SQLite Durable Object.
- `src/deploy`: the Alchemy resource that installs the self-hosted dashboard service.
- `alchemy.local.ts` and `alchemy.run.ts`: the self-hosted and Cloudflare stacks.

`POST /rpc` is the typed Effect RPC transport; `GET /api/health` reports health. CSV export is generated from displayed dashboard data in the browser.
