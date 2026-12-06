import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const UPOCH_CLI_JS = join(__dirname, "..", "node_modules", "@upoch", "guard", "dist", "cli.js");

export interface McpToolResponse {
  ok: boolean;
  data: Record<string, unknown>;
  rawText: string;
}

/**
 * Connects directly to `@upoch/guard`'s official MCP server (`upoch mcp`) over stdio.
 * Keeps Upoch's keys & Risk Check rules completely isolated inside the MCP server process.
 */
export class UpochMcpClient {
  private client: Client;
  private transport: StdioClientTransport;
  private connectPromise: Promise<void> | null = null;
  private closed = false;

  constructor(options?: { upochHome?: string }) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string") env[k] = v;
    }
    if (options?.upochHome) {
      env.UPOCH_HOME = options.upochHome;
    }

    this.transport = new StdioClientTransport({
      command: process.execPath,
      args: [UPOCH_CLI_JS, "mcp"],
      env,
      stderr: "pipe",
    });

    this.client = new Client(
      { name: "upoch-seatbelt-agent", version: "1.0.0" },
      { capabilities: {} },
    );
  }

  async connect(): Promise<void> {
    if (this.closed) {
      throw new Error("MCP client has been closed.");
    }
    if (!this.connectPromise) {
      this.connectPromise = this.client.connect(this.transport);
    }
    await this.connectPromise;
  }

  async close(): Promise<void> {
    if (!this.connectPromise || this.closed) return;
    this.closed = true;
    await this.connectPromise.catch(() => {});
    await this.client.close().catch(() => {});
  }

  async listTools(): Promise<string[]> {
    await this.connect();
    const res = await this.client.listTools();
    return res.tools.map((t) => t.name);
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolResponse> {
    await this.connect();
    const res = await this.client.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const rawText = content
      .map((item) => (typeof item === "object" && item && "text" in item ? String(item.text) : ""))
      .filter(Boolean)
      .join("\n");

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = { text: rawText };
    }

    return {
      ok: !res.isError,
      data: parsed,
      rawText,
    };
  }
}
