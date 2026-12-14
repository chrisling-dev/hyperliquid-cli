import type { Command } from "commander"
import { getContext } from "../cli/program.js"
import { confirm } from "../lib/prompts.js"
import { plain } from "../human/view.js"
import { liveApi, type HumanApi } from "../human/api.js"
import {
  balances,
  book,
  cancelOrders,
  closePosition,
  fills,
  markets,
  orders,
  placeOrder,
  positions,
  prices,
  setLeverage,
  type Result,
} from "../human/commands.js"

function action(run: (api: HumanApi, command: Command, ...args: unknown[]) => Promise<Result>) {
  return async function (this: Command, ...args: unknown[]) {
    const api = liveApi(getContext(this).config)
    const result = await run(api, this, ...args.slice(0, -2))
    console.log(this.optsWithGlobals().json ? JSON.stringify(result.json, null, 2) : result.text)
  }
}
async function ask(summary: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(`${plain(summary)}\nNot a terminal: pass --yes to confirm, or --dry-run to preview`)
  console.log(summary)
  return confirm("Sign and send?", false)
}
const writeOptions = (cmd: Command) =>
  cmd
    .option("-y, --yes", "Skip the confirmation prompt")
    .option("--dry-run", "Show the action without signing or sending it")

export function registerHumanCommands(program: Command): void {
  program
    .command("price <markets...>")
    .description("Mid prices, e.g. hl price BTC ETH xyz:TSLA PURR/USDC")
    .action(action((api, _c, coins) => prices(api, coins as string[])))
  program
    .command("markets")
    .description("List markets with price, 24h change, volume, funding and open interest")
    .option("--spot", "List spot pairs instead of perps")
    .option("--dex <name>", "HIP-3 perp DEX to list (default: the main DEX)")
    .option("--sort <key>", "volume, change, funding, oi or name", "volume")
    .option("-n, --limit <n>", "Show only the first n rows")
    .action(action((api, c) => markets(api, c.opts())))
  program
    .command("book <market>")
    .description("Order book with cumulative size, e.g. hl book BTC")
    .option("-d, --depth <n>", "Levels per side (1-20)", "10")
    .action(action((api, c, coin) => book(api, coin as string, c.opts().depth)))

  const user = (cmd: Command) => cmd.option("--user <address>", "Show another address (default: selected account)")
  user(program.command("positions").description("Open perp positions across all DEXs"))
    .action(action((api, c) => positions(api, c.opts().user)))
  user(program.command("balances").description("Perp account value and spot balances"))
    .action(action((api, c) => balances(api, c.opts().user)))
  user(program.command("orders").description("Open orders across all DEXs"))
    .option("--coin <market>", "Only this market")
    .action(action((api, c) => orders(api, c.opts())))
  user(program.command("fills").description("Recent fills, newest first"))
    .option("-n, --limit <n>", "Number of fills", "20")
    .action(action((api, c) => fills(api, c.opts())))

  for (const side of ["buy", "sell"] as const)
    writeOptions(
      program
        .command(`${side} <size> <market> [price]`)
        .description(
          `${side === "buy" ? "Buy" : "Sell"} at market, or at a limit price. Size in units (0.1) or USD (500usd)`,
        )
        .option("--tif <tif>", "Limit order time in force: gtc (default), ioc or alo (post-only)")
        .option("--reduce-only", "Only reduce an existing position")
        .option("--slippage <percent>", "Market order price bound", "1")
        .addHelpText(
          "after",
          `\nExamples:\n  hl ${side} 0.01 BTC            market, 1% slippage bound\n  hl ${side} 250usd ETH 3000     limit GTC, sized in USD\n  hl ${side} 1 SOL 150 --tif alo post-only\n  hl ${side} 10 PURR/USDC        spot\n`,
        ),
    ).action(action((api, c, size, coin, px) =>
      placeOrder(api, side === "buy", size as string, coin as string, px as string | undefined, c.opts(), ask)))
  writeOptions(
    program
      .command("close <market> [amount]")
      .description("Close a perp position reduce-only: all of it, units (0.1) or a percentage (50%)")
      .option("--price <price>", "Close with a GTC limit order instead of at market")
      .option("--slippage <percent>", "Market order price bound", "1"),
  ).action(action((api, c, coin, amount) =>
    closePosition(api, coin as string, amount as string | undefined, c.opts(), ask)))
  writeOptions(
    program
      .command("cancel [oids...]")
      .description("Cancel orders by ID, by market (--coin) or all (--all)")
      .option("--coin <market>", "Cancel every open order on this market")
      .option("--all", "Cancel every open order on every market"),
  ).action(action((api, c, oids) => cancelOrders(api, oids as string[], c.opts(), ask)))
  writeOptions(
    program
      .command("leverage <market> <leverage>")
      .description("Set leverage, cross margin unless --isolated, e.g. hl leverage BTC 5")
      .option("--isolated", "Use isolated margin"),
  ).action(action((api, c, coin, lev) => setLeverage(api, coin as string, lev as string, c.opts(), ask)))
}
