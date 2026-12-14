import * as v from "valibot"
// Explicit additions documented upstream but not yet available in the pinned SDK.
// Keep action field order: it is part of Hyperliquid's msgpack signing contract.
const uint = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
const decimal = v.pipe(v.string(), v.regex(/^\d+(\.\d+)?$/))
const positive = v.pipe(
  decimal,
  v.check((s) => Number(s) > 0, "Must be positive"),
)
const trailingStop = v.object({
  type: v.literal("trailingStop"),
  asset: uint,
  isBuy: v.boolean(),
  sz: positive,
  reduceOnly: v.boolean(),
  retracement: v.union([
    v.object({ pct: v.pipe(v.string(), v.regex(/^\d+(\.\d+)?%$/)) }),
    v.object({ px: positive }),
  ]),
  activationPx: v.nullable(positive),
})
const cDeposit2 = v.object({ type: v.literal("cDeposit2"), wei: uint })
export const extensions = [
  ...(["info", "ws"] as const).map((family) => ({
    family,
    name: "allMids",
    permission: "public" as const,
    description:
      "Mid prices across all DEXs by default. Use --dex '' for native markets or --dex xyz for one venue." +
      (family === "ws"
        ? " Deprecated upstream for streaming; prefer ws fastAssetCtxs."
        : ""),
    schema: v.object({
      type: v.literal("allMids"),
      dex: v.optional(v.pipe(v.string(), v.description(
        "DEX name. CLI default: ALL_DEXS (all venues); empty string selects native markets.",
      )), "ALL_DEXS"),
    }),
  })),
  {
    family: "ws",
    name: "l2",
    permission: "public",
    description: "Compressed order book (subscription l2); emits reconstructed full books. Isolated by coin and aggregation.",
    schema: v.pipe(v.object({
      type: v.literal("l2"),
      coin: v.pipe(v.string(), v.minLength(1)),
      nSigFigs: v.optional(v.nullable(v.picklist([2, 3, 4, 5]))),
      mantissa: v.optional(v.nullable(v.picklist([2, 5]))),
    }), v.check((p) => p.mantissa == null || p.nSigFigs === 5,
      "mantissa requires nSigFigs=5")),
  },
  // Compressed diff feeds. Core decodes them and emits the documented diffs;
  // a client joining a shared feed first receives the merged current state.
  {
    family: "ws",
    name: "pac",
    permission: "public",
    description: "Perp asset contexts for every DEX as [dex, ctxs] pairs. First event is a snapshot; later events carry only changed fields ({} if unchanged).",
    schema: v.object({ type: v.literal("pac") }),
  },
  {
    family: "ws",
    name: "sac",
    permission: "public",
    description: "Spot asset contexts keyed by coin. First event is a snapshot; later events carry only changed coins and fields.",
    schema: v.object({ type: v.literal("sac") }),
  },
  {
    family: "info",
    name: "outcomeDeployerLimits",
    permission: "public",
    description: "Retrieve outcome deployer limits.",
    schema: v.object({
      type: v.literal("outcomeDeployerLimits"),
      venue: v.string(),
    }),
  },
  {
    family: "exchange",
    name: "trailingStop",
    permission: "agent",
    description: "Place a trailing stop order.",
    schema: v.object({
      action: trailingStop,
      vaultAddress: v.optional(v.string()),
      expiresAfter: v.optional(uint),
    }),
  },
  {
    family: "exchange",
    name: "cDeposit2",
    permission: "agent",
    description: "Deposit into staking using an agent or master wallet.",
    schema: v.object({ action: cDeposit2, expiresAfter: v.optional(uint) }),
  },
] as const

// Deployer APIs evolve independently of trading. Extend only the documented variants;
// existing variants continue to use the SDK's canonicalization/signing adapter.
import {
  PerpDeployRequest,
  SpotDeployRequest,
  OrderRequest,
  CancelRequest,
} from "@nktkas/hyperliquid/api/exchange"
// Lowercase like the SDK's Address schema: the signed msgpack hash must match the
// server's canonical (lowercase) address encoding.
const address = v.pipe(
  v.string(),
  v.regex(/^0x[0-9a-fA-F]{40}$/),
  v.transform((s) => s.toLowerCase()),
)
const venue = v.pipe(v.string(), v.regex(/^[a-z]{2,4}$/))
const pair = v.tuple([v.string(), v.string()])
const pairs = v.pipe(
  v.array(pair),
  v.check(
    (rows) => rows.every((row, i) => i === 0 || rows[i - 1][0] < row[0]),
    "Tuple keys must be unique and lexicographically sorted",
  ),
  v.description("Lexicographically sorted list of [key, value] tuples."),
)
const instance = v.object({ id: v.string(), keywordToValue: pairs })
const feeInstance = v.object({
  ...instance.entries,
  deployerFeeScale: v.pipe(
    decimal,
    v.check((s) => Number(s) <= 10, "Maximum fee scale is 10"),
  ),
})
const settlement = v.object({
  outcome: uint,
  settleFraction: v.pipe(
    decimal,
    v.check((s) => Number(s) <= 1, "Settlement fraction must be <= 1"),
  ),
  details: v.literal(""),
  nameAndDescription: pair,
  sideNames: pair,
})
const outcome = v.object({
  type: v.literal("outcomeDeploy"),
  venue,
  operation: v.union([
    v.object({ registerStandaloneOutcomeFromTemplate: feeInstance }),
    v.object({
      registerQuestionFromTemplate: v.object({
        questionTemplateInstance: feeInstance,
        namedOutcomeTemplateInstances: v.array(instance),
      }),
    }),
    v.object({
      registerAndAssociateNamedOutcomeFromTemplate: v.object({
        question: uint,
        namedOutcomeTemplateInstance: instance,
      }),
    }),
    v.object({ settleOutcome: settlement }),
    v.object({
      settleQuestion2: v.object({
        question: uint,
        outcomeSettlements: v.array(settlement),
        nameAndDescription: pair,
      }),
    }),
    v.object({
      setSubDeployers: v.array(
        v.object({
          variant: v.picklist([
            "registerStandaloneOutcomeFromTemplate",
            "registerQuestionFromTemplate",
            "registerAndAssociateNamedOutcomeFromTemplate",
            "settleOutcome",
            "settleQuestion",
          ]),
          user: address,
          allowed: v.boolean(),
        }),
      ),
    }),
  ]),
})
const activation = v.union([
  v.object({
    type: v.literal("activateOutcomeDeployer"),
    activate: v.object({ venueName: venue }),
  }),
  v.object({
    type: v.literal("activateOutcomeDeployer"),
    deactivate: v.null(),
  }),
])
const proxy = v.union([
  v.object({ modifyApproval: v.boolean() }),
  v.object({ modifyBackstopLiquidatorApproval: v.boolean() }),
  v.object({ setReduceOnly: v.boolean() }),
  v.object({ cancel: v.omit(CancelRequest.entries.action, ["type"]) }),
  v.object({ order: v.omit(OrderRequest.entries.action, ["type"]) }),
  v.object({
    cancelAll: v.object({ assets: v.optional(v.nullable(v.array(uint))) }),
  }),
  v.object({ sendAsset: v.object({ destination: address, amount: decimal }) }),
])
const star = v.object({
  dex: v.string(),
  operation: v.union([
    v.object({ proxy: v.tuple([address, proxy]) }),
    v.object({ setOracle: v.object({ oraclePxs: pairs }) }),
    v.object({ blockPortfolioMargin: v.boolean() }),
  ]),
})
const starOperations = [
  "modifyApproval",
  "modifyBackstopLiquidatorApproval",
  "setReduceOnly",
  "cancel",
  "cancelAll",
  "order",
  "sendAsset",
  "setOracle",
  "blockPortfolioMargin",
] as const
type SdkVariant = { entries: Record<string, { entries: Record<string, unknown> }> }
const sdkPerpVariant = (key: string) =>
  (PerpDeployRequest.entries.action.options as unknown as SdkVariant[]).find(
    (option) => key in option.entries,
  )!.entries[key]
// HIP-3* venues are created by adding starSchema to PerpDexSchemaInput. The docs do
// not list its position; it is appended after the SDK's fields (unverified on testnet).
const starRegistration = (key: "registerAsset" | "registerAsset2") => {
  const base = sdkPerpVariant(key)
  const schema = (base.entries.schema as unknown as {
    wrapped: { entries: Record<string, v.GenericSchema> }
  }).wrapped
  return v.object({
    type: v.literal("perpDeploy"),
    [key]: v.object({
      ...(base.entries as Record<string, v.GenericSchema>),
      schema: v.object({
        ...schema.entries,
        starSchema: v.object({ blockPortfolioMargin: v.boolean() }),
      }),
    }),
  })
}
// Star registrations precede the SDK variant, whose object schema would otherwise
// accept and silently strip starSchema.
const perp = v.union([
  starRegistration("registerAsset2"),
  starRegistration("registerAsset"),
  PerpDeployRequest.entries.action,
  v.object({
    type: v.literal("perpDeploy"),
    setFundingClamps: v.array(
      v.tuple([
        v.string(),
        v.pipe(
          decimal,
          v.check((s) => Number(s) <= 0.01, "Maximum clamp is 0.01"),
        ),
      ]),
    ),
  }),
  v.object({
    type: v.literal("perpDeploy"),
    setDeployerFees: v.array(
      v.tuple([
        v.string(),
        v.object({ scale: decimal, growthMode: v.boolean() }),
      ]),
    ),
  }),
  v.object({ type: v.literal("perpDeploy"), star }),
  // String grants use the SDK variant above; HIP-3* grants are objects.
  v.object({
    type: v.literal("perpDeploy"),
    setSubDeployers: v.object({
      dex: v.string(),
      subDeployers: v.array(
        v.object({
          variant: v.union([
            v.string(),
            v.object({ hip3Star: v.picklist(starOperations) }),
          ]),
          user: address,
          allowed: v.boolean(),
        }),
      ),
    }),
  }),
])
const spot = v.union([
  SpotDeployRequest.entries.action,
  v.object({
    type: v.literal("spotDeploy"),
    enableAlignedQuoteToken: v.object({ token: uint }),
  }),
  v.object({
    type: v.literal("spotDeploy"),
    disableAlignedQuoteToken: v.object({ token: uint }),
  }),
  v.object({
    type: v.literal("spotDeploy"),
    setTokenAnnotation: v.object({
      token: uint,
      annotation: v.object({
        category: v.pipe(v.string(), v.maxLength(15)),
        description: v.pipe(v.string(), v.maxLength(400)),
        displayName: v.nullable(v.pipe(v.string(), v.maxLength(9))),
        keywords: v.pipe(
          v.array(v.pipe(v.string(), v.maxLength(10))),
          v.maxLength(2),
        ),
      }),
    }),
  }),
  v.object({
    type: v.literal("spotDeploy"),
    setDeployerLabel: v.object({ label: venue }),
  }),
])
export const deployerExtensions = [
  {
    family: "info",
    name: "userStarState",
    permission: "public",
    description: "Read HIP-3 star user approvals.",
    schema: v.object({ type: v.literal("userStarState"), user: address }),
  },
  {
    family: "exchange",
    name: "outcomeDeploy",
    permission: "master",
    description: "Deploy or manage HIP-4 outcomes (testnet only).",
    schema: v.object({ action: outcome, expiresAfter: v.optional(uint) }),
  },
  {
    family: "exchange",
    name: "activateOutcomeDeployer",
    permission: "master",
    description:
      "Activate or permanently deactivate a HIP-4 deployer (testnet only).",
    schema: v.object({ action: activation, expiresAfter: v.optional(uint) }),
  },
  {
    family: "exchange",
    name: "perpDeploy",
    permission: "master",
    description: "Deploy and manage HIP-3 perpetual DEXs.",
    schema: v.object({ ...PerpDeployRequest.entries, action: perp }),
  },
  {
    family: "exchange",
    name: "spotDeploy",
    permission: "master",
    description: "Deploy and manage spot tokens and pairs.",
    schema: v.object({ ...SpotDeployRequest.entries, action: spot }),
  },
] as const
type Params = Record<string, unknown>
const hasAny = (params: Params, keys: string[]) =>
  keys.some((key) => key in params)
const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined
// Variants signed directly from the reviewed extension schema. Others in the same
// action use the SDK's canonicalization/signing adapter.
const customVariants: Record<string, (params: Params) => boolean> = {
  perpDeploy: (params) =>
    hasAny(params, ["setFundingClamps", "setDeployerFees", "star"]) ||
    ["registerAsset", "registerAsset2"].some(
      (key) => field(field(params[key], "schema"), "starSchema") != null,
    ) ||
    ((field(params.setSubDeployers, "subDeployers") as unknown[]) ?? []).some(
      (row) => typeof field(row, "variant") === "object",
    ),
  spotDeploy: (params) =>
    hasAny(params, [
      "enableAlignedQuoteToken",
      "disableAlignedQuoteToken",
      "setTokenAnnotation",
      "setDeployerLabel",
    ]),
}
export function signsAsExtension(name: string, params: Params): boolean {
  return !customVariants[name] || customVariants[name](params)
}
