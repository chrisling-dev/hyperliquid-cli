import { it, expect, vi, beforeEach } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  role: vi.fn(),
  nonce: vi.fn(),
}))
vi.mock("@nktkas/hyperliquid", () => ({
  HttpTransport: class {
    isTestnet = true
    request = mocks.request
  },
  InfoClient: class {
    userRole = mocks.role
  },
}))
vi.mock("../lib/db/index.js", () => ({
  getDb: () => ({
    transaction: (fn: () => number) => ({ immediate: fn }),
    prepare: (sql: string) => ({
      get: () => undefined,
      run: () => {
        mocks.nonce(sql)
      },
    }),
  }),
}))
import { execute, resolveInput } from "./execution.js"
import { getMethod } from "./registry.js"
const privateKey = `0x${"1".repeat(64)}` as const
const walletAddress = privateKeyToAccount(privateKey).address
const config = {
  testnet: true,
  privateKey,
  walletAddress,
  account: { alias: "master", type: "master" as const },
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.role.mockResolvedValue({ role: "user" })
  mocks.request.mockResolvedValue({
    status: "ok",
    response: { type: "default" },
  })
})
it("submits a nested info request without SDK flattening or credentials", async () => {
  const m = getMethod("info", "candleSnapshot")
  const params = resolveInput(
    m,
    { req: { coin: "BTC", interval: "1h", startTime: 0 } },
    { testnet: true },
  )
  await execute(m, params, { testnet: true })
  expect(mocks.request).toHaveBeenCalledWith("info", {
    type: "candleSnapshot",
    ...params,
  })
  expect(mocks.role).not.toHaveBeenCalled()
})
it("uses the SDK for L1 and user-signed payloads; never submits private keys", async () => {
  for (const [name, input] of [
    [
      "order",
      {
        orders: [
          {
            a: 0,
            b: true,
            p: "100",
            s: "0.1",
            r: false,
            t: { limit: { tif: "Gtc" } },
          },
        ],
      },
    ],
    ["usdSend", { destination: walletAddress, amount: "1" }],
  ] as const) {
    const m = getMethod("exchange", name)
    await execute(m, resolveInput(m, input, config), config)
  }
  const payloads = mocks.request.mock.calls.map((call) => call[1])
  expect(payloads[0].action.type).toBe("order")
  expect(payloads[0].signature).toHaveProperty("r")
  expect(payloads[1].action.hyperliquidChain).toBe("Testnet")
  expect(JSON.stringify(payloads)).not.toContain(privateKey)
})
it("rejects a mislabeled agent before a master-only action can be signed", async () => {
  mocks.role.mockResolvedValue({ role: "agent", data: { user: walletAddress } })
  await expect(
    execute(
      getMethod("exchange", "usdSend"),
      { destination: walletAddress, amount: "1" },
      config,
    ),
  ).rejects.toThrow("agent")
  expect(mocks.request).not.toHaveBeenCalled()
})
it("signs explicit SDK-gap actions and propagates exchange failures", async () => {
  const m = getMethod("exchange", "trailingStop")
  const params = resolveInput(
    m,
    {
      asset: 0,
      isBuy: false,
      sz: "0.1",
      reduceOnly: true,
      retracement: { pct: "2%" },
      activationPx: null,
    },
    config,
  )
  await execute(m, params, config)
  expect(mocks.request.mock.calls[0][1].action).toEqual({
    type: "trailingStop",
    ...params,
  })
  mocks.request.mockResolvedValue({ status: "err", response: "rejected" })
  await expect(execute(m, params, config)).rejects.toThrow("rejected")
})

it("signs reviewed deployer extensions and rejects their obsolete shapes", async () => {
  for (const [name, params] of [
    ["activateOutcomeDeployer", { activate: { venueName: "ab" } }],
    [
      "outcomeDeploy",
      {
        venue: "ab",
        operation: {
          registerStandaloneOutcomeFromTemplate: {
            id: "abc",
            keywordToValue: [["expiry", "20260801-0600"]],
            deployerFeeScale: "1",
          },
        },
      },
    ],
    ["spotDeploy", { enableAlignedQuoteToken: { token: 1 } }],
    [
      "perpDeploy",
      {
        star: {
          dex: "test",
          operation: { proxy: [walletAddress, { modifyApproval: true }] },
        },
      },
    ],
  ] as const) {
    const method = getMethod("exchange", name)
    const resolved = resolveInput(method, params, config)
    await execute(method, resolved, config)
    expect(mocks.request.mock.calls.at(-1)![1].action).toEqual({
      type: name,
      ...resolved,
    })
  }
  expect(() =>
    resolveInput(
      getMethod("exchange", "activateOutcomeDeployer"),
      { isDeactivate: true },
      config,
    ),
  ).toThrow()
  await expect(
    execute(
      getMethod("exchange", "outcomeDeploy"),
      {},
      { ...config, testnet: false },
    ),
  ).rejects.toThrow("testnet-only")
})

it("signs HIP-3* deployer variants from the reviewed docs and keeps SDK variants on the SDK path", async () => {
  const { signsAsExtension } = await import("./extensions.js")
  const perpDeploy = getMethod("exchange", "perpDeploy")
  const mixedCase = "0xAbCdEf0123456789abcdef0123456789ABCDEF01"
  const schema = {
    fullName: "Test venue",
    collateralToken: 0,
    oracleUpdater: null,
    starSchema: { blockPortfolioMargin: true },
  }
  const registerAsset2 = {
    maxGas: null,
    assetRequest: {
      coin: "test:BTC",
      szDecimals: 3,
      oraclePx: "100000.0",
      marginTableId: 1,
      marginMode: "normal",
    },
    dex: "test",
    schema,
  }
  const star = resolveInput(perpDeploy, { registerAsset2 }, config)
  expect(signsAsExtension("perpDeploy", star)).toBe(true)
  await execute(perpDeploy, star, config)
  const signed = mocks.request.mock.calls.at(-1)![1].action
  // SDK canonicalization still applies; starSchema is appended, not stripped.
  expect(Object.keys(signed.registerAsset2.schema)).toEqual([
    "fullName",
    "collateralToken",
    "oracleUpdater",
    "starSchema",
  ])
  expect(signed.registerAsset2.assetRequest.oraclePx).toBe("100000")

  const { starSchema: _, ...regular } = schema
  const sdk = resolveInput(
    perpDeploy,
    { registerAsset2: { ...registerAsset2, schema: regular } },
    config,
  )
  expect(signsAsExtension("perpDeploy", sdk)).toBe(false)

  const block = resolveInput(
    perpDeploy,
    { star: { dex: "test", operation: { blockPortfolioMargin: false } } },
    config,
  )
  await execute(perpDeploy, block, config)
  expect(mocks.request.mock.calls.at(-1)![1].action).toEqual({
    type: "perpDeploy",
    star: { dex: "test", operation: { blockPortfolioMargin: false } },
  })

  const grants = resolveInput(
    perpDeploy,
    {
      setSubDeployers: {
        dex: "test",
        subDeployers: [
          { variant: { hip3Star: "blockPortfolioMargin" }, user: mixedCase, allowed: true },
          { variant: "setOracle", user: mixedCase, allowed: true },
        ],
      },
    },
    config,
  )
  expect(signsAsExtension("perpDeploy", grants)).toBe(true)
  await execute(perpDeploy, grants, config)
  expect(
    mocks.request.mock.calls.at(-1)![1].action.setSubDeployers.subDeployers[0],
  ).toEqual({
    variant: { hip3Star: "blockPortfolioMargin" },
    user: mixedCase.toLowerCase(),
    allowed: true,
  })
  const plainGrant = resolveInput(
    perpDeploy,
    {
      setSubDeployers: {
        dex: "test",
        subDeployers: [{ variant: "setOracle", user: mixedCase, allowed: true }],
      },
    },
    config,
  )
  expect(signsAsExtension("perpDeploy", plainGrant)).toBe(false)
  expect(() =>
    resolveInput(
      perpDeploy,
      {
        setSubDeployers: {
          dex: "test",
          subDeployers: [{ variant: { hip3Star: "typo" }, user: mixedCase, allowed: true }],
        },
      },
      config,
    ),
  ).toThrow()

  // Custom-signed addresses must match the server's lowercase encoding.
  const proxy = resolveInput(
    perpDeploy,
    { star: { dex: "test", operation: { proxy: [mixedCase, { modifyApproval: true }] } } },
    config,
  )
  expect(proxy).toEqual({
    star: { dex: "test", operation: { proxy: [mixedCase.toLowerCase(), { modifyApproval: true }] } },
  })
})
