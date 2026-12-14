import { describe, expect, it, vi } from "vitest"
import { deflateRawSync } from "node:zlib"
import { Broker } from "./broker.js"
import {
  decodeCompressed,
  mergeKeyed,
  mergePac,
  subscribeDiffFeed,
} from "./diff-feed.js"

const compress = (value: unknown) =>
  deflateRawSync(JSON.stringify(value)).toString("base64")

function fakeTransport() {
  const socket = new EventTarget()
  const unsubscribe = vi.fn(async () => {})
  let dispatch: (detail: unknown) => void = () => {}
  const transport = {
    socket,
    subscribe: vi.fn(
      async (_channel: string, _payload: unknown, listener: (e: CustomEvent) => void) => {
        dispatch = (detail) => listener(new CustomEvent("message", { detail }))
        return { unsubscribe }
      },
    ),
  }
  return { transport, socket, unsubscribe, deliver: (detail: unknown) => dispatch(detail) }
}

describe("compressed diff feeds", () => {
  it("decodes the documented fastAssetCtxs example (raw DEFLATE, no zlib wrapper)", () => {
    expect(
      decodeCompressed(
        "q1ZyCnFWsqpWyk0syg6oULJSsjQ3NTDQM1Wq1VFyDfFAkTI2MzXQMwJLVVRWWfmFuTiiyBuamOoZKdXWAgA=",
      ),
    ).toEqual({
      BTC: { markPx: "97500.5" },
      ETH: { markPx: "3650.25" },
      "xyz:NVDA": { markPx: "145.2" },
    })
  })

  it("merges keyed diffs by coin and field, including null mids", () => {
    const state = mergeKeyed(undefined, { BTC: { markPx: "1", midPx: "1" }, ETH: { markPx: "2" } })
    expect(mergeKeyed(state, { BTC: { midPx: null } })).toEqual({
      BTC: { markPx: "1", midPx: null },
      ETH: { markPx: "2" },
    })
    expect(state.BTC.midPx).toBe("1")
    expect(() => mergeKeyed(state, [])).toThrow()
  })

  it("merges pac diffs positionally per DEX; {} means unchanged", () => {
    const state = mergePac(undefined, [
      ["", [{ markPx: "1", funding: "0.1" }, { markPx: "2" }]],
      ["xyz", [{ markPx: "3" }]],
    ])
    expect(
      mergePac(state, [["", [{}, { markPx: "2.5" }]], ["abc", [{ markPx: "9" }]]]),
    ).toEqual([
      ["", [{ markPx: "1", funding: "0.1" }, { markPx: "2.5" }]],
      ["xyz", [{ markPx: "3" }]],
      ["abc", [{ markPx: "9" }]],
    ])
    expect(state[0][1][1]).toEqual({ markPx: "2" })
    expect(() => mergePac(state, { "": [] })).toThrow()
  })

  it("emits decoded upstream events and keeps a merged snapshot that resets on reconnect", async () => {
    const { transport, socket, unsubscribe, deliver } = fakeTransport()
    const listener = vi.fn()
    const sub = await subscribeDiffFeed(transport, "pac", listener)
    expect(transport.subscribe).toHaveBeenCalledWith("pac", { type: "pac" }, expect.any(Function))
    expect(sub.snapshot!()).toBeUndefined()
    deliver(compress([["", [{ markPx: "1", midPx: "1" }]]]))
    deliver(compress([["", [{ midPx: "1.5" }]]]))
    expect(listener.mock.calls.map(([e]) => e)).toEqual([
      [["", [{ markPx: "1", midPx: "1" }]]],
      [["", [{ midPx: "1.5" }]]],
    ])
    expect(sub.snapshot!()).toEqual([["", [{ markPx: "1", midPx: "1.5" }]]])
    socket.dispatchEvent(new Event("close"))
    expect(sub.snapshot!()).toBeUndefined()
    await sub.unsubscribe()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it("reports decode failures and stops offering snapshots until a reconnect", async () => {
    const { transport, socket, deliver } = fakeTransport()
    const listener = vi.fn()
    const sub = await subscribeDiffFeed(transport, "sac", listener)
    deliver(compress({ "@1": { markPx: "1" } }))
    deliver("not deflate")
    expect(listener.mock.calls[1][0]).toEqual({ error: expect.stringContaining("sac decode failed") })
    deliver(compress({ "@1": { markPx: "2" } }))
    expect(listener).toHaveBeenLastCalledWith({ "@1": { markPx: "2" } })
    expect(sub.snapshot!()).toBeUndefined()
    socket.dispatchEvent(new Event("close"))
    deliver(compress({ "@1": { markPx: "3" }, "@2": { markPx: "4" } }))
    expect(sub.snapshot!()).toEqual({ "@1": { markPx: "3" }, "@2": { markPx: "4" } })
  })

  it("replays merged state to late joiners before their first diff", async () => {
    const { transport, deliver } = fakeTransport()
    const broker = new Broker((name, _params, listener) =>
      subscribeDiffFeed(transport, name, listener),
    )
    const first = vi.fn(), second = vi.fn(), early = vi.fn()
    const [releaseFirst, releaseEarly] = await Promise.all([
      broker.add("sac", {}, first),
      broker.add("sac", {}, early),
    ])
    // Joined before any upstream data: receives the upstream snapshot itself.
    expect(early).not.toHaveBeenCalled()
    deliver(compress({ "@1": { markPx: "1", midPx: "1" }, "@2": { markPx: "5" } }))
    deliver(compress({ "@1": { midPx: "1.1" } }))
    const releaseSecond = await broker.add("sac", {}, second)
    expect(transport.subscribe).toHaveBeenCalledTimes(1)
    expect(second.mock.calls[0][0]).toEqual({
      "@1": { markPx: "1", midPx: "1.1" },
      "@2": { markPx: "5" },
    })
    deliver(compress({ "@2": { markPx: "6" } }))
    expect(second).toHaveBeenCalledTimes(2)
    expect(second).toHaveBeenLastCalledWith({ "@2": { markPx: "6" } })
    expect(first).toHaveBeenCalledTimes(3)
    expect(early).toHaveBeenCalledTimes(3)
    await Promise.all([releaseFirst(), releaseSecond(), releaseEarly()])
    expect(broker.size).toBe(0)
  })

  it("routes fastAssetCtxs through the same decoder on the shared transport", async () => {
    const { sdkSubscribe } = await import("./broker.js")
    const { transport, deliver } = fakeTransport()
    const listener = vi.fn()
    await sdkSubscribe(transport)("fastAssetCtxs", {}, listener)
    deliver(compress({ BTC: { markPx: "1" } }))
    expect(listener).toHaveBeenCalledWith({ BTC: { markPx: "1" } })
  })
})
