import { inflateRawSync } from "node:zlib"
import type { Listener, Subscription } from "./broker.js"

type Ctx = Record<string, unknown>
type Keyed = Record<string, Ctx>
type Pac = [string, Ctx[]][]
interface Transport {
  socket?: EventTarget
  subscribe(
    channel: string,
    payload: unknown,
    listener: (event: CustomEvent<unknown>) => void,
  ): Promise<{ unsubscribe(): Promise<void> }>
}

// Documented encoding for fastAssetCtxs, pac, sac and l2 `c` frames:
// base64 -> raw DEFLATE (RFC 1951, no zlib/gzip wrapper) -> UTF-8 JSON.
export function decodeCompressed(data: string): unknown {
  return JSON.parse(
    inflateRawSync(Buffer.from(data, "base64"), {
      maxOutputLength: 16 * 1024 * 1024,
    }).toString(),
  )
}

const object = (value: unknown): value is Ctx =>
  !!value && typeof value === "object" && !Array.isArray(value)

// fastAssetCtxs/sac: coins absent from a diff are unchanged; fields merge per coin.
export function mergeKeyed(state: Keyed | undefined, diff: unknown): Keyed {
  if (!object(diff)) throw new Error("Expected an object keyed by coin")
  const next: Keyed = { ...state }
  for (const [coin, ctx] of Object.entries(diff)) {
    if (!object(ctx)) throw new Error(`Expected an object for ${coin}`)
    next[coin] = { ...next[coin], ...ctx }
  }
  return next
}

// pac: [dex, ctxs] pairs; each ctxs array is positional over that DEX's universe.
export function mergePac(state: Pac | undefined, diff: unknown): Pac {
  if (!Array.isArray(diff)) throw new Error("Expected [dex, ctxs] pairs")
  const next: Pac = (state ?? []).map(([dex, ctxs]) => [dex, [...ctxs]])
  for (const pair of diff) {
    if (
      !Array.isArray(pair) ||
      typeof pair[0] !== "string" ||
      !Array.isArray(pair[1]) ||
      !pair[1].every(object)
    )
      throw new Error("Expected [dex, ctxs] pairs")
    const [dex, ctxs] = pair as [string, Ctx[]]
    let target = next.find(([name]) => name === dex)
    if (!target) next.push((target = [dex, []]))
    ctxs.forEach((ctx, i) => {
      target[1][i] = { ...target[1][i], ...ctx }
    })
  }
  return next
}

export const diffFeeds: Record<
  string,
  (state: never, diff: unknown) => unknown
> = {
  fastAssetCtxs: mergeKeyed,
  pac: mergePac,
  sac: mergeKeyed,
}

/**
 * Subscribe to a compressed diff feed on the shared transport. Events are the
 * decoded upstream messages (snapshot first, then diffs). Core keeps the merged
 * state so a client that joins an already-running feed can start from a
 * snapshot instead of an unusable partial diff.
 */
export async function subscribeDiffFeed(
  transport: Transport,
  type: string,
  listener: Listener,
): Promise<Subscription> {
  const merge = diffFeeds[type] as (state: unknown, diff: unknown) => unknown
  let state: unknown
  // After a decode failure, diffs cannot be merged until the next snapshot.
  let broken = false
  // After a reconnect the server resends a snapshot; until then there is none.
  const reset = () => {
    state = undefined
    broken = false
  }
  transport.socket?.addEventListener("close", reset)
  try {
    const subscription = await transport.subscribe(type, { type }, (event) => {
      let diff: unknown
      try {
        diff =
          typeof event.detail === "string"
            ? decodeCompressed(event.detail)
            : event.detail
        if (!broken) state = merge(state, diff)
      } catch (error) {
        state = undefined
        broken = true
        listener({
          error: `${type} decode failed; events until the next upstream snapshot are incomplete: ${(error as Error).message}`,
        })
        return
      }
      listener(diff)
    })
    return {
      snapshot: () => (state === undefined ? undefined : structuredClone(state)),
      unsubscribe: async () => {
        transport.socket?.removeEventListener("close", reset)
        state = undefined
        await subscription.unsubscribe()
      },
    }
  } catch (error) {
    transport.socket?.removeEventListener("close", reset)
    throw error
  }
}
