import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveProjectDir, toolCallError, toolCallResult, toolDefinitions } from "../src/mcp/server.js";
import { parseHookPayload, runHook } from "../src/mcp/deepschema-hook.js";
import { DeepWorkBridgeError } from "../src/bridge.js";

const root = process.cwd();
const requiredToolNames = [
  "deepwork_get_workflows",
  "deepwork_register_session_job",
  "deepwork_get_session_job",
  "deepwork_start_workflow",
  "deepwork_finished_step",
  "deepwork_abort_workflow",
  "deepwork_go_to_step",
  "deepwork_get_review_instructions",
  "deepwork_get_configured_reviews",
  "deepwork_mark_review_as_passed",
  "deepwork_get_named_schemas",
];

type JsonRpcResponse = {
  id?: number;
  result?: {
    tools?: Array<{ name: string; description: string; inputSchema: { type?: string } }>;
    content?: Array<{ type: string; text: string }>;
    serverInfo?: { name: string };
    isError?: boolean;
  };
  error?: { message: string };
};

class McpStdioClient {
  private readonly child;
  private buffer = "";
  private readonly pending = new Map<number, (response: JsonRpcResponse) => void>();
  private nextId = 1;

  constructor(cwd: string, projectDir: string) {
    const env: NodeJS.ProcessEnv = { ...process.env, DEEPWORK_PROJECT_DIR: projectDir };
    // Keep discovery deterministic when the developer machine configures extra job folders.
    delete env.DEEPWORK_ADDITIONAL_JOBS_FOLDERS;
    this.child = spawn(
      process.execPath,
      [join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "src", "mcp", "server.ts")],
      { cwd, env, stdio: ["pipe", "pipe", "pipe"] },
    );
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      let newlineIndex = this.buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = this.buffer.slice(0, newlineIndex).trim();
        this.buffer = this.buffer.slice(newlineIndex + 1);
        if (line) {
          const message = JSON.parse(line) as JsonRpcResponse;
          if (typeof message.id === "number") this.pending.get(message.id)?.(message);
        }
        newlineIndex = this.buffer.indexOf("\n");
      }
    });
  }

  request(method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const promise = new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method} response`)), 20_000);
      this.pending.set(id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return promise;
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  stop(): void {
    this.child.kill();
  }
}

describe("DeepWork MCP server over stdio", () => {
  const fixtureProject = join(root, "test", "fixtures", "projects", "fruits");
  let client: McpStdioClient;

  beforeAll(async () => {
    client = new McpStdioClient(root, fixtureProject);
    const initialize = await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "deepwork-tests", version: "0.0.0" },
    });
    expect(initialize.result?.serverInfo?.name).toBe("deepwork");
    client.notify("notifications/initialized");
  }, 30_000);

  afterAll(async () => {
    client?.stop();
    // Workflow discovery copies job.schema.json into the project; keep the fixture clean.
    await rm(join(fixtureProject, ".deepwork", "job.schema.json"), { force: true });
  });

  // Covers the Claude Code MCP bridge exposure of the PI-REQ-002.1 native tool surface.
  it("lists the full deepwork tool surface", async () => {
    const response = await client.request("tools/list", {});
    const tools = response.result?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toEqual(requiredToolNames);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe("object");
    }
  }, 30_000);

  // Covers the Claude Code MCP bridge dispatch of PI-REQ-002.3.1 workflow discovery.
  it("executes deepwork_get_workflows against the project directory", async () => {
    const response = await client.request("tools/call", { name: "deepwork_get_workflows", arguments: {} });
    expect(response.result?.isError).toBeFalsy();
    const text = response.result?.content?.[0]?.text ?? "";
    const workflows = JSON.parse(text) as { jobs?: Array<{ name: string }> };
    expect(workflows.jobs?.some((job) => job.name === "fruits")).toBe(true);
  }, 30_000);

  // Covers MCP error surfacing for the PI-REQ-002.14 bridge error contract.
  it("returns tool errors as isError results instead of protocol failures", async () => {
    const response = await client.request("tools/call", {
      name: "deepwork_start_workflow",
      arguments: { goal: "test", job_name: "missing_job", workflow_name: "missing" },
    });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text ?? "").toContain("missing_job");
  }, 30_000);

  // Covers MCP error surfacing for the PI-REQ-002.14 bridge error contract.
  it("rejects unknown tools with an isError result", async () => {
    const response = await client.request("tools/call", { name: "deepwork_not_a_tool", arguments: {} });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text ?? "").toContain("Unknown tool");
  }, 30_000);
});

describe("MCP server helpers", () => {
  // Covers parity between the MCP tool list and the PI-REQ-002.1 tool surface.
  it("keeps tool definitions aligned with the required native tool surface", () => {
    expect(toolDefinitions.map((tool) => tool.name)).toEqual(requiredToolNames);
  });

  // Covers project-root resolution for the Claude Code bridge to the PI-REQ-002 tools.
  it("resolves the project directory from DEEPWORK_PROJECT_DIR with placeholder and empty fallbacks", () => {
    expect(resolveProjectDir({ DEEPWORK_PROJECT_DIR: "/some/project" }, "/cwd")).toBe("/some/project");
    expect(resolveProjectDir({ DEEPWORK_PROJECT_DIR: "${CLAUDE_PROJECT_DIR}" }, "/cwd")).toBe("/cwd");
    expect(resolveProjectDir({ DEEPWORK_PROJECT_DIR: "  " }, "/cwd")).toBe("/cwd");
    expect(resolveProjectDir({}, "/cwd")).toBe("/cwd");
  });

  // Covers MCP text-content serialization of PI-REQ-002 tool results.
  it("serializes string and structured tool results as text content", () => {
    expect(toolCallResult("done").content[0].text).toBe("done");
    expect(JSON.parse(toolCallResult({ ok: true }).content[0].text)).toEqual({ ok: true });
  });

  // Covers MCP error surfacing for the PI-REQ-002.14 bridge error contract.
  it("includes bridge error details in error results", () => {
    const result = toolCallError(new DeepWorkBridgeError("boom", { error_type: "ValueError" }));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("boom");
    expect(result.content[0].text).toContain("ValueError");
  });
});

describe("DeepSchema Claude Code hook", () => {
  // Covers the Claude Code hook bridge for PI-REQ-001.11 DeepSchema write feedback.
  it("parses Write/Edit payloads and ignores other tools or malformed input", () => {
    expect(parseHookPayload(JSON.stringify({ cwd: "/p", tool_name: "Write", tool_input: { file_path: "a.md" } })))
      .toEqual({ cwd: "/p", toolName: "write", filePath: "a.md" });
    expect(parseHookPayload(JSON.stringify({ cwd: "/p", tool_name: "MultiEdit", tool_input: { file_path: "a.md" } })))
      .toEqual({ cwd: "/p", toolName: "edit", filePath: "a.md" });
    expect(parseHookPayload(JSON.stringify({ cwd: "/p", tool_name: "Bash", tool_input: { file_path: "a.md" } }))).toBeNull();
    expect(parseHookPayload(JSON.stringify({ cwd: "/p", tool_name: "Write", tool_input: {} }))).toBeNull();
    expect(parseHookPayload("not json")).toBeNull();
  });

  // Covers the Claude Code hook bridge for PI-REQ-001.11 DeepSchema write feedback.
  it("stays silent for files without applicable DeepSchemas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "deepwork-hook-"));
    try {
      const output = await runHook(JSON.stringify({
        cwd: dir,
        tool_name: "Write",
        tool_input: { file_path: join(dir, "notes.md") },
      }));
      expect(output).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
