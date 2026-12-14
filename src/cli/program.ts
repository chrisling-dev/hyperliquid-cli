import { formatError } from "./errors.js"
import { Command } from "commander"
import { createRequire } from "node:module"
import { loadConfig } from "../lib/config.js"
import { createContext, type CLIContext } from "./context.js"
import { registerCommands } from "../commands/index.js"
const pkg = createRequire(import.meta.url)("../../package.json") as {
  version: string
}
export function createProgram(): Command {
  const program = new Command()
    .name("hl")
    .description(
      "Hyperliquid CLI — readable trading commands plus every API method as JSON",
    )
    .version(pkg.version)
    .option(
      "--json",
      "JSON output for errors, account and utility commands",
      false,
    )
    .option("--testnet", "Use testnet", false)
    .option(
      "--account <alias>",
      "Select a saved account (otherwise the default)",
    )
  program.configureOutput({
    outputError: (message, write) =>
      write(
        formatError(new Error(message.replace(/^error: /, "").trimEnd()), {
          json: !!program.opts().json,
        }),
      ),
  })
  registerCommands(program)
  program.addHelpText(
    "after",
    "\nStart here:\n  hl account add           save a read-only, agent or master account\n  hl price BTC ETH         mid prices\n  hl positions             your positions across all DEXs\n  hl buy 0.01 BTC          market order (asks before signing)\n  hl capabilities          every mapped API method\n  hl schema exchange order parameters of one API method\n\nTrading commands print tables (--json for data). info/exchange return JSON; ws streams NDJSON.\n",
  )
  return program
}
export function getContext(command: Command): CLIContext {
  const opts = command.optsWithGlobals()
  return createContext(loadConfig(!!opts.testnet, opts.account))
}
export function getOutputOptions(command: Command): { json: boolean } {
  return { json: !!command.optsWithGlobals().json }
}
