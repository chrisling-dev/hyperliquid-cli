import { describe, expect, it, vi } from "vitest"
import type { HumanApi } from "./api.js"
import { buildMarkets, findAsset } from "./markets.js"
import {
  book,
  cancelOrders,
  closePosition,
  markets,
  placeOrder,
  positions,
  prices,
  setLeverage,
} from "./commands.js"
import { marketPrice, orderResultLines, parsePrice, parseSize, usdAmount } from "./trade.js"
import { plain, table } from "./view.js"

const USER = "0x0000000000000000000000000000000000000001"
const metas = buildMarkets(
  [null, { name: "xyz" }],
  [
    { universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, { name: "ETH", szDecimals: 4, maxLeverage: 25 }, { name: "OLD", szDecimals: 0, isDelisted: true }] },
    { universe: [{ name: "xyz:TSLA", szDecimals: 3, maxLeverage: 10, onlyIsolated: true }] },
  ],
  {
    tokens: [{ index: 0, name: "USDC", szDecimals: 8 }, { index: 1, name: "PURR", szDecimals: 0 }, { index: 2, name: "BTC", szDecimals: 5 }],
    universe: [{ name: "PURR/USDC", index: 0, tokens: [1, 0] }, { name: "@1", index: 1, tokens: [2, 0] }],
  },
)
const position = (coin: string, szi: string) => ({
  position: { coin, szi, entryPx: "100", positionValue: "1000", unrealizedPnl: "5", returnOnEquity: "0.1", liquidationPx: null, leverage: { type: "cross", value: 5 } },
})
function mockApi(info: Record<string, unknown> = {}, walletAddress: string | null = USER) {
  const exchange = vi.fn(async (name: string, params: Record<string, unknown>) =>
    name === "cancel"
      ? { status: "ok", response: { data: { statuses: (params.cancels as unknown[]).map(() => "success") } } }
      : { status: "ok", response: { data: { statuses: [{ filled: { totalSz: "0.01", avgPx: "100", oid: 9 } }] } } },
  )
  const request = vi.fn(async (body: Record<string, unknown>) => {
    const key = body.type === "clearinghouseState" ? `clearinghouseState:${body.dex ?? ""}` : body.type === "frontendOpenOrders" ? `frontendOpenOrders:${body.dex ?? ""}` : String(body.type)
    return info[key] ?? null
  })
  const api: HumanApi = {
    config: { testnet: true, walletAddress: (walletAddress ?? undefined) as `0x${string}` | undefined, account: { alias: "t", type: "master" } },
    info: request as HumanApi["info"],
    exchange,
    check: vi.fn(),
    markets: async () => metas,
  }
  return { api, exchange, request }
}
const yes = async () => true
const bookOf = (bid: string, ask: string) => ({ levels: [[{ px: bid, sz: "1", n: 1 }, { px: String(Number(bid) - 1), sz: "2", n: 3 }], [{ px: ask, sz: "1.5", n: 2 }]] })

describe("market resolution", () => {
  it("resolves perps, HIP-3 and spot names case-insensitively and computes asset IDs", () => {
    expect(findAsset(metas, "btc")).toMatchObject({ id: 0, kind: "perp" })
    expect(findAsset(metas, "BTC")).toMatchObject({ kind: "perp" })
    expect(findAsset(metas, "xyz:tsla")).toMatchObject({ id: 110000, dex: "xyz", onlyIsolated: true })
    expect(findAsset(metas, "purr/usdc")).toMatchObject({ id: 10000, kind: "spot" })
    expect(findAsset(metas, "BTC/USDC")).toMatchObject({ id: 10001, coin: "@1" })
    expect(findAsset(metas, "@1")).toMatchObject({ name: "BTC/USDC" })
    expect(() => findAsset(metas, "OLD")).toThrow(/Unknown market/)
    expect(() => findAsset(metas, "nope")).toThrow(/hl markets/)
  })
})

describe("sizes and prices", () => {
  const btc = findAsset(metas, "BTC")
  it("accepts units within size decimals and shell-safe USD notionals", () => {
    expect(parseSize("0.01", btc)).toBe("0.01")
    expect(() => parseSize("0.000001", btc)).toThrow(/5 decimal places/)
    expect(usdAmount("500usd")).toBe("500")
    expect(usdAmount("$500")).toBe("500")
    expect(usdAmount("25USDC")).toBe("25")
    expect(usdAmount("0.5")).toBeUndefined()
    expect(parseSize("500usd", btc, "50000")).toBe("0.01")
    expect(() => parseSize("0.0001usd", btc, "50000")).toThrow(/minimum size/)
    expect(() => parseSize("0", btc)).toThrow(/greater than zero/)
    expect(() => parseSize("-1", btc)).toThrow(/positive number/)
  })
  it("rejects invalid limit precision instead of rounding it", () => {
    expect(parsePrice("50000", btc)).toBe("50000")
    expect(() => parsePrice("50000.5", btc)).toThrow(/nearest valid price is 50000/)
  })
  it("bounds market orders by slippage on the correct side", () => {
    expect(marketPrice("50000", true, 1, btc)).toBe("50500")
    expect(marketPrice("50000", false, 1, btc)).toBe("49500")
  })
  it("summarizes order statuses", () => {
    expect(orderResultLines({ response: { data: { statuses: [{ resting: { oid: 1 } }, { error: "Insufficient margin" }] } } })).toEqual(["Resting (oid 1)", "Rejected: Insufficient margin"])
  })
})

describe("reads", () => {
  it("prices resolve names against all-DEX mids", async () => {
    const { api } = mockApi({ allMids: { BTC: "50000", "xyz:TSLA": "400", "@1": "49990" } })
    const result = await prices(api, ["btc", "xyz:TSLA", "BTC/USDC"])
    expect(result.json).toEqual([{ coin: "BTC", mid: "50000" }, { coin: "xyz:TSLA", mid: "400" }, { coin: "BTC/USDC", mid: "49990" }])
  })
  it("markets sorts by volume and skips delisted rows", async () => {
    const ctx = (vol: string) => ({ markPx: "10", prevDayPx: "8", dayNtlVlm: vol, funding: "0.0001", openInterest: "5" })
    const { api } = mockApi({ metaAndAssetCtxs: [{ universe: [{ name: "A", maxLeverage: 3 }, { name: "B", maxLeverage: 5 }, { name: "C", maxLeverage: 5, isDelisted: true }] }, [ctx("1"), ctx("9"), ctx("99")]] })
    const rows = (await markets(api, {})).json as { market: string; change24h: number; openInterestUsd: number }[]
    expect(rows.map((r) => r.market)).toEqual(["B", "A"])
    expect(rows[0]).toMatchObject({ change24h: 25, openInterestUsd: 50 })
  })
  it("book puts the spread between asks and bids", async () => {
    const { api } = mockApi({ l2Book: bookOf("100", "101") })
    const lines = plain((await book(api, "BTC")).text).split("\n")
    expect(lines[0]).toBe("BTC")
    expect(lines[3]).toMatch(/spread 1 \(0\.990%\)/)
  })
  it("positions span every DEX and require an address", async () => {
    const { api, request } = mockApi({ "clearinghouseState:": { assetPositions: [position("BTC", "0.5")] }, "clearinghouseState:xyz": { assetPositions: [position("xyz:TSLA", "-2"), position("xyz:X", "0")] } })
    expect((await positions(api)).json).toHaveLength(2)
    expect(request).toHaveBeenCalledWith({ type: "clearinghouseState", user: USER, dex: "xyz" })
    await expect(positions(mockApi({}, null).api)).rejects.toThrow(/No account selected/)
  })
  it("tables align with colors stripped", () => {
    expect(table([{ header: "A" }, { header: "N", align: "right" }], [["x", "1"], ["yy", "22"]])).toBe("A    N\nx    1\nyy  22")
  })
})

describe("writes", () => {
  it("market buy uses the ask plus slippage as an IOC limit", async () => {
    const { api, exchange } = mockApi({ l2Book: bookOf("49990", "50000") })
    const result = await placeOrder(api, true, "0.01", "BTC", undefined, { yes: true }, yes)
    expect(exchange).toHaveBeenCalledWith("order", { orders: [{ a: 0, b: true, p: "50500", s: "0.01", r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" })
    expect(result.text).toBe("Filled 0.01 @ 100 (oid 9)")
  })
  it("limit orders size USD at the limit price and default to GTC", async () => {
    const { api, exchange } = mockApi()
    await placeOrder(api, false, "1000usd", "ETH", "2000", { tif: "alo", yes: true }, yes)
    expect((exchange.mock.calls[0][1] as { orders: unknown[] }).orders[0]).toMatchObject({ a: 1, b: false, p: "2000", s: "0.5", t: { limit: { tif: "Alo" } } })
  })
  it("asks for confirmation and never sends on decline or dry run", async () => {
    const { api, exchange } = mockApi({ l2Book: bookOf("99", "100") })
    const confirm = vi.fn(async () => false)
    expect((await placeOrder(api, true, "1", "ETH", undefined, {}, confirm)).text).toBe("Aborted.")
    expect(confirm.mock.calls[0][0]).toMatch(/TESTNET · t\n.*BUY 1 ETH at market/)
    expect((await placeOrder(api, true, "1", "ETH", undefined, { dryRun: true }, confirm)).text).toMatch(/Dry run/)
    expect(exchange).not.toHaveBeenCalled()
    expect(api.check).toHaveBeenCalledTimes(2)
  })
  it("rejects contradictory inputs before any request", async () => {
    const { api } = mockApi()
    await expect(placeOrder(api, true, "1", "ETH", undefined, { tif: "gtc" }, yes)).rejects.toThrow(/--tif applies to limit/)
    await expect(placeOrder(api, true, "1", "PURR/USDC", "1", { reduceOnly: true }, yes)).rejects.toThrow(/perps only/)
  })
  it("close sends the opposite side, reduce-only, sized from the live position", async () => {
    const { api, exchange } = mockApi({ "clearinghouseState:": { assetPositions: [position("BTC", "-0.3")] }, l2Book: bookOf("100", "101") })
    await closePosition(api, "BTC", "50%", { yes: true }, yes)
    expect((exchange.mock.calls[0][1] as { orders: unknown[] }).orders[0]).toMatchObject({ b: true, s: "0.15", r: true, t: { limit: { tif: "Ioc" } } })
    await expect(closePosition(api, "BTC", "1", { yes: true }, yes)).rejects.toThrow(/exceeds/)
    await expect(closePosition(api, "ETH", undefined, { yes: true }, yes)).rejects.toThrow(/No open ETH position/)
  })
  it("cancel groups by DEX and validates order IDs", async () => {
    const open = (coin: string, oid: number) => ({ coin, oid, side: "B", sz: "1", limitPx: "1", timestamp: 0 })
    const { api, exchange } = mockApi({ "frontendOpenOrders:": [open("BTC", 1), open("ETH", 2)], "frontendOpenOrders:xyz": [open("xyz:TSLA", 3)] })
    await cancelOrders(api, [], { all: true, yes: true }, yes)
    expect(exchange.mock.calls.map((c) => c[1])).toEqual([{ cancels: [{ a: 0, o: 1 }, { a: 1, o: 2 }] }, { cancels: [{ a: 110000, o: 3 }] }])
    exchange.mockClear()
    expect((await cancelOrders(api, [], { coin: "eth", yes: true }, yes)).text).toBe("Cancelled #2")
    await expect(cancelOrders(api, ["99"], { yes: true }, yes)).rejects.toThrow(/Not an open order: 99/)
    await expect(cancelOrders(api, [], {}, yes)).rejects.toThrow(/--all/)
  })
  it("leverage checks the market maximum and forces isolated where required", async () => {
    const { api, exchange } = mockApi()
    await setLeverage(api, "BTC", "5x", { yes: true }, yes)
    await setLeverage(api, "xyz:TSLA", "3", { yes: true }, yes)
    expect(exchange.mock.calls.map((c) => c[1])).toEqual([{ asset: 0, isCross: true, leverage: 5 }, { asset: 110000, isCross: false, leverage: 3 }])
    await expect(setLeverage(api, "BTC", "41", { yes: true }, yes)).rejects.toThrow(/at most 40x/)
  })
})
