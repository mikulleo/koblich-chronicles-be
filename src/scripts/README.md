# Bulk chart + trade importer

Turns a folder of MarketSurge screenshots into Charts — and the buy/sell that goes with them
into Trades — instead of creating each one by hand in the admin.

## TL;DR

```bash
# 1. Drop screenshots into charts-inbox/ named YYYYMMDD_TICKER_timeframe[_an].png
# 2. Write a prefilled template (.md) for every ticker-day:
pnpm import-charts charts-inbox init
# 3. Fill in the templates, then check what would happen (reads the DB, writes nothing):
pnpm import-charts charts-inbox dry-run
# 4. Do it for real:
pnpm import-charts charts-inbox move
```

## Filename convention (strict)

```
20260622_AAPL_daily.png       base chart
20260622_AAPL_daily_an.png    annotated version -> attached to the base chart above
```

- `YYYYMMDD` — chart date (stored as 14:00 Prague time)
- `TICKER` — looked up in `tickers`, **auto-created** (name = symbol) if missing
- `timeframe` — one of `daily | weekly | monthly | intraday | other`
- `_an` — optional suffix marking the annotated image

Anything that doesn't match is skipped and listed in the summary at the end.

## The template (sidecar .md) — one per ticker-day

`init` writes `20260622_AAPL.md` for every ticker-day — one file covering all of that day's
charts (daily, weekly, …). Existing ones are never overwritten. Sections:

| Section                                        | Notes                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Setup / Entry`, `Trend`, `Fundamentals`, `Other` | Free text. Blank ones get drafted by AI vision unless you run with `no-ai`.     |
| `Chart Role`                                   | `entry · management · stopAdjustment · exit · analysis · context · reference`. Blank → `entry` (buys only), `exit` (sells only), `management` (both), `reference` (no trade). |
| `Tags`                                         | Comma-separated, **must already exist** (case-insensitive). The template lists them. |
| `Trades`                                       | The day's fills — see below. Blank `action` = charts only.                         |

Text inside `<!-- -->` is help text and is ignored.

### Shared vs. per-timeframe

Everything above the first `# daily` / `# weekly` / … heading applies to **every** chart of the day.
To give one chart its own text, put the section under that chart's heading at the bottom:

```
## Setup / Entry
Flat base breakout on volume          <- daily and weekly

## Tags
Flat base

# daily
## Trend
Above rising 10/21-day                <- daily only (replaces any shared Trend)

# weekly
## Tags
Handle                                <- weekly gets Flat base + Handle
```

A section under a timeframe **replaces** the shared one for that chart; `Tags` there are **added**.
`Trades` always stays in the shared part.

Old per-chart sidecars (`20260622_AAPL_daily.md`) are no longer read; the importer stops that
ticker-day and asks you to move the content into the day file.

### Trades

One block per fill, **in the order they happened** that day. Every `action:` line starts a new
block, so copy the block for each extra fill:

```
action: sell
price: 187.49
size: 100
reason: other
notes: back to the pivot

action: buy
price: 181.90
size: 12
stop: 178.10
```

- **buy** opens a new long trade. `shares = floor($100,000 equity × size% / price)` —
  e.g. size 7.2 @ 100.98 → 71 shares. Each buy is its own trade (adds included).
- **sell** exits from the ticker's open trades **oldest first (FIFO)**: the oldest is closed
  fully before the next is touched, so one sell can close several trades and leave the last
  one partial. `shares = round(original shares of those trades × size%)`; `size: 100` sells
  everything left.
- Fills are applied in order, so a flip (sell → re-buy), partial + add, or several buys all work,
  and a sell only draws from trades that were open at that point.
- Optional `shares: N` replaces `size` (e.g. selling exactly the shares that close two trades).
- Optional `trade: 583, 590` (sell) uses only those trades, in that order, instead of FIFO.
- Optional `notes: …` → the trade's notes (buy) or the exit's notes (sell).
- `reason` (sell): `strength | stop | backstop | violation | other`. All fills are stamped 14:00 Prague
  on the file's date.

Each trade touched that day gets one write (a new trade is created together with any exits it got
the same day), and all of the day's charts are linked to it in `relatedCharts`.
Files are processed oldest-first, so a buy and a later sell can go in the same batch.

Equity defaults to $100,000 (`IMPORT_EQUITY=120000` to change). New trades store
`targetPositionSize` $25,000 for their normalized metrics (`IMPORT_POSITION_SIZE`).

## Flags

`payload run` strips `--flags`, so pass them as bare words (or via the env var).

| Word          | Env                  | Effect                                                         |
| ------------- | -------------------- | -------------------------------------------------------------- |
| `init`        | `IMPORT_INIT`        | Write templates only, import nothing                           |
| `dry-run`     | `IMPORT_DRY_RUN`     | Validate + print charts, computed shares and the trades each sell hits; no writes, no AI |
| `no-ai`       | `IMPORT_NO_AI`       | Skip AI pre-fill (sidecar / blank only)                        |
| `move`        | `IMPORT_MOVE`        | Move imported files (incl. .md) into `charts-inbox/processed/` |
| `no-new-tags` | `IMPORT_NO_NEW_TAGS` | Don't create new tags from AI suggestions                      |

## Safety

- Each ticker-day is validated in full (sidecar, tags, trade math, which trades each sell hits)
  before anything is written; one bad file skips only its own ticker-day.
- If a trade write fails after the charts were created, the summary names the chart IDs and
  which trade writes already went through, so the rest can be finished in the admin.
- After writing trades, the importer asks the server (`PAYLOAD_SERVER_URL`) to rebuild its cached
  trade stats; if that fails they refresh at 10:00 or on the next trade save.
- Ticker `chartsCount`, `keyboardNavId`, `displayTitle` and the trade metrics (risk, P/L, R,
  status) are maintained by the existing collection hooks — the importer doesn't touch them.
