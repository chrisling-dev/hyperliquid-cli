// Human-friendly shortcuts over the API mappings. Every command returns both a
// readable text view and the structured data shown with --json.
import { userOf, type HumanApi } from "./api.js"
import { findAsset, type Asset } from "./markets.js"
import {
  marketPrice,
  orderResultLines,
  orderWire,
  parsePrice,
  parseSize,
  parseSlippage,
  parseTif,
  type OrderWire,
} from "./trade.js"
import { bold, compact, dim, percent, price, signed, table, usd } from "./view.js"
import { formatSize } from "@nktkas/hyperliquid/utils"

export interface Result {
  text: string
  json: unknown
}
/** Asks before a signed action; returns false to abort. */
export type Confirm = (summary: string) => Promise<boolean>
export interface WriteOptions {
  yes?: boolean
  dryRun?: boolean
}
const DEFAULT_SLIPPAGE = "1"

interface AssetCtx {
  markPx: string
  midPx?: string | null
  prevDayPx: string
  dayNtlVlm: string
  funding?: string
  openInterest?: string
}
interface Position {
  coin: string
  szi: string
  entryPx: string
  positionValue: string
  unrealizedPnl: string
  returnOnEquity: string
  liquidationPx: string | null
  leverage: { type: string; value: number }
}
interface MarginSummary {
  accountValue: string
  totalMarginUsed: string
  totalNtlPos: string
}
interface PerpState {
  assetPositions: { position: Position }[]
  marginSummary: MarginSummary
  withdrawable: string
}
interface OpenOrder {
  coin: string
  side: "B" | "A"
  sz: string
  limitPx: string
  oid: number
  timestamp: number
  orderType?: string
  triggerPx?: string
  isTrigger?: boolean
  reduceOnly?: boolean
}
interface Fill {
  coin: string
  px: string
  sz: string
  side: string
  dir: string
  time: number
  fee: string
  closedPnl: string
}

const change = (ctx: AssetCtx) =>
  Number(ctx.prevDayPx) ? (Number(ctx.markPx) / Number(ctx.prevDayPx) - 1) * 100 : 0
const time = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 19)

// ---------- market data ----------

export async function prices(api: HumanApi, coins: string[]): Promise<Result> {
  if (!coins.length) throw new Error("Name at least one market, for example: hl price BTC ETH")
  const [markets, mids] = await Promise.all([
    api.markets(),
    api.info<Record<string, string>>({ type: "allMids", dex: "ALL_DEXS" }),
  ])
  const rows = coins.map((input) => {
    const asset = findAsset(markets, input)
    const mid = mids[asset.coin]
    if (mid === undefined) throw new Error(`No mid price for ${asset.name} right now`)
    return { coin: asset.name, mid }
  })
  return {
    json: rows,
    text: table(
      [{ header: "MARKET" }, { header: "MID", align: "right" }],
      rows.map((r) => [r.coin, price(r.mid)]),
    ),
  }
}

export async function markets(
  api: HumanApi,
  opts: { spot?: boolean; dex?: string; limit?: string; sort?: string },
): Promise<Result> {
  const limit = opts.limit === undefined ? Infinity : Number(opts.limit)
  if (!Number.isInteger(limit) && limit !== Infinity) throw new Error("--limit must be an integer")
  const sort = opts.sort ?? "volume"
  if (!["volume", "change", "name", "funding", "oi"].includes(sort))
    throw new Error("--sort must be volume, change, funding, oi or name")
  if (opts.spot) {
    const [meta, ctxs] = await api.info<
      [
        { tokens: { index: number; name: string }[]; universe: { name: string; tokens: number[] }[] },
        (AssetCtx & { coin: string })[],
      ]
    >({ type: "spotMetaAndAssetCtxs" })
    const token = new Map(meta.tokens.map((t) => [t.index, t.name]))
    const names = new Map(
      meta.universe.map((u) => [u.name, u.tokens.map((t) => token.get(t)).join("/")]),
    )
    const rows = ctxs
      .filter((c) => Number(c.dayNtlVlm) > 0 || Number(c.markPx) > 0)
      .map((c) => ({
        market: names.get(c.coin) ?? c.coin,
        coin: c.coin,
        price: c.midPx ?? c.markPx,
        change24h: change(c),
        volume24h: Number(c.dayNtlVlm),
      }))
    order(rows, sort)
    const shown = rows.slice(0, limit)
    return {
      json: shown,
      text: table(
        [
          { header: "PAIR" },
          { header: "PRICE", align: "right" },
          { header: "24H", align: "right" },
          { header: "VOLUME", align: "right" },
        ],
        shown.map((r) => [
          r.market,
          price(r.price),
          signed(r.change24h, percent(r.change24h)),
          compact(r.volume24h),
        ]),
      ),
    }
  }
  const [meta, ctxs] = await api.info<
    [
      { universe: { name: string; maxLeverage: number; isDelisted?: boolean }[] },
      AssetCtx[],
    ]
  >({ type: "metaAndAssetCtxs", ...(opts.dex ? { dex: opts.dex } : {}) })
  const rows = meta.universe
    .map((u, i) => ({ u, c: ctxs[i] }))
    .filter(({ u, c }) => c && !u.isDelisted)
    .map(({ u, c }) => ({
      market: u.name,
      price: c.midPx ?? c.markPx,
      change24h: change(c),
      volume24h: Number(c.dayNtlVlm),
      fundingHourly: Number(c.funding ?? 0) * 100,
      openInterestUsd: Number(c.openInterest ?? 0) * Number(c.markPx),
      maxLeverage: u.maxLeverage,
    }))
  order(rows, sort)
  const shown = rows.slice(0, limit)
  return {
    json: shown,
    text: table(
      [
        { header: "MARKET" },
        { header: "PRICE", align: "right" },
        { header: "24H", align: "right" },
        { header: "VOLUME", align: "right" },
        { header: "FUNDING/H", align: "right" },
        { header: "OI", align: "right" },
        { header: "MAX LEV", align: "right" },
      ],
      shown.map((r) => [
        r.market,
        price(r.price),
        signed(r.change24h, percent(r.change24h)),
        compact(r.volume24h),
        signed(r.fundingHourly, percent(r.fundingHourly, 4)),
        compact(r.openInterestUsd),
        `${r.maxLeverage}x`,
      ]),
    ),
  }
}
function order(
  rows: { market: string; change24h: number; volume24h: number; fundingHourly?: number; openInterestUsd?: number }[],
  sort: string,
) {
  const key = {
    volume: (r: (typeof rows)[0]) => -r.volume24h,
    change: (r: (typeof rows)[0]) => -r.change24h,
    funding: (r: (typeof rows)[0]) => -(r.fundingHourly ?? 0),
    oi: (r: (typeof rows)[0]) => -(r.openInterestUsd ?? 0),
    name: () => 0,
  }[sort as "volume"]
  rows.sort((a, b) => key(a) - key(b) || a.market.localeCompare(b.market))
}

interface Level {
  px: string
  sz: string
  n: number
}
async function topOfBook(api: HumanApi, asset: Asset) {
  const book = await api.info<{ levels: [Level[], Level[]] } | null>({ type: "l2Book", coin: asset.coin })
  const bid = book?.levels[0][0]?.px
  const ask = book?.levels[1][0]?.px
  return { bid, ask, levels: book?.levels ?? [[], []] }
}

export async function book(api: HumanApi, coin: string, depthText = "10"): Promise<Result> {
  const depth = Number(depthText)
  if (!Number.isInteger(depth) || depth < 1 || depth > 20) throw new Error("--depth must be 1 to 20")
  const asset = findAsset(await api.markets(), coin)
  const { bid, ask, levels } = await topOfBook(api, asset)
  const bids = levels[0].slice(0, depth)
  const asks = levels[1].slice(0, depth)
  const cumulative = (side: Level[]) => {
    let total = 0
    return side.map((l) => [price(l.px), l.sz, String(+(total += Number(l.sz)).toFixed(asset.szDecimals)), String(l.n)])
  }
  const askRows = cumulative(asks).reverse().map((r) => [r[0], ...r.slice(1)].map((c, i) => (i === 0 ? signed(-1, c) : c)))
  const bidRows = cumulative(bids).map((r) => r.map((c, i) => (i === 0 ? signed(1, c) : c)))
  const decimals = Math.max(...[bid, ask].map((p) => p?.split(".")[1]?.length ?? 0))
  const gap = bid && ask ? Number(ask) - Number(bid) : undefined
  const spread =
    gap === undefined ? "one-sided book" : `spread ${gap.toFixed(decimals)} (${((gap / Number(ask)) * 100).toFixed(3)}%)`
  const cols = [
    { header: "PRICE", align: "right" as const },
    { header: "SIZE", align: "right" as const },
    { header: "TOTAL", align: "right" as const },
    { header: "ORDERS", align: "right" as const },
  ]
  const lines = table(cols, [...askRows, ...bidRows]).split("\n")
  lines.splice(1 + askRows.length, 0, dim(spread))
  return {
    json: { coin: asset.name, bids, asks },
    text: [bold(asset.name), ...lines].join("\n"),
  }
}

// ---------- account ----------

async function perpStates(api: HumanApi, user: string) {
  const { dexs } = await api.markets()
  const states = await Promise.all(
    dexs.map((dex) => api.info<PerpState | null>({ type: "clearinghouseState", user, ...(dex ? { dex } : {}) })),
  )
  return dexs.map((dex, i) => ({ dex, state: states[i] }))
}

export async function positions(api: HumanApi, user?: string): Promise<Result> {
  const address = userOf(api, user)
  const rows = (await perpStates(api, address)).flatMap(({ state }) =>
    (state?.assetPositions ?? []).map(({ position: p }) => p).filter((p) => Number(p.szi) !== 0),
  )
  if (!rows.length) return { json: [], text: "No open positions." }
  return {
    json: rows,
    text: table(
      [
        { header: "MARKET" },
        { header: "SIDE" },
        { header: "SIZE", align: "right" },
        { header: "ENTRY", align: "right" },
        { header: "MARK", align: "right" },
        { header: "VALUE", align: "right" },
        { header: "PNL", align: "right" },
        { header: "ROE", align: "right" },
        { header: "LIQ", align: "right" },
        { header: "LEV", align: "right" },
      ],
      rows.map((p) => {
        const size = Number(p.szi)
        const pnl = Number(p.unrealizedPnl)
        const roe = Number(p.returnOnEquity) * 100
        return [
          p.coin,
          size > 0 ? signed(1, "LONG") : signed(-1, "SHORT"),
          String(Math.abs(size)),
          price(p.entryPx),
          price(+(Number(p.positionValue) / Math.abs(size)).toPrecision(6)),
          usd(p.positionValue),
          signed(pnl, usd(pnl)),
          signed(roe, percent(roe)),
          p.liquidationPx ? price(Number(p.liquidationPx).toPrecision(6)) : "-",
          `${p.leverage.value}x ${p.leverage.type}`,
        ]
      }),
    ),
  }
}

export async function balances(api: HumanApi, user?: string): Promise<Result> {
  const address = userOf(api, user)
  const [perps, spot] = await Promise.all([
    perpStates(api, address),
    api.info<{ balances: { coin: string; total: string; hold: string; entryNtl: string }[] }>({
      type: "spotClearinghouseState",
      user: address,
    }),
  ])
  const accounts = perps
    .filter(({ dex, state }) => state && (!dex || Number(state.marginSummary.accountValue) !== 0))
    .map(({ dex, state }) => ({
      dex: dex || "main",
      accountValue: state!.marginSummary.accountValue,
      marginUsed: state!.marginSummary.totalMarginUsed,
      withdrawable: state!.withdrawable,
    }))
  const tokens = spot.balances.filter((b) => Number(b.total) !== 0)
  const text = [
    bold("Perps"),
    table(
      [
        { header: "DEX" },
        { header: "ACCOUNT VALUE", align: "right" },
        { header: "MARGIN USED", align: "right" },
        { header: "WITHDRAWABLE", align: "right" },
      ],
      accounts.map((a) => [a.dex, usd(a.accountValue), usd(a.marginUsed), usd(a.withdrawable)]),
    ),
    "",
    bold("Spot"),
    tokens.length
      ? table(
          [{ header: "TOKEN" }, { header: "TOTAL", align: "right" }, { header: "IN ORDERS", align: "right" }],
          tokens.map((b) => [b.coin, b.total, b.hold]),
        )
      : "No spot balances.",
  ].join("\n")
  return { json: { perps: accounts, spot: tokens }, text }
}

async function openOrders(api: HumanApi, user: string): Promise<OpenOrder[]> {
  const { dexs } = await api.markets()
  const lists = await Promise.all(
    dexs.map((dex) => api.info<OpenOrder[]>({ type: "frontendOpenOrders", user, ...(dex ? { dex } : {}) })),
  )
  const seen = new Set<number>()
  return lists.flat().filter((o) => !seen.has(o.oid) && seen.add(o.oid))
}

export async function orders(api: HumanApi, opts: { user?: string; coin?: string }): Promise<Result> {
  const address = userOf(api, opts.user)
  let rows = await openOrders(api, address)
  if (opts.coin) {
    const asset = findAsset(await api.markets(), opts.coin)
    rows = rows.filter((o) => o.coin === asset.coin)
  }
  if (!rows.length) return { json: [], text: "No open orders." }
  return {
    json: rows,
    text: table(
      [
        { header: "OID", align: "right" },
        { header: "MARKET" },
        { header: "SIDE" },
        { header: "SIZE", align: "right" },
        { header: "PRICE", align: "right" },
        { header: "TYPE" },
        { header: "TRIGGER", align: "right" },
        { header: "PLACED" },
      ],
      rows.map((o) => [
        String(o.oid),
        o.coin,
        o.side === "B" ? signed(1, "BUY") : signed(-1, "SELL"),
        o.sz,
        price(o.limitPx),
        `${o.orderType ?? "Limit"}${o.reduceOnly ? " RO" : ""}`,
        o.isTrigger ? price(o.triggerPx) : "",
        time(o.timestamp),
      ]),
    ),
  }
}

export async function fills(api: HumanApi, opts: { user?: string; limit?: string }): Promise<Result> {
  const limit = Number(opts.limit ?? "20")
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer")
  const rows = (await api.info<Fill[]>({ type: "userFills", user: userOf(api, opts.user) })).slice(0, limit)
  if (!rows.length) return { json: [], text: "No fills." }
  return {
    json: rows,
    text: table(
      [
        { header: "TIME (UTC)" },
        { header: "MARKET" },
        { header: "DIRECTION" },
        { header: "SIZE", align: "right" },
        { header: "PRICE", align: "right" },
        { header: "FEE", align: "right" },
        { header: "CLOSED PNL", align: "right" },
      ],
      rows.map((f) => [
        time(f.time),
        f.coin,
        f.dir,
        f.sz,
        price(f.px),
        f.fee,
        Number(f.closedPnl) ? signed(Number(f.closedPnl), usd(f.closedPnl)) : "",
      ]),
    ),
  }
}

// ---------- trading ----------

async function submit(
  api: HumanApi,
  name: string,
  params: Record<string, unknown>,
  summary: string,
  opts: WriteOptions,
  confirm: Confirm,
): Promise<Result | undefined> {
  api.check(name, params)
  if (opts.dryRun)
    return {
      json: { action: name, params, network: api.config.testnet ? "testnet" : "mainnet" },
      text: `${summary}\n${dim("Dry run: nothing was signed or sent.")}\n${JSON.stringify(params)}`,
    }
  if (!opts.yes && !(await confirm(summary))) return { json: { aborted: true }, text: "Aborted." }
  return undefined
}
const network = (api: HumanApi) =>
  `${api.config.testnet ? "TESTNET" : "MAINNET"}${api.config.account ? ` · ${api.config.account.alias}` : ""}`

export interface OrderOptions extends WriteOptions {
  tif?: string
  reduceOnly?: boolean
  slippage?: string
}
export async function placeOrder(
  api: HumanApi,
  buy: boolean,
  sizeText: string,
  coin: string,
  priceText: string | undefined,
  opts: OrderOptions,
  confirm: Confirm,
): Promise<Result> {
  const asset = findAsset(await api.markets(), coin)
  if (opts.reduceOnly && asset.kind === "spot") throw new Error("Reduce-only applies to perps only")
  const market = priceText === undefined || ["m", "market"].includes(priceText.toLowerCase())
  if (market && opts.tif) throw new Error("--tif applies to limit orders; give a price")
  const slippage = parseSlippage(opts.slippage ?? DEFAULT_SLIPPAGE)
  const quote = market ? await topOfBook(api, asset) : undefined
  const reference = buy ? quote?.ask : quote?.bid
  if (quote && !reference) throw new Error(`No ${buy ? "asks" : "bids"} on the ${asset.name} book`)
  const px = market ? marketPrice(reference!, buy, slippage, asset) : parsePrice(priceText!, asset)
  const size = parseSize(sizeText, asset, market ? reference : px)
  const tif = market ? "Ioc" : (parseTif(opts.tif) ?? "Gtc")
  const wire = orderWire(asset, buy, size, px, tif, !!opts.reduceOnly)
  const notional = Number(size) * Number(market ? reference : px)
  const summary = `${network(api)}\n${buy ? signed(1, "BUY") : signed(-1, "SELL")} ${size} ${asset.name} ${
    market ? `at market (limit ${px}, ${slippage}% slippage)` : `@ ${px} ${tif.toUpperCase()}`
  }${opts.reduceOnly ? " reduce-only" : ""} · ≈${usd(notional)}`
  return sendOrder(api, [wire], summary, opts, confirm)
}

async function sendOrder(api: HumanApi, wires: OrderWire[], summary: string, opts: WriteOptions, confirm: Confirm) {
  const params = { orders: wires, grouping: "na" }
  const early = await submit(api, "order", params, summary, opts, confirm)
  if (early) return early
  const result = await api.exchange("order", params)
  return { json: result, text: orderResultLines(result).join("\n") }
}

export async function closePosition(
  api: HumanApi,
  coin: string,
  amount: string | undefined,
  opts: WriteOptions & { slippage?: string; price?: string },
  confirm: Confirm,
): Promise<Result> {
  const asset = findAsset(await api.markets(), coin)
  if (asset.kind !== "perp") throw new Error("close applies to perp positions; sell spot balances with hl sell")
  const user = userOf(api)
  const state = await api.info<PerpState | null>({
    type: "clearinghouseState",
    user,
    ...(asset.dex ? { dex: asset.dex } : {}),
  })
  const position = state?.assetPositions.find((p) => p.position.coin === asset.coin)?.position
  const szi = Number(position?.szi ?? 0)
  if (!szi) throw new Error(`No open ${asset.name} position`)
  const buy = szi < 0
  let size = String(Math.abs(szi))
  if (amount) {
    if (amount.endsWith("%")) {
      const pct = Number(amount.slice(0, -1))
      if (!(pct > 0 && pct <= 100)) throw new Error("Close percentage must be above 0% and at most 100%")
      size = formatSize((Math.abs(szi) * pct) / 100, asset.szDecimals)
    } else size = parseSize(amount, asset)
    if (Number(size) > Math.abs(szi)) throw new Error(`Size exceeds the ${Math.abs(szi)} ${asset.name} position`)
  }
  return placeOrder(api, buy, size, asset.coin, opts.price, { ...opts, reduceOnly: true }, confirm)
}

export async function cancelOrders(
  api: HumanApi,
  oids: string[],
  opts: WriteOptions & { coin?: string; all?: boolean },
  confirm: Confirm,
): Promise<Result> {
  if (!oids.length && !opts.coin && !opts.all)
    throw new Error("Give order IDs, --coin <market> or --all. List orders with hl orders")
  if (opts.all && (oids.length || opts.coin)) throw new Error("--all cannot be combined with order IDs or --coin")
  const markets = await api.markets()
  const open = await openOrders(api, userOf(api))
  const wanted = new Set(oids.map((o) => {
    if (!/^\d+$/.test(o)) throw new Error(`Order ID must be a number, got "${o}"`)
    return Number(o)
  }))
  const coin = opts.coin ? findAsset(markets, opts.coin).coin : undefined
  const targets = open.filter(
    (o) => opts.all || (wanted.size ? wanted.has(o.oid) : true) && (!coin || o.coin === coin),
  )
  const missing = [...wanted].filter((oid) => !targets.some((o) => o.oid === oid))
  if (missing.length) throw new Error(`Not an open order: ${missing.join(", ")}`)
  if (!targets.length) return { json: { cancelled: 0 }, text: "No matching open orders." }
  // One signed action per DEX keeps HIP-3 venues independent of each other.
  const groups = new Map<string, { a: number; o: number }[]>()
  for (const o of targets) {
    const asset = findAsset(markets, o.coin)
    groups.set(asset.dex, [...(groups.get(asset.dex) ?? []), { a: asset.id, o: o.oid }])
  }
  const summary = `${network(api)}\nCancel ${targets.length} order${targets.length === 1 ? "" : "s"}: ${targets
    .map((o) => `${o.coin} #${o.oid}`)
    .join(", ")}`
  const early = await submit(api, "cancel", { cancels: [...groups.values()].flat() }, summary, opts, confirm)
  if (early) return early
  const results: unknown[] = []
  const lines: string[] = []
  for (const cancels of groups.values()) {
    const result = await api.exchange("cancel", { cancels })
    results.push(result)
    const statuses =
      (result as { response?: { data?: { statuses?: unknown[] } } })?.response?.data?.statuses ?? []
    statuses.forEach((s, i) =>
      lines.push(
        s === "success" ? `Cancelled #${cancels[i].o}` : `#${cancels[i].o}: ${JSON.stringify(s)}`,
      ),
    )
  }
  return { json: results, text: lines.join("\n") }
}

export async function setLeverage(
  api: HumanApi,
  coin: string,
  leverageText: string,
  opts: WriteOptions & { isolated?: boolean },
  confirm: Confirm,
): Promise<Result> {
  const asset = findAsset(await api.markets(), coin)
  if (asset.kind !== "perp") throw new Error("Leverage applies to perps only")
  const leverage = Number(leverageText.replace(/x$/i, ""))
  if (!Number.isInteger(leverage) || leverage < 1) throw new Error("Leverage must be a whole number, for example 5")
  if (asset.maxLeverage && leverage > asset.maxLeverage)
    throw new Error(`${asset.name} allows at most ${asset.maxLeverage}x`)
  const isCross = !opts.isolated && !asset.onlyIsolated
  const params = { asset: asset.id, isCross, leverage }
  const summary = `${network(api)}\nSet ${asset.name} leverage to ${leverage}x ${isCross ? "cross" : "isolated"}`
  const early = await submit(api, "updateLeverage", params, summary, opts, confirm)
  if (early) return early
  const result = await api.exchange("updateLeverage", params)
  return { json: result, text: `${asset.name} leverage set to ${leverage}x ${isCross ? "cross" : "isolated"}.` }
}
