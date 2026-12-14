// Market metadata for the human-friendly commands: resolve what people type
// ("btc", "xyz:TSLA", "PURR/USDC", "@107") to Hyperliquid asset IDs.
export interface Asset {
  /** Wire name used by info requests (BTC, xyz:TSLA, PURR/USDC, @107). */
  coin: string
  /** Display name (spot pairs show BASE/QUOTE). */
  name: string
  id: number
  kind: "perp" | "spot"
  dex: string
  szDecimals: number
  maxLeverage?: number
  onlyIsolated?: boolean
}
export interface PerpMeta {
  universe: {
    name: string
    szDecimals: number
    maxLeverage?: number
    onlyIsolated?: boolean
    marginMode?: string
    isDelisted?: boolean
  }[]
}
export interface SpotMeta {
  tokens: { index: number; name: string; szDecimals: number }[]
  universe: { name: string; index: number; tokens: number[]; isDelisted?: boolean }[]
}
export interface Markets {
  dexs: string[]
  assets: Asset[]
}

export function buildMarkets(
  dexs: ({ name: string } | null)[],
  metas: PerpMeta[],
  spot: SpotMeta,
): Markets {
  const assets: Asset[] = []
  metas.forEach((meta, di) => {
    const dex = dexs[di]?.name ?? ""
    meta.universe.forEach((a, index) => {
      if (a.isDelisted) return
      const coin = !dex || a.name.includes(":") ? a.name : `${dex}:${a.name}`
      assets.push({
        coin,
        name: coin,
        id: di === 0 ? index : 100000 + di * 10000 + index,
        kind: "perp",
        dex,
        szDecimals: a.szDecimals,
        maxLeverage: a.maxLeverage,
        onlyIsolated:
          !!a.onlyIsolated || (a.marginMode !== undefined && a.marginMode !== "normal"),
      })
    })
  })
  const token = new Map(spot.tokens.map((t) => [t.index, t]))
  for (const pair of spot.universe) {
    const base = token.get(pair.tokens[0])
    const quote = token.get(pair.tokens[1])
    if (pair.isDelisted || !base || !quote) continue
    assets.push({
      coin: pair.name,
      name: `${base.name}/${quote.name}`,
      id: 10000 + pair.index,
      kind: "spot",
      dex: "",
      szDecimals: base.szDecimals,
    })
  }
  return { dexs: dexs.map((d) => d?.name ?? ""), assets }
}

/**
 * Exact names win; otherwise a unique case-insensitive match. Perps are
 * preferred over spot pairs because a bare symbol (BTC) means the perp.
 */
export function findAsset(markets: Markets, input: string): Asset {
  const text = input.trim()
  if (!text) throw new Error("Market name required, for example BTC or xyz:TSLA")
  const exact = markets.assets.filter((a) => a.coin === text || a.name === text)
  if (exact.length) return exact.find((a) => a.kind === "perp") ?? exact[0]
  const lower = text.toLowerCase()
  const loose = markets.assets.filter(
    (a) => a.coin.toLowerCase() === lower || a.name.toLowerCase() === lower,
  )
  const perps = loose.filter((a) => a.kind === "perp")
  if (perps.length === 1) return perps[0]
  if (!perps.length && loose.length === 1) return loose[0]
  if (loose.length > 1)
    throw new Error(
      `"${input}" matches ${loose.map((a) => a.name).join(", ")}; use the exact name`,
    )
  throw new Error(
    `Unknown market "${input}". Run hl markets (or hl markets --spot) to list names`,
  )
}
