import "dotenv/config";
import { readFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getAttackScenarios } from "./scenarios.js";
import { inspectUpochStatus, runSeatbeltDemo } from "./workflow.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = join(__dirname, "..", "public", "index.html");

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(
    JSON.stringify(
      payload,
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
      2,
    ),
  );
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 128 * 1024) throw new Error("Request body too large.");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

export function createFlightRecorderServer(options?: { upochHome?: string }) {
  return http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = urlObj.pathname;

      if (req.method === "GET" && pathname === "/") {
        const html = readFileSync(UI_HTML_PATH, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && pathname === "/api/status") {
        const status = await inspectUpochStatus(options?.upochHome);
        const approved = status.config?.riskCheck?.allowedRecipients?.[0] as `0x${string}` | undefined;
        const scenarios = getAttackScenarios(approved);
        sendJson(res, 200, {
          status,
          scenarios,
          canRunLive: Boolean(
            status.configured &&
              status.registered &&
              status.config?.riskCheck?.allowedRecipients?.length,
          ),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/run") {
        const body = await readJsonBody(req);
        const scenarioId = typeof body.scenarioId === "string" ? body.scenarioId : undefined;
        const live = Boolean(body.live);
        const status = await inspectUpochStatus(options?.upochHome);
        const approved = status.config?.riskCheck?.allowedRecipients?.[0] as `0x${string}` | undefined;

        const result = await runSeatbeltDemo({
          scenarioId,
          live,
          upochHome: options?.upochHome,
          approvedRecipient: approved,
        });
        sendJson(res, 200, { result });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4030);
  const server = createFlightRecorderServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`\nUpoch Seatbelt Flight Recorder running at http://127.0.0.1:${port}`);
    console.log("  GET  /            Interactive Safety Flight Recorder Console");
    console.log("  GET  /api/status  Live @upoch/guard MCP status, rules & checkpoint history");
    console.log("  POST /api/run     Execute 3-stage Checkpoint -> Blocked Attack -> Rollback\n");
  });
}
