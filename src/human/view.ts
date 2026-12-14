// Plain-text tables for terminal users. Numbers are right-aligned; colors only
// when stdout is a terminal and NO_COLOR is unset.
export function colorsEnabled(isTTY = process.stdout.isTTY, env = process.env): boolean {
  return !!isTTY && env.NO_COLOR === undefined && env.TERM !== "dumb"
}
const paint = (code: string) => (text: string) =>
  colorsEnabled() ? `\x1b[${code}m${text}\x1b[0m` : text
export const green = paint("32")
export const red = paint("31")
export const dim = paint("2")
export const bold = paint("1")
/** Green for positive, red for negative values. */
export const signed = (value: number, text: string) =>
  value > 0 ? green(text) : value < 0 ? red(text) : text

// eslint-disable-next-line no-control-regex
export const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "")
const visible = (text: string) => plain(text).length

export interface Column {
  header: string
  align?: "left" | "right"
}
export function table(columns: Column[], rows: string[][]): string {
  const widths = columns.map((c, i) =>
    Math.max(c.header.length, ...rows.map((r) => visible(r[i] ?? ""))),
  )
  const pad = (text: string, i: number) => {
    const gap = " ".repeat(widths[i] - visible(text))
    return columns[i].align === "right" ? gap + text : text + gap
  }
  const line = (cells: string[]) => cells.map(pad).join("  ").trimEnd()
  return [dim(line(columns.map((c) => c.header))), ...rows.map(line)].join("\n")
}

/** Compact number: 1234567 → 1.23M, keeping small values readable. */
export function compact(value: number): string {
  const abs = Math.abs(value)
  for (const [n, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]] as const)
    if (abs >= n) return `${(value / n).toFixed(2)}${s}`
  return value.toFixed(2)
}
export function usd(value: number | string, decimals = 2): string {
  const n = Number(value)
  const text = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  return `${n < 0 ? "-" : ""}$${text}`
}
export function percent(value: number, decimals = 2): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(decimals)}%`
}
/** Shorten an API price string without changing its precision semantics. */
export const price = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === "" ? "-" : String(Number(value))
