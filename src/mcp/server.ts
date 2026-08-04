// MCP stdio server exposing the native DeepWork bridge to MCP clients such as
// Claude Code. Pi does not use this entry point; it loads src/index.ts natively.
import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  abortWorkflow,
  DeepWorkBridgeError,
  finishedStep,
  getConfiguredReviews,
  getNamedSchemas,
  getReviewInstructions,
  getSessionJob,
  getWorkflows,
  goToStep,
  markReviewAsPassed,
  registerSessionJob,
  startWorkflow,
  type BridgeOptions,
  type JsonObject,
  type JsonValue,
} from "../bridge.js";

type JsonSchema = Record<string, unknown>;

type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  execute: (params: JsonObject, options: BridgeOptions) => Promise<JsonValue | string>;
};

const sessionIdSchema: JsonSchema = {
  type: "string",
  description: "Optional DeepWork session ID. Defaults to a session scoped to this MCP server process.",
};
const agentIdSchema: JsonSchema = { type: "string", description: "Optional agent/subagent ID." };

function objectSchema(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

export const toolDefinitions: ToolDefinition[] = [
  {
    name: "deepwork_get_workflows",
    description: "List available DeepWork workflows. Call this first to discover jobs and workflows.",
    inputSchema: objectSchema({}),
    execute: (_params, options) => getWorkflows(options),
  },
  {
    name: "deepwork_register_session_job",
    description: "Register a transient DeepWork job definition scoped to the current session.",
    inputSchema: objectSchema({
      job_name: { type: "string", description: "Session job name. Must match the job YAML name and ^[a-z][a-z0-9_]*$." },
      job_definition_yaml: { type: "string", description: "Complete DeepWork job.yml content to validate and register." },
      session_id: sessionIdSchema,
      agent_id: agentIdSchema,
    }, ["job_name", "job_definition_yaml"]),
    execute: (params, options) => registerSessionJob(params, options),
  },
  {
    name: "deepwork_get_session_job",
    description: "Retrieve a transient DeepWork job definition registered in the current session.",
    inputSchema: objectSchema({
      job_name: { type: "string", description: "Session job name." },
      session_id: sessionIdSchema,
      agent_id: agentIdSchema,
    }, ["job_name"]),
    execute: (params, options) => getSessionJob(params, options),
  },
  {
    name: "deepwork_start_workflow",
    description: "Start a DeepWork workflow and return the first step instructions.",
    inputSchema: objectSchema({
      goal: { type: "string", description: "What the user wants to accomplish." },
      job_name: { type: "string", description: "DeepWork job name." },
      workflow_name: { type: "string", description: "Workflow name within the job." },
      inputs: { type: "object", description: "Optional first-step inputs keyed by argument name." },
      session_id: sessionIdSchema,
      agent_id: agentIdSchema,
    }, ["goal", "job_name", "workflow_name"]),
    execute: (params, options) => startWorkflow(params, options),
  },
  {
    name: "deepwork_finished_step",
    description: "Submit outputs for the current DeepWork step and receive next-step, needs-work, or completion status.",
    inputSchema: objectSchema({
      outputs: { type: "object", description: "Step outputs keyed by declared output name." },
      work_summary: { type: "string", description: "Optional summary of work completed." },
      quality_review_override_reason: { type: "string", description: "Reason to skip quality review for this step." },
      session_id: sessionIdSchema,
      agent_id: agentIdSchema,
    }, ["outputs"]),
    execute: (params, options) => finishedStep(params, options),
  },
  {
    name: "deepwork_abort_workflow",
    description: "Abort the current DeepWork workflow and return to the parent workflow if one exists.",
    inputSchema: objectSchema({
      explanation: { type: "string", description: "Why the workflow is being aborted." },
      session_id: sessionIdSchema,
      agent_id: agentIdSchema,
    }, ["explanation"]),
    execute: (params, options) => abortWorkflow(params, options),
  },
  {
    name: "deepwork_go_to_step",
    description: "Navigate back to a prior step in the current DeepWork workflow without deleting files on disk.",
    inputSchema: objectSchema({
      step_id: { type: "string", description: "Step name to return to." },
      session_id: sessionIdSchema,
      agent_id: agentIdSchema,
    }, ["step_id"]),
    execute: (params, options) => goToStep(params, options),
  },
  {
    name: "deepwork_get_review_instructions",
    description: "Generate DeepWork review tasks for changed files or an explicit file list, including optional PR-cadence reviews. Run the returned review tasks, then mark each review as passed once it has no actionable findings.",
    inputSchema: objectSchema({
      files: { type: "array", items: { type: "string" }, description: "Optional explicit files to review." },
      review_cadence: {
        type: "string",
        enum: ["change_cycle", "pull_request"],
        description: "Review cadence to run. Defaults to change_cycle; use pull_request for PR-level reviews.",
      },
    }),
    execute: (params, options) => getReviewInstructions(params, options),
  },
  {
    name: "deepwork_get_configured_reviews",
    description: "List DeepWork review rules configured for this project, optionally filtered to specific files.",
    inputSchema: objectSchema({
      only_rules_matching_files: { type: "array", items: { type: "string" }, description: "Optional file paths used to filter applicable review rules." },
    }),
    execute: (params, options) => getConfiguredReviews(params, options),
  },
  {
    name: "deepwork_mark_review_as_passed",
    description: "Mark a DeepWork review as passed so it is not re-run until its configured cache invalidation input changes.",
    inputSchema: objectSchema({
      review_id: { type: "string", description: "Review ID from the review instructions." },
    }, ["review_id"]),
    execute: (params, options) => markReviewAsPassed(params, options),
  },
  {
    name: "deepwork_get_named_schemas",
    description: "List named DeepSchemas discovered across project-local, standard, and environment-configured sources.",
    inputSchema: objectSchema({}),
    execute: (_params, options) => getNamedSchemas(options),
  },
];

export function resolveProjectDir(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  const configured = env.DEEPWORK_PROJECT_DIR?.trim();
  // MCP hosts may spawn the server outside the project; DEEPWORK_PROJECT_DIR
  // overrides the working directory. Reject unexpanded ${...} placeholders.
  if (configured && !configured.includes("${")) return configured;
  return cwd;
}

export function resolveSessionId(projectDir: string, env: NodeJS.ProcessEnv = process.env): string {
  // A per-process UUID would strand the workflow stack on every new host
  // session, MCP reconnect, or `codex resume`, and leave the abandoned key in
  // .deepwork/state/pi-workflows.json forever. Pi passes a real harness session
  // ID; MCP hosts expose none, so fall back to an ID that is stable for the
  // project. DEEPWORK_SESSION_ID lets a host supply its own.
  const configured = env.DEEPWORK_SESSION_ID?.trim();
  if (configured && !configured.includes("${")) return configured;
  const digest = createHash("sha256").update(resolve(projectDir)).digest("hex").slice(0, 16);
  return `mcp-${digest}`;
}

export function toolCallResult(value: JsonValue | string): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: "text", text }] };
}

export function toolCallError(error: unknown): { content: Array<{ type: "text"; text: string }>; isError: boolean } {
  const parts = [error instanceof Error ? error.message : String(error)];
  if (error instanceof DeepWorkBridgeError && error.details) {
    parts.push(JSON.stringify(error.details, null, 2));
  }
  return { content: [{ type: "text", text: parts.join("\n") }], isError: true };
}

export function createDeepWorkMcpServer(input?: { projectDir?: string; sessionId?: string }): Server {
  const projectDir = input?.projectDir ?? resolveProjectDir();
  const sessionId = input?.sessionId ?? resolveSessionId(projectDir);
  const toolsByName = new Map(toolDefinitions.map((tool) => [tool.name, tool]));

  const server = new Server(
    { name: "deepwork", version: packageVersion() },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: toolDefinitions.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = toolsByName.get(request.params.name);
    if (!tool) return toolCallError(new Error(`Unknown tool: ${request.params.name}`));
    const params = (request.params.arguments ?? {}) as JsonObject;
    const options: BridgeOptions = {
      cwd: projectDir,
      sessionId: typeof params.session_id === "string" && params.session_id ? params.session_id : sessionId,
      ...(typeof params.agent_id === "string" && params.agent_id ? { agentId: params.agent_id } : {}),
    };
    try {
      return toolCallResult(await tool.execute(params, options));
    } catch (error) {
      return toolCallError(error);
    }
  });

  return server;
}

function packageVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    return String((require("../../package.json") as { version?: string }).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
}

async function main(): Promise<void> {
  const server = createDeepWorkMcpServer();
  await server.connect(new StdioServerTransport());
}

export function isDirectExecution(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  // npm installs a bin as a symlink, so process.argv[1] is the link while
  // import.meta.url is the resolved target. Comparing them raw makes the server
  // exit silently when launched as `deepwork-mcp`, and the host then reports
  // "connection closed: initialize response".
  try {
    return pathToFileURL(realpathSync(argv1)).href === pathToFileURL(realpathSync(fileURLToPath(moduleUrl))).href;
  } catch {
    return moduleUrl === pathToFileURL(argv1).href;
  }
}

// Only start the stdio transport when executed directly, so tests can import
// the server factory without binding stdin/stdout.
if (isDirectExecution(process.argv[1], import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
