# Hyperliquid CLI

Trade and query [Hyperliquid](https://hyperliquid.xyz) from the terminal. Readable
commands cover everyday trading; every documented Hyperliquid API method is also
available as a JSON command for scripts and agents.

Node **22.12+** on macOS or Linux is required (the shared stream core uses Unix sockets).

```sh
npm install -g hyperliquid-cli
hl --help
```

## Quick start

```sh
hl account add                      # wizard: read-only address, agent (API) wallet, or master key
hl price BTC ETH xyz:TSLA HYPE/USDC # mid prices across perps, HIP-3 DEXs and spot
hl markets -n 20                    # top perps by volume: price, 24h change, funding, OI
hl markets --spot                   # spot pairs
hl book ETH                         # order book with cumulative size and spread
hl balances                         # account value per DEX and spot balances
hl positions                        # open positions across every perp DEX
hl orders                           # open orders across every perp DEX
hl fills -n 50                      # recent fills
```

Account views use the selected account; pass `--user 0x…` to view any address.
Add `--json` to any of them for structured output.

### Trading

```sh
hl buy 0.01 BTC                     # market: IOC limited to 1% past the best ask
hl sell 250usd ETH 3000             # limit GTC, sized in USD at the limit price
hl buy 1 SOL 150 --tif alo          # post-only
hl buy 10 PURR/USDC                 # spot
hl sell 0.5 BTC --reduce-only --slippage 0.5
hl close BTC                        # close the whole position at market, reduce-only
hl close ETH 50%                    # or part of it (units also work); --price for a limit
hl cancel 123456 123457             # by order ID
hl cancel --coin BTC                # every order on one market
hl cancel --all
hl leverage BTC 10                  # cross; --isolated for isolated margin
```

Every trading command prints what it will sign (network, account, side, size,
price, approximate notional) and asks before sending. `--yes` skips the prompt,
and `--dry-run` shows the action without signing. Outside a terminal, writes
require `--yes`. Use `--testnet` and `--account <alias>` with any command.

- **Sizes** are in units (`0.01`) or in the quote currency with a `usd` suffix (`250usd`).
  Use `usd`, not an unquoted `$250`: the shell would expand `$2` and send a different size.
- **Market names** are case-insensitive: `btc`, `xyz:TSLA` (HIP-3 DEX), `PURR/USDC` or `@107` (spot).
- **Limit prices** must already be valid for the market (five significant figures and the
  market's decimal limit). The CLI rejects an invalid price and suggests the nearest valid one; it
  never rounds an explicit price.
- **Market orders** are IOC limit orders at the best opposite price plus `--slippage` (default 1%).
- Writes are never retried automatically. If a network error leaves an outcome unknown, check `hl orders` and `hl fills`.

For TP/SL, TWAP, transfers, vaults, sub-accounts, staking and everything else, use the
full API commands below.

## Full API: info, ws, exchange

```sh
hl info --help
hl ws --help
hl exchange --help
hl exchange order --help
hl schema exchange order
hl schema info l2Book --json
hl capabilities --json
```

The registry generates all mapped commands, typed flags, nested schemas, and help. Required parameters are marked in help and rejected locally before any request or stream starts. They can be supplied through flags, JSON, or a file; a selected account can satisfy `user`.

`hl schema <family> <method>` displays only accepted parameters, their required/optional status, allowed values, and nested fields. Add `--json` for a parameter-keyed JSON description. Internal SDK and request-envelope metadata remain in `hl capabilities --json`. API names and field casing follow Hyperliquid. The pinned SDK supplies most schemas and signing adapters; explicitly reviewed extensions cover documented SDK gaps. `api-manifest.json` records the installed surface for review.

- `info <method>`: JSON reads, no daemon or signer required.
- `ws <subscription>`: newline-delimited JSON events through the shared core.
- `exchange <action>`: authenticated writes, returning JSON.
- `account add|ls|remove|set-default`: local account management.
- `core start|stop|status|cleanup`: shared stream lifecycle and legacy cleanup.
- `upgrade`: check npm and show upgrade instructions.

## Accounts and permissions

```sh
hl account add --alias watch --type readonly --user 0xYOUR_ADDRESS
hl account add --alias trading --type api_wallet --key-env HL_AGENT_KEY
hl account add --alias owner --type master --key-env HL_MASTER_KEY
hl account ls --json
hl account set-default trading
hl account remove watch --force
```

With no arguments, `account add` opens a wizard in an interactive terminal. Keys are read from a hidden prompt or an environment variable named by `--key-env`, never from a key-valued command-line flag. Agent import resolves the owning user through Hyperliquid on the selected network. Master import derives the user address from the key. Seed phrases are not accepted.

Select an account globally with `--account <alias>`; otherwise the saved default is used. If no saved account is selected, `HYPERLIQUID_PRIVATE_KEY` and `HYPERLIQUID_WALLET_ADDRESS` remain supported. An explicit unknown alias errors rather than silently falling back.

| Account | Reads | Exchange actions |
|---|---|---|
| None | Public reads; supply `--user` where needed | Rejected |
| Read-only | Defaults `user` to saved address | Rejected |
| Agent/API wallet | Defaults `user` to owner, not signer | Reviewed agent-authorized actions; master-only actions rejected |
| Master | Defaults `user` to signer | All mapped actions, subject to exchange authorization |

Permissions are per action, not inferred from its signing scheme. Some explicitly agent-authorized actions, such as `agentSendAsset` and `cDeposit2`, can move funds within the restrictions imposed by Hyperliquid. A local account label does not grant permissions: writes check the live signer role before submission. Revoked or wrong-network agents fail.

Account keys remain stored **unencrypted** in `~/.hl/hl.db`, with file mode `0600`. The directory is enforced as `0700`, including existing directories. Database files and migration backups must be regular files owned by the current user; symlinked state directories/files are rejected. `HL_HOME` overrides the data directory. The first v1 database migration creates `hl.db.pre-v1` and retains existing accounts.

Errors are readable text on stderr by default, with a red label and cyan hint in terminals. Use `--json` for structured errors. Redirected output and `NO_COLOR` disable colors.

## Reads and streams

```sh
hl info allMids
hl info clearinghouseState --account trading
hl info clearinghouseState --user 0xUSER
hl --testnet info l2Book --coin BTC
hl info candleSnapshot --req '{"coin":"BTC","interval":"1h","startTime":1700000000000}'
hl ws l2Book --coin BTC
hl ws userFills --account trading
```

Explicit `user` inputs override the selected account's address. The API layer preserves wire identifiers: it does not guess market aliases or uppercase asset names. Nested request objects such as `candleSnapshot.req` retain the API envelope.

`ws activeSpotAssetCtx` is the SDK's spot-specific adapter for the `activeAssetCtx` subscription, which receives events on a different response channel.

## Writes and input formats

```sh
hl exchange updateLeverage --asset 0 --isCross true --leverage 5 --account trading
hl exchange order --orders '[{"a":0,"b":true,"p":"50000","s":"0.001","r":false,"t":{"limit":{"tif":"Gtc"}}}]' --account trading
hl exchange cancel --data '{"cancels":[{"a":0,"o":12345}]}' --account trading
hl exchange order --input orders.json --account trading
cat orders.json | hl exchange order --input - --account trading
```

`--data` and `--input` accept a JSON object containing action parameters, **without** `action`, `type`, signatures, or generated nonces. Arrays and objects can also be passed as JSON-valued flags. Boolean flags take explicit values (`--isCross false`). Decimal strings remain strings; SDK canonicalization may remove trailing zeroes before signing. Duplicated inputs and unknown fields are rejected. If an API field is named `data` or `input`, supply it inside the JSON object to avoid colliding with input-control flags.

```sh
hl exchange order --input orders.json --dry-run --account trading
hl exchange order --input orders.json --execution-vault 0xVAULT --expires-after 1800000000000
```

`--dry-run` resolves local defaults, checks local permissions, and validates inputs without connecting or signing. It does not prove live authorization or order acceptance. `--execution-vault` and `--expires-after` appear only on actions whose envelope supports them. `vaultAddress` inside an action remains a separate API field.

Signing stays in the client process; private keys never cross the core socket. Nonces are allocated transactionally in SQLite across processes, keyed by signer and network. Writes are not automatically retried after ambiguous network failures. Multisig signer orchestration is not included; mapping an action is not a claim that every execution context is supported.

## Shared core

```sh
hl core start
hl core status
hl core stop
hl --testnet core start
hl core cleanup
```

Streaming commands start core automatically. Mainnet and testnet use separate sockets/processes. Core shares a reconnecting upstream WebSocket per network for SDK feeds and reference-counts matching subscriptions. The `l2` feed uses a separate reconnecting connection per unique coin/nSigFigs/mantissa tuple because its messages do not identify aggregation settings. Identical `l2` requests share that connection across clients. Disconnecting the final local consumer unsubscribes upstream. Slow local clients are disconnected when their pending IPC output exceeds the buffer limit.

The SDK handles heartbeat/reconnect/resubscribe. Connection notices go to stderr; event data goes to stdout. Reconnects can have event gaps: this is a live feed, not a durable event log. If core itself exits, the command fails so its caller can explicitly restart it.

Runtime files are `~/.hl/core-{mainnet,testnet}.{sock,pid,log}`. Socket permissions are `0600`. `hl-core` runs the daemon in the foreground.

Before starting core, legacy `server.sock`, `server.pid`, and `server.json` files in `~/.hl` and `~/.hyperliquid` are detected. A responsive old server is shut down over its IPC protocol. A live PID is only signaled if its process command identifies the old Hyperliquid server. Unknown/live unrelated processes are left alone and reported. Stale runtime files are removed; accounts and old logs are retained. `hl core cleanup` runs this independently.

## Maintainer documentation audit

```sh
npm run api:audit
npm run api:audit -- --save upstream-docs.json
npm run api:audit -- --snapshot upstream-docs.json
npm run api:audit -- --snapshot upstream-docs.json --baseline api-docs-snapshot.json
```

Run this development command from a repository checkout after installing dependencies; it is not part of the installed `hl` CLI.

The audit discovers API pages from the official `llms.txt`, fetches Markdown, and extracts request types without an LLM, including the separate HIP deployer pages. Signing, nonce, rate-limit, and other protocol pages are tracked by content hash. It reports:

- Missing `info`, `ws`, and `exchange` commands.
- Missing top-level info request fields and directly declared deployer variants.
- Request-documentation changes against the reviewed snapshot checked into this repository, plus response/prose/protocol-page changes requiring review.
- Removed documentation entries and methods exposed by the SDK but not found in those docs.
- Unparsed or missing pages/sections, which prevent a clean audit result.

Exit codes: **0** coverage checks pass, **2** missing mappings or review-required changes, **3** parser/page coverage is inconclusive; operational failures use **1**. The same snapshots and registry produce the same report. Request-text hashes detect changes but do not prove semantic compatibility, and this is not a complete nested schema comparison. Newly discovered pages with unknown formats are reported as unparsed. SDK-only methods are explicitly unverified against these documentation pages.

The scheduled GitHub workflow saves the report and upstream snapshot as artifacts and fails when attention is needed. It does not silently update signing behavior or publish releases.

The schedule is daily at 06:19 UTC (14:19 Malaysia time). GitHub runs cron only
from the default branch: while this workflow exists only on `v1`, it is not
scheduled. It becomes active after v1 lands on `main`; no v1 cron is needed.
Local `npm run api:audit` remains available meanwhile.

When the audit reports drift, inconclusive coverage, or execution failure, the
workflow creates one GitHub issue with a summary and a link to the run/artifacts.
Later failures update that issue. A clean audit closes it; future failures reopen
it. A stable body marker and bot author identify the issue even if its title is
edited. Serialized runs prevent concurrent duplicate creation, and any existing
duplicates are closed. Issue updates run only on the default branch. Subscribe
to the tracking issue for GitHub notifications; repeated failures update its body
without posting daily comments. Setup/build failures before the audit starts
remain workflow failures and do not create an audit issue.

For workflow failure notifications, enable GitHub/email under GitHub Settings →
Notifications → Actions and select failed workflows only. Scheduled notifications
go to the workflow's associated actor, not automatically everyone.
See [GitHub Actions notifications](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs).
Exit 2 means drift/review required, exit 3 means inconclusive coverage, and exit
1 means the audit could not run; inspect the report/logs to distinguish them.

Maintainer update sequence:

1. Run the audit and inspect upstream changes.
2. Update the pinned SDK and/or explicit extensions; review action permissions.
3. Run `pnpm api:manifest` and review the generated command/schema diff.
4. Add fixtures for changed inputs and behavior; run checks.
5. Update `api-docs-snapshot.json` only after reviewing the changed requests.

## Migration from 0.0.x

1.0 is a breaking release. `account add/ls/remove/set-default` and `upgrade` remain, and your saved accounts are migrated automatically (a backup is kept as `~/.hl/hl.db.pre-v1`).

| 0.0.x | 1.0 |
|---|---|
| `hl account balances` / `portfolio` | `hl balances` |
| `hl account positions` | `hl positions` |
| `hl account orders`, `hl trade order ls` | `hl orders` |
| `hl trade order limit buy 0.001 BTC 50000` | `hl buy 0.001 BTC 50000` |
| `hl trade order market sell 0.1 ETH` | `hl sell 0.1 ETH` |
| `hl trade order stop-loss` / `take-profit` | `hl exchange order` with a trigger (`hl schema exchange order`) |
| `hl trade cancel <oid>` / `cancel-all` | `hl cancel <oid>` / `hl cancel --all` |
| `hl trade set-leverage BTC 10` | `hl leverage BTC 10` |
| `hl referral set <code>` / `status` | `hl exchange setReferrer --code <code>` / `hl info referral` |
| `hl asset price` / `book` | `hl price` / `hl book` |
| `hl markets ls` / `prices` | `hl markets` / `hl price` |
| `hl server start` | `hl core start` (streams start it automatically) |

Watch mode (`-w`) and `hl trade order configure` were removed; stream live data with `hl ws`. `hl-server` is no longer installed.

## Development

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm api:manifest --check
npm run api:audit -- --snapshot api-docs-snapshot.json
# Optional live read/WebSocket test; never places trades:
node --import tsx scripts/smoke.ts
```

Unit tests cover registry generation, account capabilities, signing payloads with mocked transport, docs drift, database migration, nonce allocation, subscription sharing, and legacy cleanup. Live write acceptance still requires controlled testnet verification.

### Compressed order-book feed (`l2`)

```sh
hl ws l2 --coin BTC
hl ws l2 --coin BTC --nSigFigs 5 --mantissa 2
```

`l2` emits reconstructed full books from a snapshot followed by compressed deltas.
`mantissa` requires `nSigFigs=5`. Updated levels have `n: null` because deltas do not
include order counts. Reconnects clear the book and wait for a fresh snapshot.
Documented upstream as subscription `{type:"l2", c, s?, m?}`; the CLI flags
`--coin/--nSigFigs/--mantissa` map to `c/s/m`.
After updating a running checkout, use `hl core stop` before starting a new stream
so core loads the new implementation.

### Query all perpetual venues without per-DEX loops

```sh
hl info allPerpMetas        # All DEX metadata in one HTTP request
hl ws pac                   # All DEX perp asset contexts: snapshot, then diffs
hl ws sac                   # All spot asset contexts: snapshot, then diffs
hl ws fastAssetCtxs         # Mark/mid prices for every market: snapshot, then diffs
hl info allMids             # All venue mid prices; defaults to dex=ALL_DEXS
hl ws allMids               # Same default (deprecated upstream; prefer fastAssetCtxs)
hl info allMids --dex ''    # Native markets only
hl info allMids --dex xyz   # One HIP-3 venue
```

The sentinel is **`ALL_DEXS`**, not `ALL_DEX` or `ALL_DEXES`. The CLI applies
this default to `info allMids` and `ws allMids`; explicit flags/JSON override it.
It is not a universal DEX selector: `meta` and `metaAndAssetCtxs` remain
single-DEX APIs and reject this value upstream. Use `allPerpMetas` for bulk
metadata and `ws pac` for bulk contexts (`ws allDexsAssetCtxs` still works but is
deprecated upstream). For joins, metadata arrays follow `perpDexs` order (the
first/native entry is null); `pac` events are `[[dexName, contexts], ...]`, with
`""` for the native DEX. Within each DEX, contexts follow that metadata's
`universe` order. Match by DEX and index, not by flattening arrays from
different venues.

`ws pac`, `ws sac` and `ws fastAssetCtxs` emit decoded upstream messages: the
first event is a snapshot, and later events contain only changed fields (`pac`:
positional `[dex, ctxs]`, where `{}` means unchanged; `sac`/`fastAssetCtxs`:
keyed by coin). Merge diffs onto the snapshot. A client joining a stream that is
already shared in core receives the merged current state as its first event.

### Versions and releases

Development happens on `main`. To release:

1. Bump `package.json` in a PR (patch for fixes, minor for new commands or
   mappings, major for breaking changes) and merge it into `main`.
2. In GitHub Releases, create a matching tag such as `v1.0.1` targeting the merged
   commit on `main`, not marked pre-release.
3. Publish the GitHub Release. `release.yml` checks the version and branch
   ancestry, runs CI, installs and smoke-tests the packed CLI, then publishes
   that exact tarball to npm under `latest`. Feature merges alone do not publish
   anything.

One-time npm setup: in the `hyperliquid-cli` package settings, add a GitHub
Actions trusted publisher for owner `chrisling-dev`, repository
`hyperliquid-cli`, workflow filename `release.yml`, with no environment name.
Allow direct publishing. This uses OIDC; no npm token secret is required.
See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).
The workflow must be present in the tagged commit. Publishing a draft is the
release trigger; merely creating a tag does not publish to npm.

If checks fail before publication, fix the problem and rerun or prepare a new
release as appropriate. Never move a published version's tag or reuse an npm
version; ship a new patch version. `pnpm build && pnpm package:check` runs
the package smoke test locally without publishing or placing trades.

Boolean API flags accept an optional value: `hl ws userFills --aggregateByTime`
is equivalent to `--aggregateByTime true`. Use `--aggregateByTime false` for an explicit false value.
Omitting a flag preserves the API default or required-field validation; JSON
inputs continue to use JSON booleans.

`hl capabilities` lists method names grouped by `info`, `ws`, and `exchange`.
Use `hl capabilities --json` for the full manifest, or `hl schema <family> <method>`
for the parameters of one method.

Core inherits only runtime paths, locale, proxy, and certificate settings; wallet keys
and other arbitrary environment variables are not forwarded to the detached process.

### Dependency security maintenance

Dependabot checks npm updates daily and GitHub Actions weekly on the default
branch. Routine npm version updates wait seven days; known-vulnerability security
updates do not use that cooldown. Updates arrive as reviewable PRs and are not
automatically merged. Signing SDK updates also require reviewing/regenerating
`api-manifest.json` and testing signing behavior.

`Dependency security` runs on PRs and daily on `main`. It audits the lockfile
without installing project dependencies, fails on high/critical advisories in
any scope and moderate-or-worse runtime advisories, and reviews dependency
changes in PRs. The same audit thresholds gate npm release publication. GitHub
Actions are pinned to commit SHAs and updated through Dependabot.

GitHub Dependabot alerts/security updates provide advisory alerts and patch PRs;
configure personal security-alert notifications in GitHub. The daily audit also
uses Actions failure notifications. Schedules and Dependabot configuration take
effect after these files reach the default branch. Make the security check jobs
required in branch protection to enforce them on merges.

Advisory scans and cooldowns cannot prove a new package is non-malicious. Review
upstream changes, especially signing, native addons, and install scripts; build
and test without wallet credentials. Do not automatically run newly proposed
package updates in a terminal containing production wallet keys. If a compromised
package executes with access to a key, patching alone does not revoke that key:
revoke affected agent credentials and handle master-wallet exposure separately.

Security review (2026-12-15): runtime dependency audit is clean. `pnpm.overrides`
pins `ws` 8.23.1 (pong-flood DoS fix, pulled in by viem) and `cross-spawn` 7.1.2
(Windows injection fixes, dev tooling only); remove each override once its parent
package ships the fix. Development tooling retains a moderate minimatch advisory
through typescript-eslint; it is not shipped in the CLI package. This review is a
focused code/dependency review, not a penetration test or a guarantee against
undisclosed upstream compromises.
