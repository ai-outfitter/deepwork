// Claude Code PostToolUse hook entry point. Reads the hook payload from
// stdin, runs the native DeepSchema write hook, and emits additionalContext
// when a written file matches a DeepSchema. Pi does not use this entry point;
// it delivers the same feedback through the native tool_result hook.
import { pathToFileURL } from "node:url";
import { runDeepSchemaWriteHookNative } from "../deepschema/write-hook.js";

type HookPayload = {
  cwd?: string;
  tool_name?: string;
  tool_input?: { file_path?: string };
};

export function parseHookPayload(raw: string): { cwd: string; toolName: string; filePath: string } | null {
  let payload: HookPayload;
  try {
    payload = JSON.parse(raw) as HookPayload;
  } catch {
    return null;
  }
  const filePath = payload.tool_input?.file_path;
  const toolName = normalizeToolName(payload.tool_name);
  if (!toolName || typeof filePath !== "string" || filePath.length === 0) return null;
  return { cwd: payload.cwd || process.cwd(), toolName, filePath };
}

function normalizeToolName(toolName: unknown): string | null {
  if (typeof toolName !== "string") return null;
  const normalized = toolName.toLowerCase();
  if (normalized === "write") return "write";
  if (normalized === "edit" || normalized === "multiedit") return "edit";
  return null;
}

export async function runHook(raw: string): Promise<string | null> {
  const parsed = parseHookPayload(raw);
  if (!parsed) return null;
  const context = await runDeepSchemaWriteHookNative(parsed.cwd, parsed.toolName, parsed.filePath);
  if (!context) return null;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: context,
    },
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  try {
    const output = await runHook(await readStdin());
    if (output) process.stdout.write(`${output}\n`);
  } catch {
    // Hook feedback is best-effort; never fail the user's Write/Edit call.
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
