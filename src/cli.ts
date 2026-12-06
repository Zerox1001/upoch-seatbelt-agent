import "dotenv/config";
import { inspectUpochStatus, runSeatbeltDemo } from "./workflow.js";

function parseArgs(argv: string[]) {
  const args = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith("--")) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args.set(key, true);
      } else {
        args.set(key, next);
        i++;
      }
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.has("help") || args.has("h")) {
    console.log(`
Upoch Seatbelt Agent CLI (Robinhood Chain Mainnet · @upoch/guard MCP)

Usage:
  npm run demo -- [options]

Options:
  --status              Inspect ~/.upoch setup, Risk Check rules, and on-chain history via MCP
  --scenario <id>       spoofed-vendor-migration | treasury-drain-limit | rogue-contract-approval
  --live                Execute real checkpoint -> blocked attack -> rollback on Robinhood Chain mainnet
  --json                Output machine-readable JSON
  --help                Show help
`);
    return;
  }

  const jsonOut = args.has("json");

  if (args.has("status")) {
    const st = await inspectUpochStatus();
    console.log(JSON.stringify(st, null, 2));
    return;
  }

  const live = args.has("live");
  const scenarioId = typeof args.get("scenario") === "string" ? (args.get("scenario") as string) : undefined;

  if (!jsonOut) {
    console.log(`\n=== Upoch Seatbelt Flight Recorder (${live ? "LIVE ROBINHOOD MAINNET" : "SIMULATION"}) ===\n`);
  }

  const result = await runSeatbeltDemo({
    scenarioId,
    live,
    onLog: (level, msg) => {
      if (!jsonOut) {
        console.log(`[${level.toUpperCase()}] ${msg}`);
      }
    },
  });

  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log("\nSummary:");
  if (result.verifiedUrl) {
    console.log(`  Upoch Verified Page: ${result.verifiedUrl}`);
  }
  for (const p of result.phases) {
    console.log(`  • ${p.title} [${p.status.toUpperCase()}]`);
    if (p.txHash) console.log(`    Tx: ${p.txHash}`);
    if (p.explorerUrl) console.log(`    Explorer: ${p.explorerUrl}`);
    if (p.failedRules?.length) {
      console.log(`    Blocked rules: ${p.failedRules.map((r) => `${r.rule} (${r.detail})`).join("; ")}`);
    }
  }
}

main().catch((err) => {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
