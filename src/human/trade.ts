import { formatPrice, formatSize } from "@nktkas/hyperliquid/utils"
import type { Asset } from "./markets.js"

export type Tif = "Gtc" | "Ioc" | "Alo"
export interface OrderWire {
  a: number
  b: boolean
  p: string
  s: string
  r: boolean
  t: { limit: { tif: Tif } }
}
const DECIMAL = /^(?:\d+(?:\.\d+)?|\.\d+)$/

function positive(text: string, label: string): number {
  if (!DECIMAL.test(text)) throw new Error(`${label} must be a positive number, got "${text}"`)
  const value = Number(text)
  if (!(value > 0)) throw new Error(`${label} must be greater than zero`)
  return value
}

/** USD notional written as 500usd (shell-safe) or a quoted '$500'. */
export function usdAmount(text: string): string | undefined {
  const match = /^\$(.+)$|^(.+?)usdc?$/i.exec(text)
  return match ? (match[1] ?? match[2]) : undefined
}
/** Units ("0.5") or USD notional ("500usd"); USD needs a reference price. */
export function parseSize(text: string, asset: Asset, reference?: string): string {
  const amount = usdAmount(text)
  const usd = amount !== undefined
  const value = positive(amount ?? text, "Size")
  if (usd) {
    if (!reference) throw new Error("A reference price is required for USD sizes")
    try {
      return formatSize(value / Number(reference), asset.szDecimals)
    } catch {
      throw new Error(`${text} is below the minimum size step for ${asset.name}`)
    }
  }
  const decimals = text.split(".")[1]?.length ?? 0
  if (decimals > asset.szDecimals)
    throw new Error(
      `${asset.name} sizes allow ${asset.szDecimals} decimal place${asset.szDecimals === 1 ? "" : "s"}; got ${text}`,
    )
  return formatSize(text, asset.szDecimals)
}

/** An explicit limit price must already be valid; never round it silently. */
export function parsePrice(text: string, asset: Asset): string {
  positive(text, "Price")
  let formatted: string
  try {
    formatted = formatPrice(text, asset.szDecimals, asset.kind)
  } catch {
    throw new Error(`Price ${text} is too small for ${asset.name}`)
  }
  if (Number(formatted) !== Number(text))
    throw new Error(
      `Invalid price ${text} for ${asset.name} (max 5 significant figures); nearest valid price is ${formatted}`,
    )
  return formatted
}

/** Aggressive IOC limit for a market order, bounded by the slippage percentage. */
export function marketPrice(reference: string, buy: boolean, slippage: number, asset: Asset): string {
  const px = Number(reference) * (1 + (buy ? slippage : -slippage) / 100)
  return formatPrice(px, asset.szDecimals, asset.kind)
}

export function parseSlippage(text: string): number {
  const value = positive(text.replace(/%$/, ""), "Slippage")
  if (value > 50) throw new Error("Slippage must be at most 50%")
  return value
}

export function parseTif(text: string | undefined): Tif | undefined {
  if (text === undefined) return undefined
  const tif = ({ gtc: "Gtc", ioc: "Ioc", alo: "Alo", post: "Alo" } as const)[text.toLowerCase() as "gtc"]
  if (!tif) throw new Error(`Unknown time in force "${text}"; use gtc, ioc or alo`)
  return tif
}

export function orderWire(asset: Asset, buy: boolean, size: string, price: string, tif: Tif, reduceOnly: boolean): OrderWire {
  return { a: asset.id, b: buy, p: price, s: size, r: reduceOnly, t: { limit: { tif } } }
}

type Status =
  | { resting: { oid: number } }
  | { filled: { totalSz: string; avgPx: string; oid: number } }
  | { error: string }
  | string
/** One readable line per order status in an exchange `order` response. */
export function orderResultLines(result: unknown): string[] {
  const statuses =
    (result as { response?: { data?: { statuses?: Status[] } } })?.response?.data?.statuses ?? []
  if (!statuses.length) return ["Submitted; no order status returned. Check hl orders."]
  return statuses.map((s) => {
    if (typeof s === "string") return s
    if ("filled" in s) return `Filled ${s.filled.totalSz} @ ${s.filled.avgPx} (oid ${s.filled.oid})`
    if ("resting" in s) return `Resting (oid ${s.resting.oid})`
    if ("error" in s) return `Rejected: ${s.error}`
    return JSON.stringify(s)
  })
}
