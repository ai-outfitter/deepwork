import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function pluginRelativePath(value: string): string {
  return value.replace("${CLAUDE_PLUGIN_ROOT}", root).replace(/^"|"$/g, "");
}

describe("Claude Code plugin packaging", () => {
  // Covers the Claude Code packaging counterpart to the PI-REQ-001.1 package layout.
  it("declares a plugin manifest with an inline stdio MCP server", async () => {
    const manifest = JSON.parse(await readFile(join(root, ".claude-plugin", "plugin.json"), "utf8")) as {
      name: string;
      description: string;
      license: string;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };

    expect(manifest.name).toBe("deepwork");
    expect(manifest.description).toEqual(expect.any(String));
    expect(manifest.license).toBe("BSL-1.1");

    const server = manifest.mcpServers.deepwork;
    expect(server).toBeDefined();
    expect(server.command).toContain("${CLAUDE_PLUGIN_ROOT}");
    for (const path of [server.command, ...server.args]) {
      expect(existsSync(pluginRelativePath(path)), `${path} should resolve inside the plugin root`).toBe(true);
    }
  });

  // Covers PI-REQ-001.2 keeping the Pi-facing package free of MCP configuration.
  it("does not ship a repo-root .mcp.json so Pi installs stay MCP-free", () => {
    expect(existsSync(join(root, ".mcp.json"))).toBe(false);
  });

  // Covers the Claude Code counterpart to the PI-REQ-001.6 prompt/skill dispatch resources.
  it("ships /deepwork and /review commands with valid frontmatter", async () => {
    for (const command of ["deepwork", "review"]) {
      const source = await readFile(join(root, "commands", `${command}.md`), "utf8");
      const frontmatter = source.match(/^---\n([\s\S]*?)\n---/);
      expect(frontmatter, `${command} command should have YAML frontmatter`).not.toBeNull();
      const metadata = parseYaml(frontmatter?.[1] ?? "") as { description?: string };
      expect(metadata.description).toEqual(expect.any(String));
      expect(source).toContain("$ARGUMENTS");
    }
  });

  // Covers alignment with the PI-REQ-001.6.7 dispatch prompt tool references.
  it("keeps the /deepwork command aligned with the tool surface used by the Pi prompt", async () => {
    const command = await readFile(join(root, "commands", "deepwork.md"), "utf8");
    for (const toolName of ["deepwork_get_workflows", "deepwork_start_workflow", "deepwork_finished_step", "deepwork_abort_workflow", "deepwork_go_to_step"]) {
      expect(command).toContain(toolName);
    }
  });

  // Covers the Claude Code hook counterpart to PI-REQ-001.11 DeepSchema write feedback.
  it("registers the DeepSchema write feedback hook against an existing entry point", async () => {
    const hooks = JSON.parse(await readFile(join(root, "hooks", "hooks.json"), "utf8")) as {
      hooks: { PostToolUse: Array<{ matcher: string; hooks: Array<{ type: string; command: string }> }> };
    };

    const postToolUse = hooks.hooks.PostToolUse;
    expect(postToolUse).toHaveLength(1);
    expect(postToolUse[0].matcher).toBe("Write|Edit|MultiEdit");
    const command = postToolUse[0].hooks[0];
    expect(command.type).toBe("command");
    for (const segment of command.command.split(/"\s+"/)) {
      expect(existsSync(pluginRelativePath(segment)), `${segment} should resolve inside the plugin root`).toBe(true);
    }
  });

  // Covers dependency declarations for the Claude Code bridge to the PI-REQ-002 tools.
  it("declares the runtime dependencies the plugin needs after npm ci", async () => {
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@modelcontextprotocol/sdk"]).toEqual(expect.any(String));
    expect(pkg.devDependencies.tsx).toEqual(expect.any(String));
  });

  // Covers documentation of the Claude Code bridge alongside the PI-REQ-001.7 docs.
  it("documents Claude Code support", async () => {
    const doc = await readFile(join(root, "docs", "claude-code.md"), "utf8");
    expect(doc).toContain("--plugin-dir");
    expect(doc).toContain("claude mcp add");
    const readme = await readFile(join(root, "README.md"), "utf8");
    expect(readme).toContain("docs/claude-code.md");
  });
});
