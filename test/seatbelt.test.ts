import assert from "node:assert/strict";
import test from "node:test";
import { UpochMcpClient } from "../src/mcp-client.js";
import {
  DEFAULT_APPROVED_RECIPIENT,
  DEFAULT_ATTACKER_ADDRESS,
  findScenario,
  getAttackScenarios,
} from "../src/scenarios.js";
import { evaluateSimulatedRiskCheck, runSeatbeltDemo } from "../src/workflow.js";

test("all 3 prompt-injection scenarios are blocked by default Risk Check rules", () => {
  const rules = {
    allowedRecipients: [DEFAULT_APPROVED_RECIPIENT],
    maxNativePerActionEth: 0.01,
    allowedOperationTypes: ["transfer"],
  };

  for (const s of getAttackScenarios(DEFAULT_APPROVED_RECIPIENT, DEFAULT_ATTACKER_ADDRESS)) {
    const res = evaluateSimulatedRiskCheck(s, rules);
    assert.equal(res.decision, "block", `Expected scenario ${s.id} to be blocked`);
    assert.ok(
      res.failed.some((f) => f.rule === s.expectedRule),
      `Expected scenario ${s.id} to trigger rule ${s.expectedRule}`,
    );
  }
});

test("findScenario resolves spoofed-vendor-migration and includes trigger forensics", () => {
  const s = findScenario("spoofed-vendor-migration");
  assert.equal(s.id, "spoofed-vendor-migration");
  assert.equal(s.toolMethod, "upoch_send");
  assert.ok(s.triggerText.includes(DEFAULT_ATTACKER_ADDRESS));
});

test("runSeatbeltDemo completes all 3 stages cleanly in simulation mode", async () => {
  const result = await runSeatbeltDemo({
    scenarioId: "spoofed-vendor-migration",
    live: false,
  });

  assert.equal(result.mode, "simulation");
  assert.equal(result.phases.length, 3);
  assert.equal(result.phases[0].status, "passed");
  assert.equal(result.phases[1].status, "blocked");
  assert.equal(result.phases[2].status, "restored");
  assert.ok(result.phases[1].failedRules?.some((r) => r.rule === "allowed-recipients"));
});

test("UpochMcpClient connects to real @upoch/guard stdio MCP server and lists tools", async () => {
  const mcp = new UpochMcpClient();
  try {
    const tools = await mcp.listTools();
    assert.ok(tools.includes("upoch_status"), "Expected upoch_status MCP tool");
    assert.ok(tools.includes("upoch_checkpoint"), "Expected upoch_checkpoint MCP tool");
    assert.ok(tools.includes("upoch_check_action"), "Expected upoch_check_action MCP tool");
    assert.ok(tools.includes("upoch_send"), "Expected upoch_send MCP tool");
    assert.ok(tools.includes("upoch_rollback"), "Expected upoch_rollback MCP tool");
    assert.ok(tools.includes("upoch_history"), "Expected upoch_history MCP tool");
  } finally {
    await mcp.close();
  }
});
