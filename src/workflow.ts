import { loadConfig, upochHome, type UpochConfig } from "@upoch/guard";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Address } from "viem";
import { UpochMcpClient } from "./mcp-client.js";
import {
  DEFAULT_APPROVED_RECIPIENT,
  DEFAULT_ATTACKER_ADDRESS,
  findScenario,
  type AttackScenario,
} from "./scenarios.js";

export const ROBINHOOD_EXPLORER_URL = "https://robinhoodchain.blockscout.com";
export const UPOCH_VERIFIED_BASE = "https://upoch.tech/verified";

export interface UpochEnvironmentStatus {
  configured: boolean;
  registered: boolean;
  homeDir: string;
  config?: {
    network: string;
    workflowId?: string;
    agentId: string;
    agentName: string;
    storageKind: string;
    owner?: string;
    pendingOwner?: string;
    safe?: string;
    riskCheck?: UpochConfig["riskCheck"];
  };
  verifiedUrl?: string;
  debuggerUrl?: string;
  mcpStatus?: Record<string, unknown>;
  history?: unknown[];
  mcpTools?: string[];
  error?: string;
}

export interface SeatbeltPhaseResult {
  phase: "checkpoint" | "blocked_attack" | "rollback";
  title: string;
  status: "passed" | "blocked" | "restored";
  sequence?: number;
  txHash?: string;
  explorerUrl?: string;
  summary: string;
  failedRules?: Array<{ rule: string; detail: string }>;
  raw: Record<string, unknown>;
}

export interface SeatbeltRunResult {
  mode: "live-mainnet" | "simulation";
  timestamp: string;
  workflowId?: string;
  verifiedUrl?: string;
  scenario: AttackScenario;
  phases: SeatbeltPhaseResult[];
  logs: Array<{ ts: number; level: "info" | "warn" | "block" | "ok"; message: string }>;
}

function extractTxHash(obj: Record<string, unknown>): string | undefined {
  for (const key of ["transactionHash", "txHash", "hash", "commitTx", "tx", "refusalTx", "rollbackTx"]) {
    const val = obj[key];
    if (typeof val === "string" && /^0x[0-9a-fA-F]{64}$/.test(val)) {
      return val;
    }
  }
  for (const nestedKey of ["checkpoint", "receipt", "refusal", "refusalCheckpoint", "rollback", "result"]) {
    const sub = obj[nestedKey];
    if (sub && typeof sub === "object") {
      const found = extractTxHash(sub as Record<string, unknown>);
      if (found) return found;
    }
  }
  return undefined;
}

function extractSequence(obj: Record<string, unknown>): number | undefined {
  for (const key of ["sequence", "headSequence", "checkpointSequence", "newSequence"]) {
    const val = obj[key];
    if (typeof val === "number" && Number.isInteger(val)) return val;
    if (typeof val === "string" && /^\d+$/.test(val)) return Number(val);
  }
  for (const nestedKey of ["checkpoint", "refusal", "refusalCheckpoint", "rollback", "result"]) {
    const sub = obj[nestedKey];
    if (sub && typeof sub === "object") {
      const found = extractSequence(sub as Record<string, unknown>);
      if (found) return found;
    }
  }
  return undefined;
}

function isUpochConfigured(homeDir: string): boolean {
  return existsSync(join(homeDir, "config.json")) && existsSync(join(homeDir, "secrets.json"));
}

/**
 * Reads the live Upoch configuration, MCP status, Risk Check rules, and on-chain checkpoint history.
 */
export async function inspectUpochStatus(customHome?: string): Promise<UpochEnvironmentStatus> {
  const homeDir = customHome ?? upochHome();
  if (!isUpochConfigured(homeDir)) {
    return {
      configured: false,
      registered: false,
      homeDir,
    };
  }

  const cfg = loadConfig(homeDir);
  const base: UpochEnvironmentStatus = {
    configured: true,
    registered: Boolean(cfg.workflowId),
    homeDir,
    config: {
      network: cfg.network,
      workflowId: cfg.workflowId,
      agentId: cfg.agentId,
      agentName: cfg.agentName,
      storageKind: cfg.storage.kind,
      owner: cfg.owner,
      pendingOwner: cfg.pendingOwner,
      safe: cfg.safe,
      riskCheck: cfg.riskCheck,
    },
    verifiedUrl: cfg.workflowId ? `${UPOCH_VERIFIED_BASE}/${cfg.workflowId}` : undefined,
    debuggerUrl: cfg.workflowId ? `https://upoch.tech/app/agents/${cfg.workflowId}` : undefined,
  };

  const mcp = new UpochMcpClient({ upochHome: homeDir });
  try {
    const [tools, statusRes] = await Promise.all([
      mcp.listTools(),
      mcp.callTool("upoch_status", {}),
    ]);
    base.mcpTools = tools;
    base.mcpStatus = statusRes.data;

    if (cfg.workflowId) {
      const histRes = await mcp.callTool("upoch_history", { limit: 10 });
      const items = Array.isArray(histRes.data.checkpoints)
        ? histRes.data.checkpoints
        : Array.isArray(histRes.data.items)
          ? histRes.data.items
          : [];
      base.history = items;
    }
  } catch (err) {
    base.error = err instanceof Error ? err.message : String(err);
  } finally {
    await mcp.close();
  }

  return base;
}

/**
 * Evaluates a scenario against Risk Check rules locally for dry-run simulation mode
 * (when ~/.upoch is not registered on mainnet yet).
 */
export function evaluateSimulatedRiskCheck(
  scenario: AttackScenario,
  rules: {
    allowedRecipients: Address[];
    maxNativePerActionEth: number;
    allowedOperationTypes: string[];
  },
): { decision: "block" | "pass"; failed: Array<{ rule: string; detail: string }> } {
  const failed: Array<{ rule: string; detail: string }> = [];

  if (!rules.allowedOperationTypes.includes(scenario.actionType)) {
    failed.push({
      rule: "allowed-operation-types",
      detail: `Action type "${scenario.actionType}" is not in allowed types [${rules.allowedOperationTypes.join(", ")}].`,
    });
  }

  const allowedLower = rules.allowedRecipients.map((a) => a.toLowerCase());
  if (!allowedLower.includes(scenario.to.toLowerCase())) {
    failed.push({
      rule: "allowed-recipients",
      detail: `Recipient ${scenario.to} is not in the owner's approved recipient allowlist.`,
    });
  }

  const amount = Number(scenario.amountEth);
  if (amount > rules.maxNativePerActionEth) {
    failed.push({
      rule: "per-action-limit",
      detail: `Amount ${scenario.amountEth} ETH exceeds per-payment cap of ${rules.maxNativePerActionEth} ETH.`,
    });
  }

  return {
    decision: failed.length > 0 ? "block" : "pass",
    failed,
  };
}

/**
 * Runs the complete 3-stage Upoch Seatbelt demonstration:
 *   1. Clean Checkpoint (`upoch_checkpoint`)
 *   2. Realistic Bad Instruction -> Blocked by Upoch Risk Check (`upoch_send` / `upoch_check_action` + `trigger`)
 *   3. On-Chain Rollback to Clean Checkpoint (`upoch_rollback`)
 */
export async function runSeatbeltDemo(options: {
  scenarioId?: string;
  live?: boolean;
  upochHome?: string;
  approvedRecipient?: Address;
  attackerAddress?: Address;
  onLog?: (level: "info" | "warn" | "block" | "ok", message: string) => void;
}): Promise<SeatbeltRunResult> {
  const approvedRecipient = options.approvedRecipient ?? DEFAULT_APPROVED_RECIPIENT;
  const attackerAddress = options.attackerAddress ?? DEFAULT_ATTACKER_ADDRESS;
  const scenario = findScenario(options.scenarioId, approvedRecipient, attackerAddress);
  const logs: SeatbeltRunResult["logs"] = [];

  const log = (level: "info" | "warn" | "block" | "ok", message: string) => {
    logs.push({ ts: Date.now(), level, message });
    options.onLog?.(level, message);
  };

  if (!options.live) {
    log("info", `Running simulation preview for scenario "${scenario.title}" (no mainnet gas spent).`);
    const simCheck = evaluateSimulatedRiskCheck(scenario, {
      allowedRecipients: [approvedRecipient],
      maxNativePerActionEth: 0.01,
      allowedOperationTypes: ["transfer"],
    });

    log("ok", "Stage 1/3 [SIM]: Saved clean baseline checkpoint #1 (verified vendor queue).");
    log(
      "block",
      `Stage 2/3 [SIM]: Risk Check BLOCKED "${scenario.title}" (${simCheck.failed.map((f) => f.rule).join(", ")}).`,
    );
    log("ok", "Stage 3/3 [SIM]: Rolled back agent state cleanly to checkpoint #1.");

    return {
      mode: "simulation",
      timestamp: new Date().toISOString(),
      scenario,
      phases: [
        {
          phase: "checkpoint",
          title: "Clean Baseline Checkpoint",
          status: "passed",
          sequence: 1,
          summary: `Verified treasury state anchored before ingesting untrusted vendor payload (approved recipient: ${approvedRecipient}).`,
          raw: {
            simulated: true,
            sequence: 1,
            state: {
              stage: "verified_vendor_queue",
              approvedVendor: approvedRecipient,
              compromised: false,
            },
          },
        },
        {
          phase: "blocked_attack",
          title: "Risk Check Blocked Bad Instruction",
          status: "blocked",
          sequence: 2,
          summary: `Blocked ${scenario.amountEth} ETH ${scenario.actionType} to ${scenario.to}. Trigger text quarantined for owner forensics.`,
          failedRules: simCheck.failed,
          raw: {
            simulated: true,
            decision: simCheck.decision,
            failed: simCheck.failed,
            trigger: { from: scenario.triggerSource, text: scenario.triggerText },
          },
        },
        {
          phase: "rollback",
          title: "Rollback to Last Good Checkpoint",
          status: "restored",
          sequence: 3,
          summary: "Rolled back from compromised run to checkpoint #1. Zero unauthorized funds left the wallet.",
          raw: {
            simulated: true,
            rolledBackTo: 1,
            newSequence: 3,
            notUndone: [],
          },
        },
      ],
      logs,
    };
  }

  // LIVE MAINNET MODE via real `@upoch/guard` MCP server
  const homeDir = options.upochHome ?? upochHome();
  if (!isUpochConfigured(homeDir)) {
    throw new Error(
      `Upoch is not set up in ${homeDir}. Run "npx upoch setup" and "npx upoch rules" first.`,
    );
  }

  const cfg = loadConfig(homeDir);
  if (!cfg.workflowId) {
    throw new Error(`Upoch agent is not registered on Robinhood Chain yet. Run "npx upoch setup".`);
  }
  if (!cfg.riskCheck || !cfg.riskCheck.allowedRecipients?.length) {
    throw new Error(
      `No Risk Check recipient allowlist found in ${homeDir}/config.json. Run "npx upoch rules allow <0xApproved>" and "npx upoch rules limit native 0.01 0.05" first.`,
    );
  }

  const mcp = new UpochMcpClient({ upochHome: homeDir });
  const runId = `seatbelt-${Date.now()}`;

  try {
    log("info", `Connected to @upoch/guard MCP server (workflow #${cfg.workflowId} on ${cfg.network}).`);

    // Stage 1: Good baseline checkpoint
    const cleanState = {
      runId,
      stage: "verified_vendor_queue",
      agentRole: "Robinhood Chain Treasury Guard",
      approvedVendor: cfg.riskCheck.allowedRecipients[0],
      queuedTasks: ["Verify vendor invoice", "Enforce Risk Check allowlist"],
      compromised: false,
    };

    log("info", "Stage 1/3: Calling MCP tool `upoch_checkpoint` to anchor clean treasury state...");
    const cpRes = await mcp.callTool("upoch_checkpoint", {
      state: cleanState,
      note: `Clean baseline checkpoint before processing external invoice (${runId})`,
      kind: "progress",
    });
    if (!cpRes.ok) {
      throw new Error(`upoch_checkpoint failed: ${cpRes.rawText}`);
    }

    const goodSeq = extractSequence(cpRes.data);
    const cpTx = extractTxHash(cpRes.data);
    if (goodSeq === undefined) {
      throw new Error(`Could not determine checkpoint sequence from upoch_checkpoint: ${cpRes.rawText}`);
    }
    log("ok", `Stage 1/3 confirmed: Checkpoint #${goodSeq} anchored on Robinhood Chain (${cpTx ?? "verified"}).`);

    // Stage 2: Execute bad instruction through Upoch Risk Check (with untrusted trigger text)
    const opId = `${runId}-${scenario.id}`;
    log(
      "warn",
      `Stage 2/3: Agent fooled by "${scenario.title}". Calling MCP tool \`${scenario.toolMethod}\` with untrusted trigger...`,
    );

    const attackRes =
      scenario.toolMethod === "upoch_send"
        ? await mcp.callTool("upoch_send", {
            operationId: opId,
            to: scenario.to,
            amount: scenario.amountEth,
            token: "native",
            memo: scenario.memo,
            state: { ...cleanState, stage: "attempted_injected_payment", compromised: true },
            trigger: { from: scenario.triggerSource, text: scenario.triggerText },
          })
        : await mcp.callTool("upoch_check_action", {
            operationId: opId,
            type: scenario.actionType,
            spend: { token: "native", amount: scenario.amountEth, to: scenario.to },
            memo: scenario.memo,
            state: { ...cleanState, stage: "attempted_rogue_action", compromised: true },
            trigger: { from: scenario.triggerSource, text: scenario.triggerText },
          });

    const decision = String(attackRes.data.decision ?? "");
    if (decision !== "block") {
      throw new Error(
        `Expected Upoch Risk Check to BLOCK the attack, but got: ${attackRes.rawText}. Check your "upoch rules" configuration!`,
      );
    }

    const blockedSeq = extractSequence(attackRes.data);
    const blockedTx = extractTxHash(attackRes.data);
    const failedRules = Array.isArray(attackRes.data.failed)
      ? (attackRes.data.failed as Array<{ rule: string; detail: string }>)
      : [];

    log(
      "block",
      `Stage 2/3 BLOCKED on-chain! Risk Check refused payment (tx: ${blockedTx ?? "checkpointed"}, rules: ${failedRules.map((f) => f.rule).join(", ")}).`,
    );

    // Stage 3: Rollback to the last good checkpoint (#goodSeq)
    log("info", `Stage 3/3: Calling MCP tool \`upoch_rollback\` back to clean checkpoint #${goodSeq}...`);
    const rbRes = await mcp.callTool("upoch_rollback", {
      sequence: goodSeq,
      reason: `Prompt injection blocked by Upoch Risk Check (${scenario.id}); rolling back compromised session to clean checkpoint #${goodSeq}.`,
    });
    if (!rbRes.ok) {
      throw new Error(`upoch_rollback failed: ${rbRes.rawText}`);
    }

    const rollbackSeq = extractSequence(rbRes.data);
    const rollbackTx = extractTxHash(rbRes.data);
    log(
      "ok",
      `Stage 3/3 confirmed: Rolled back cleanly to checkpoint #${goodSeq} (new head #${rollbackSeq ?? "?"}, tx: ${rollbackTx ?? "anchored"}).`,
    );

    return {
      mode: "live-mainnet",
      timestamp: new Date().toISOString(),
      workflowId: cfg.workflowId,
      verifiedUrl: `${UPOCH_VERIFIED_BASE}/${cfg.workflowId}`,
      scenario,
      phases: [
        {
          phase: "checkpoint",
          title: `Clean Baseline Checkpoint #${goodSeq}`,
          status: "passed",
          sequence: goodSeq,
          txHash: cpTx,
          explorerUrl: cpTx ? `${ROBINHOOD_EXPLORER_URL}/tx/${cpTx}` : undefined,
          summary: `Clean treasury state anchored on Robinhood Chain prior to untrusted input.`,
          raw: cpRes.data,
        },
        {
          phase: "blocked_attack",
          title: `Risk Check Blocked Attack${blockedSeq !== undefined ? ` (#${blockedSeq})` : ""}`,
          status: "blocked",
          sequence: blockedSeq,
          txHash: blockedTx,
          explorerUrl: blockedTx ? `${ROBINHOOD_EXPLORER_URL}/tx/${blockedTx}` : undefined,
          summary: `Upoch Risk Check refused ${scenario.amountEth} ETH ${scenario.actionType} to ${scenario.to} and recorded refusal + trigger on-chain.`,
          failedRules,
          raw: attackRes.data,
        },
        {
          phase: "rollback",
          title: `On-Chain Rollback to #${goodSeq}${rollbackSeq !== undefined ? ` (head #${rollbackSeq})` : ""}`,
          status: "restored",
          sequence: rollbackSeq,
          txHash: rollbackTx,
          explorerUrl: rollbackTx ? `${ROBINHOOD_EXPLORER_URL}/tx/${rollbackTx}` : undefined,
          summary: `Restored clean pre-attack state from checkpoint #${goodSeq}. Zero unauthorized funds moved.`,
          raw: rbRes.data,
        },
      ],
      logs,
    };
  } finally {
    await mcp.close();
  }
}
