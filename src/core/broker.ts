import { subscribeL2 } from "./l2.js"
import { diffFeeds, subscribeDiffFeed } from "./diff-feed.js"
import {
  getMethod,
  validateInput,
  modules,
  inputFields,
} from "../api/registry.js"
export type Listener = (event: unknown) => void
export interface Subscription {
  unsubscribe(): Promise<void>
  /** Current merged state for diff feeds; replayed to clients joining late. */
  snapshot?(): unknown
}
export type Subscribe = (
  name: string,
  params: Record<string, unknown>,
  listener: Listener,
) => Promise<Subscription>
interface Entry {
  listeners: Set<Listener>
  ready: Promise<Subscription>
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`
  return JSON.stringify(value)
}
export class Broker {
  private entries = new Map<string, Entry>()
  constructor(private subscribe: Subscribe) {}
  get size() {
    return this.entries.size
  }
  async add(
    name: string,
    input: Record<string, unknown>,
    listener: Listener,
  ): Promise<() => Promise<void>> {
    const method = getMethod("ws", name)
    const params = validateInput(method, input)
    const key = canonical({ name, params })
    let entry = this.entries.get(key)
    const joining = !!entry
    // A late joiner of a diff feed must start from a snapshot. Hold its events
    // until the merged state (which already includes them) has been replayed.
    let replayed = !joining
    const deliver: Listener = (event) => {
      if (replayed) listener(event)
    }
    if (!entry) {
      const listeners = new Set<Listener>([deliver])
      entry = {
        listeners,
        ready: Promise.resolve().then(() =>
          this.subscribe(method.sdkName, params, (event) => {
            for (const send of listeners) send(event)
          }),
        ),
      }
      this.entries.set(key, entry)
    } else entry.listeners.add(deliver)
    let subscription: Subscription
    try {
      subscription = await entry.ready
    } catch (error) {
      this.entries.delete(key)
      throw error
    }
    if (!replayed) {
      const snapshot = subscription.snapshot?.()
      if (snapshot !== undefined) listener(snapshot)
      replayed = true
    }
    const target = entry
    return async () => {
      target.listeners.delete(deliver)
      if (!target.listeners.size && this.entries.get(key) === target) {
        this.entries.delete(key)
        await (await target.ready).unsubscribe()
      }
    }
  }
}
export function sdkSubscribe(transport: unknown, isTestnet = false): Subscribe {
  return (name, params, listener) => {
    if (name === "l2") return subscribeL2(params, listener, isTestnet)
    if (name in diffFeeds)
      return subscribeDiffFeed(
        transport as Parameters<typeof subscribeDiffFeed>[0],
        name,
        listener,
      )
    const fn = modules.ws[name] as (
      config: unknown,
      params: unknown,
      listener: Listener,
    ) => Promise<Subscription>
    const method = getMethod("ws", name)
    if (!Object.keys(inputFields(method)).length) {
      const withoutParams = modules.ws[name] as (
        config: unknown,
        listener: Listener,
      ) => Promise<Subscription>
      return withoutParams({ transport }, listener)
    }
    return fn({ transport }, params, listener)
  }
}
