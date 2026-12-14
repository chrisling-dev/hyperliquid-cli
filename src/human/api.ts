import { HttpTransport } from "@nktkas/hyperliquid"
import { assertPermission, execute, resolveInput } from "../api/execution.js"
import { getMethod } from "../api/registry.js"
import type { Config } from "../lib/config.js"
import { buildMarkets, type Markets, type PerpMeta, type SpotMeta } from "./markets.js"

/** The small API surface the human-friendly commands need; mocked in tests. */
export interface HumanApi {
  config: Config
  info<T = unknown>(body: Record<string, unknown>): Promise<T>
  /** Validates, checks permissions and signs through the same path as `hl exchange`. */
  exchange(name: string, params: Record<string, unknown>): Promise<unknown>
  /** Local schema and permission checks only: nothing is signed or sent. */
  check(name: string, params: Record<string, unknown>): void
  markets(): Promise<Markets>
}

export function liveApi(config: Config): HumanApi {
  const transport = new HttpTransport({ isTestnet: config.testnet })
  let markets: Promise<Markets> | undefined
  const api: HumanApi = {
    config,
    info: <T>(body: Record<string, unknown>) =>
      transport.request("info", body) as Promise<T>,
    async exchange(name, params) {
      const method = getMethod("exchange", name)
      assertPermission(method, config)
      return execute(method, resolveInput(method, params, config), config)
    },
    check(name, params) {
      const method = getMethod("exchange", name)
      resolveInput(method, params, config)
      assertPermission(method, config)
    },
    markets() {
      markets ??= Promise.all([
        api.info<({ name: string } | null)[]>({ type: "perpDexs" }),
        api.info<PerpMeta[]>({ type: "allPerpMetas" }),
        api.info<SpotMeta>({ type: "spotMeta" }),
      ]).then(([dexs, metas, spot]) => buildMarkets(dexs, metas, spot))
      return markets
    },
  }
  return api
}

/** The user address for account reads: --user overrides the selected account. */
export function userOf(api: HumanApi, override?: string): string {
  const user = override ?? api.config.walletAddress
  if (!user)
    throw new Error(
      "No account selected. Add one with hl account add, pass --account <alias>, or pass --user <address>",
    )
  if (!/^0x[0-9a-fA-F]{40}$/.test(user)) throw new Error(`Invalid address: ${user}`)
  return user
}
