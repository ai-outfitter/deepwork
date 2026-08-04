import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function pluginRelativePath(value: string): string {
  return value.replace("${CLAUDE_PLUGIN_ROOT}", root).replace(/^"|"$/g, "");
}

async function readJson<T>(...segments: string[]): Promise<T> {
  return JSON.parse(await readFile(join(root, ...segments), "utf8")) as T;
}

type PluginManifest = {
  name: string;
  version: string;
  description: string;
  license: string;
  mcpServers: string;
};
type McpConfig = { mcpServers: Record<string, { command: string; args?: string[]; cwd?: string }> };

describe("harness plugin packaging", () => {
  // Covers the Claude Code packaging counterpart to the PI-REQ-001.1 package layout.
  it("declares a Claude manifest whose MCP config lives in a file, not inline", async () => {
    const manifest = await readJson<PluginManifest>(".claude-plugin", "plugin.json");
    const pkg = await readJson<{ version: string }>("package.json");

    expect(manifest.name).toBe("deepwork");
    expect(manifest.description).toEqual(expect.any(String));
    expect(manifest.license).toBe("BSL-1.1");
    // Claude falls back to the git SHA without a version, so every commit would
    // read as a new release. release-please keeps this in step with package.json.
    expect(manifest.version).toBe(pkg.version);
    // Claude reads MCP config only from a plugin-root .mcp.json on a marketplace
    // install. An inline block works under --plugin-dir and a custom path never
    // does; both report "MCP servers (0)" once installed.
    expect(manifest.mcpServers).toBeUndefined();
  });

  // Covers the Codex packaging counterpart to the PI-REQ-001.1 package layout.
  it("declares a Codex manifest that mirrors the Claude one", async () => {
    const manifest = await readJson<PluginManifest & { skills: string; hooks: string }>(".codex-plugin", "plugin.json");
    const claude = await readJson<PluginManifest>(".claude-plugin", "plugin.json");

    expect(manifest.name).toBe(claude.name);
    expect(manifest.version).toBe(claude.version);
    expect(manifest.license).toBe(claude.license);
    expect(manifest.mcpServers).toBe("./mcp-servers.codex.json");
    expect(manifest.skills).toBe("./skills/");
    expect(manifest.hooks).toBe("./hooks/hooks.json");
  });

  // Covers the PI-REQ-001.1 package layout surviving a copy-based plugin install.
  it("points Claude at the bundle inside the plugin root and never at node_modules", async () => {
    const config = await readJson<McpConfig>(".mcp.json");
    const server = config.mcpServers.deepwork;
    expect(server).toBeDefined();
    expect(server.command).toBe("node");
    expect(server.args?.[0]).toContain("${CLAUDE_PLUGIN_ROOT}");
    for (const path of server.args ?? []) {
      expect(existsSync(pluginRelativePath(path)), `${path} should resolve inside the plugin root`).toBe(true);
    }
    // A plugin install copies the git tree, which has no node_modules, so a
    // tsx-based launcher can never start.
    const serialized = JSON.stringify(config);
    expect(serialized).not.toContain("node_modules");
    expect(serialized).not.toContain("tsx");
  });

  // Covers the PI-REQ-002 tool surface remaining reachable from Codex.
  it("gives Codex a PATH-resolvable command with no cwd and no variables", async () => {
    const config = await readJson<McpConfig>("mcp-servers.codex.json");
    const server = config.mcpServers.deepwork;
    expect(server).toBeDefined();
    // Codex expands no variables in a manifest MCP command, and a relative path
    // needs cwd:"." which then hands the server the plugin root instead of the
    // user's project. A PATH binary is the only form that starts AND sees the
    // right working directory.
    expect(JSON.stringify(config)).not.toContain("${");
    expect(server.command).not.toContain("/");
    expect(server.cwd).toBeUndefined();
    expect(server.command).toBe("deepwork-mcp");
  });

  // Covers PI-REQ-001.4: the Pi extension must not require MCP configuration.
  it("keeps .mcp.json a Claude-only artifact the Pi extension never reads", async () => {
    expect(existsSync(join(root, ".mcp.json"))).toBe(true);
    for (const file of [join("src", "index.ts"), join("extensions", "index.ts")]) {
      expect(await readFile(join(root, file), "utf8")).not.toContain(".mcp.json");
    }
  });

  // Covers distribution of the PI-REQ-001.1 package to non-Pi harnesses.
  it("publishes a marketplace for each harness so the repo installs directly", async () => {
    const pkg = await readJson<{ version: string }>("package.json");
    const claude = await readJson<{ plugins: Array<{ name: string; source: string; version: string }> }>(
      ".claude-plugin",
      "marketplace.json",
    );
    expect(claude.plugins[0].name).toBe("deepwork");
    expect(claude.plugins[0].source).toBe("./");
    expect(claude.plugins[0].version).toBe(pkg.version);

    const codex = await readJson<{ plugins: Array<{ name: string; source: { path: string } }> }>(
      ".agents",
      "plugins",
      "marketplace.json",
    );
    expect(codex.plugins[0].name).toBe("deepwork");
    expect(codex.plugins[0].source.path).toBe("./");
  });

  // Covers PI-REQ-001.1 package resources resolving from an installed copy.
  it("ships a bundled entry point that runs without node_modules", async () => {
    for (const file of ["server.mjs", "deepschema-hook.mjs", "job.schema.json", "deepschema_schema.json"]) {
      expect(existsSync(join(root, "dist", "mcp", file)), `dist/mcp/${file} should be built`).toBe(true);
    }
    const bundle = await readFile(join(root, "dist", "mcp", "server.mjs"), "utf8");
    // dist/mcp sits exactly as deep as src/workflows, so the moduleDir-relative
    // lookups for standard_jobs/ and package.json still resolve to the root.
    expect(bundle).toContain("#!/usr/bin/env node");
    const pkg = await readJson<{ bin: Record<string, string> }>("package.json");
    expect(pkg.bin["deepwork-mcp"]).toBe("./dist/mcp/server.mjs");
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
  it("registers the DeepSchema write feedback hook against the bundled entry point", async () => {
    const hooks = await readJson<{
      hooks: { PostToolUse: Array<{ matcher: string; hooks: Array<{ type: string; command: string }> }> };
    }>("hooks", "hooks.json");

    const postToolUse = hooks.hooks.PostToolUse;
    expect(postToolUse).toHaveLength(1);
    // Codex routes edits through apply_patch. It accepts Edit and Write as
    // aliases for it, but naming it directly keeps the intent readable.
    expect(postToolUse[0].matcher).toBe("Write|Edit|MultiEdit|apply_patch");
    const command = postToolUse[0].hooks[0];
    expect(command.type).toBe("command");
    // Both harnesses set CLAUDE_PLUGIN_ROOT for hook commands, unlike MCP servers.
    expect(command.command).toContain("${CLAUDE_PLUGIN_ROOT}");
    expect(command.command).not.toContain("node_modules");
    const paths = command.command.match(/"([^"]+)"/g) ?? [];
    for (const path of paths) {
      expect(existsSync(pluginRelativePath(path)), `${path} should resolve inside the plugin root`).toBe(true);
    }
  });

  // Covers dependency declarations for the harness bridge to the PI-REQ-002 tools.
  it("keeps the runtime free of tsx by bundling instead", async () => {
    const pkg = await readJson<{
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    }>("package.json");
    expect(pkg.dependencies["@modelcontextprotocol/sdk"]).toEqual(expect.any(String));
    expect(pkg.devDependencies.esbuild).toEqual(expect.any(String));
    expect(pkg.scripts.build).toEqual(expect.any(String));
  });

  // Covers documentation of the harness bridges alongside the PI-REQ-001.7 docs.
  it("documents Claude Code and Codex support", async () => {
    const doc = await readFile(join(root, "docs", "claude-code.md"), "utf8");
    expect(doc).toContain("--plugin-dir");
    const codex = await readFile(join(root, "docs", "codex.md"), "utf8");
    expect(codex).toContain("codex plugin marketplace add");
    const readme = await readFile(join(root, "README.md"), "utf8");
    expect(readme).toContain("docs/claude-code.md");
    expect(readme).toContain("docs/codex.md");
  });
});
