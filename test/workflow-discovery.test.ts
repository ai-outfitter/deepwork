import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getJobFolders, getWorkflowsNative, loadAllJobs, parseJobDefinition } from "../src/workflows/discovery.js";

const tempDirs: string[] = [];
let previousStandardJobsDir: string | undefined;
let previousAdditionalJobsFolders: string | undefined;

beforeEach(async () => {
  previousStandardJobsDir = process.env.DEEPWORK_STANDARD_JOBS_DIR;
  previousAdditionalJobsFolders = process.env.DEEPWORK_ADDITIONAL_JOBS_FOLDERS;
  process.env.DEEPWORK_STANDARD_JOBS_DIR = await makeTempDir("empty-standard");
  delete process.env.DEEPWORK_ADDITIONAL_JOBS_FOLDERS;
});

afterEach(async () => {
  restoreEnv("DEEPWORK_STANDARD_JOBS_DIR", previousStandardJobsDir);
  restoreEnv("DEEPWORK_ADDITIONAL_JOBS_FOLDERS", previousAdditionalJobsFolders);
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("workflow discovery", () => {
  // Covers PI-REQ-002.1.7.
  it("copies job.schema.json into the project .deepwork directory", async () => {
    const project = await makeProject();
    await writeProjectJob(project, "alpha", validJobYaml({ jobName: "alpha" }));

    await getWorkflowsNative(project);

    const copiedSchema = join(project, ".deepwork", "job.schema.json");
    expect(existsSync(copiedSchema)).toBe(true);
    expect(JSON.parse(await readFile(copiedSchema, "utf8"))).toHaveProperty("$schema");
  });

  // Covers PI-REQ-001.13.1 and PI-REQ-002.2.8 for packaged standard job discovery.
  it("loads bundled standard jobs when no standard jobs override is configured", async () => {
    const project = await makeProject();
    delete process.env.DEEPWORK_STANDARD_JOBS_DIR;

    const result = await getWorkflowsNative(project);

    const jobNames = result.jobs.map((job) => job.name);
    expect(jobNames).toContain("classifier");
    expect(jobNames).toContain("deepwork_jobs");
    expect(jobNames).toContain("deepwork_reviews");
    expect(jobNames).toContain("deepplan");
    expect(result.jobs.find((job) => job.name === "deepwork_jobs")?.workflows.map((workflow) => workflow.name)).toContain("new_job");
    expect(result.jobs.find((job) => job.name === "classifier")?.workflows.map((workflow) => workflow.name)).toEqual([
      "boolean",
      "ranking",
    ]);
    expect(result.errors).toEqual([]);
  });

  // Covers PI-REQ-001.13.1 and PI-REQ-002.2.8 for job discovery ordering compatibility.
  it("loads project jobs before standard jobs and skips duplicate directory names", async () => {
    const project = await makeProject();
    const standardRoot = await makeTempDir("standard-jobs");
    process.env.DEEPWORK_STANDARD_JOBS_DIR = standardRoot;

    await writeProjectJob(project, "dupe", validJobYaml({ jobName: "project_job", summary: "Project wins" }));
    await writeJob(standardRoot, "dupe", validJobYaml({ jobName: "standard_job", summary: "Standard loses" }));
    await writeJob(standardRoot, "standard_only", validJobYaml({ jobName: "standard_only", summary: "Standard only" }));

    const { jobs, errors } = await loadAllJobs(project);

    expect(errors).toEqual([]);
    expect(jobs.map((job) => job.name)).toEqual(["project_job", "standard_only"]);
    expect(jobs[0].summary).toBe("Project wins");
  });

  // Covers PI-REQ-001.13.1 and PI-REQ-002.10.2-style environment-configured source discovery for workflow jobs.
  it("appends colon-delimited additional job folders after project and standard folders", async () => {
    const project = await makeProject();
    const extraOne = await makeTempDir("extra-one");
    const extraTwo = await makeTempDir("extra-two");
    process.env.DEEPWORK_ADDITIONAL_JOBS_FOLDERS = `${extraOne}:  :${extraTwo}`;

    await writeJob(extraOne, "extra_one", validJobYaml({ jobName: "extra_one" }));
    await writeJob(extraTwo, "extra_two", validJobYaml({ jobName: "extra_two" }));

    const folders = await getJobFolders(project);
    const { jobs } = await loadAllJobs(project);

    expect(folders.slice(-2)).toEqual([extraOne, extraTwo]);
    expect(jobs.map((job) => job.name)).toEqual(["extra_one", "extra_two"]);
  });

  // Covers PI-REQ-002.12.2 and PI-REQ-002.12.3 for invalid-job detection during discovery.
  it("does not let an invalid project duplicate hide a valid standard job with the same directory name", async () => {
    const project = await makeProject();
    const standardRoot = await makeTempDir("standard-jobs");
    process.env.DEEPWORK_STANDARD_JOBS_DIR = standardRoot;

    await writeProjectJob(project, "same_dir", "name: INVALID-NAME\n");
    await writeJob(standardRoot, "same_dir", validJobYaml({ jobName: "standard_same_dir" }));

    const { jobs, errors } = await loadAllJobs(project);

    expect(errors).toHaveLength(1);
    expect(errors[0].job_name).toBe("same_dir");
    expect(jobs.map((job) => job.name)).toEqual(["standard_same_dir"]);
  });

  // Covers PI-REQ-002.3.6 and PI-REQ-002.13.4.
  it("formats agent workflow invocation without MCP tool names", async () => {
    const project = await makeProject();
    await writeProjectJob(project, "agent_job", validJobYaml({ jobName: "agent_job", agent: "reviewer" }));

    const result = await getWorkflowsNative(project);

    expect(result.jobs[0].workflows[0].how_to_invoke).toContain('subagent_type="reviewer"');
    expect(result.jobs[0].workflows[0].how_to_invoke).toContain("deepwork_start_workflow");
    expect(result.jobs[0].workflows[0].how_to_invoke).not.toContain("mcp__");
  });
});

describe("workflow parsing validations", () => {
  // Covers PI-REQ-001.13.1, PI-REQ-002.2.8, PI-REQ-002.6.8, and PI-REQ-002.6.12 for parser defaults and inline Draft 7 schemas.
  it("parses defaults and optional fields used by runtime workflow steps", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "rich", richJobYaml());

    const job = await parseJobDefinition(jobDir);

    expect(job.workflows.full.agent).toBe("planner");
    expect(job.workflows.full.common_job_info).toBe("Shared context");
    expect(job.workflows.full.post_workflow_instructions).toBe("Done");
    expect(job.workflows.full.steps[0].inputs.seed.required).toBe(true);
    expect(job.workflows.full.steps[0].outputs.report.required).toBe(false);
    expect(job.step_arguments[1].review?.strategy).toBe("individual");
    expect(job.step_arguments[1].json_schema).toEqual({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
    });
  });

  // Covers PI-REQ-002.6.8, PI-REQ-002.6.11, and PI-REQ-002.6.12 for external Draft 2020-12 schema discovery.
  it("loads and compiles a job-relative draft 2020-12 output schema", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "external_schema", externalSchemaJobYaml());
    await writeFile(
      join(jobDir, "result.schema.json"),
      JSON.stringify({
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["valid"],
        properties: { valid: { const: true } },
      }),
    );

    const job = await parseJobDefinition(jobDir);

    expect(job.step_arguments[0].json_schema_path).toBe("result.schema.json");
    expect(job.step_arguments[0].json_schema).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
    });
  });

  // Covers PI-REQ-002.6.10 and PI-REQ-002.6.11 for unsafe and missing schema paths.
  it.each([
    {
      name: "absolute schema paths",
      schemaPath: "/tmp/result.schema.json",
      message: "json_schema_path must be relative to the job directory",
    },
    {
      name: "schema paths that escape the job directory",
      schemaPath: "../result.schema.json",
      message: "json_schema_path must stay in the job directory",
    },
    {
      name: "missing schema files",
      schemaPath: "missing.schema.json",
      message: "Failed to read JSON Schema file",
    },
  ])("rejects $name", async ({ schemaPath, message }) => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "invalid_schema_path", externalSchemaJobYaml(schemaPath));

    await expect(parseJobDefinition(jobDir)).rejects.toThrow(message);
  });

  // Covers PI-REQ-002.6.10 for schema paths that escape through a symbolic link.
  it("rejects a schema path that escapes the job directory through a symbolic link", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "schema_symlink", externalSchemaJobYaml("linked.schema.json"));
    const outsideSchema = join(project, "outside.schema.json");
    await writeFile(outsideSchema, JSON.stringify({ type: "object" }));
    await symlink(outsideSchema, join(jobDir, "linked.schema.json"));

    await expect(parseJobDefinition(jobDir)).rejects.toThrow("json_schema_path must stay in the job directory");
  });

  // Covers PI-REQ-002.6.11 for invalid external schema JSON.
  it("rejects invalid external schema JSON during discovery", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "invalid_schema_json", externalSchemaJobYaml());
    await writeFile(join(jobDir, "result.schema.json"), "not JSON");

    await expect(parseJobDefinition(jobDir)).rejects.toThrow("Failed to parse JSON Schema file");
  });

  // Covers PI-REQ-002.6.11 for schemas that AJV cannot compile.
  it("rejects an external schema that AJV cannot compile", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "invalid_schema", externalSchemaJobYaml());
    await writeFile(
      join(jobDir, "result.schema.json"),
      JSON.stringify({ $schema: "http://json-schema.org/draft-07/schema#", type: "not-a-json-schema-type" }),
    );

    await expect(parseJobDefinition(jobDir)).rejects.toThrow("Failed to compile JSON Schema file");
  });

  // Covers PI-REQ-002.6.11 for external schema files that do not declare a dialect. The
  // declaration selects the AJV build, so an absent or non-string value must not compile as Draft 7.
  it.each([
    { name: "a missing $schema declaration", schema: { type: "object" } },
    { name: "a non-string $schema declaration", schema: { $schema: 2020, type: "object" } },
    { name: "an object $schema declaration", schema: { $schema: { $ref: "2020-12" }, type: "object" } },
  ])("rejects an external schema with $name", async ({ name, schema }) => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, `no_dialect_${name.replace(/\W+/g, "_")}`, externalSchemaJobYaml());
    await writeFile(join(jobDir, "result.schema.json"), JSON.stringify(schema));

    await expect(parseJobDefinition(jobDir)).rejects.toThrow(
      "JSON Schema file 'result.schema.json' must declare '$schema' as a string",
    );
  });

  // Covers PI-REQ-002.6.12 by keeping inline schemas usable without a dialect declaration.
  it("accepts an inline schema that omits the $schema declaration", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(
      project,
      "inline_no_dialect",
      externalSchemaJobYaml().replace(
        '    json_schema_path: "result.schema.json"\n',
        "    json_schema:\n      type: object\n",
      ),
    );

    const job = await parseJobDefinition(jobDir);

    expect(job.step_arguments[0].json_schema).toEqual({ type: "object" });
    expect(job.step_arguments[0].json_schema_path).toBeUndefined();
  });

  // Covers PI-REQ-002.6.9 for mutually exclusive schema fields.
  it("rejects simultaneous inline and file schemas", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(
      project,
      "two_schemas",
      externalSchemaJobYaml("result.schema.json", "    json_schema:\n      type: object\n"),
    );

    await expect(parseJobDefinition(jobDir)).rejects.toThrow("Job definition validation failed");
  });

  // Covers PI-REQ-002.6.9 for schemas on non-file arguments.
  it("rejects an output schema on a string argument", async () => {
    const project = await makeProject();
    const yaml = externalSchemaJobYaml().replace("type: file_path", "type: string");
    const jobDir = await writeProjectJob(project, "string_schema", yaml);

    await expect(parseJobDefinition(jobDir)).rejects.toThrow("Job definition validation failed");
  });

  // Covers PI-REQ-002.12.2 and PI-REQ-002.12.3 for schema and semantic parse failures.
  it.each([
    {
      name: "duplicate step names",
      yaml: validJobYaml({ extraStep: "      - name: do_work\n        instructions: Again\n" }),
      message: "duplicate step name 'do_work'",
    },
    {
      name: "unknown input argument refs",
      yaml: validJobYaml({ inputs: "missing: {}" }),
      message: "references non-existent step_argument 'missing' in inputs",
    },
    {
      name: "unknown output argument refs",
      yaml: validJobYaml({ outputs: "missing: {}" }),
      message: "references non-existent step_argument 'missing' in outputs",
    },
    {
      name: "missing same-job subworkflow refs",
      yaml: validJobYaml({ instructionsBlock: "sub_workflow:\n  workflow_name: absent" }),
      message: "references non-existent workflow 'absent'",
    },
    {
      name: "both instructions and subworkflow on a step",
      yaml: validJobYaml({ instructionsBlock: "instructions: Do it\nsub_workflow:\n  workflow_name: helper", helperWorkflow: true }),
      message: "has both 'instructions' and 'sub_workflow'",
    },
    {
      name: "neither instructions nor subworkflow on a step",
      yaml: validJobYaml({ instructionsBlock: "" }),
      message: "has neither 'instructions' nor 'sub_workflow'",
    },
  ])("rejects $name", async ({ yaml, message }) => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(project, "invalid", yaml);

    await expect(parseJobDefinition(jobDir)).rejects.toThrow(message);
  });

  // Covers PI-REQ-001.13.1 by preserving DeepWork's runtime-only validation for cross-job subworkflow references.
  it("allows cross-job subworkflow references because they are validated at runtime", async () => {
    const project = await makeProject();
    const jobDir = await writeProjectJob(
      project,
      "cross_job",
      validJobYaml({ instructionsBlock: "sub_workflow:\n  workflow_job: other_job\n  workflow_name: other_workflow" }),
    );

    await expect(parseJobDefinition(jobDir)).resolves.toHaveProperty("name", "sample_job");
  });
});

async function makeProject(): Promise<string> {
  const project = await makeTempDir("project");
  await mkdir(join(project, ".deepwork", "jobs"), { recursive: true });
  return project;
}

async function makeTempDir(label: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `deepwork-pi-${label}-`));
  tempDirs.push(dir);
  return dir;
}

async function writeProjectJob(project: string, dirName: string, yaml: string): Promise<string> {
  return writeJob(join(project, ".deepwork", "jobs"), dirName, yaml);
}

async function writeJob(root: string, dirName: string, yaml: string): Promise<string> {
  const jobDir = join(root, dirName);
  await mkdir(jobDir, { recursive: true });
  await writeFile(join(jobDir, "job.yml"), yaml);
  return jobDir;
}

function validJobYaml(options: {
  jobName?: string;
  summary?: string;
  agent?: string;
  inputs?: string;
  outputs?: string;
  instructionsBlock?: string;
  extraStep?: string;
  helperWorkflow?: boolean;
} = {}): string {
  const workflowAgent = options.agent ? `    agent: ${options.agent}\n` : "";
  const inputs = indent(options.inputs ?? "seed: {}", 10);
  const outputs = indent(options.outputs ?? "report: {}", 10);
  const instructionsBlock = indent(options.instructionsBlock ?? "instructions: Do the work", 8);
  const extraStep = options.extraStep ?? "";
  const helper = options.helperWorkflow
    ? `
  helper:
    summary: Helper workflow
    steps:
      - name: help
        instructions: Help
`
    : "";

  return `name: ${options.jobName ?? "sample_job"}
summary: ${options.summary ?? "Sample job"}
step_arguments:
  - name: seed
    description: Seed input
    type: string
  - name: report
    description: Report output
    type: file_path
workflows:
  full:
    summary: Full workflow
${workflowAgent}    steps:
      - name: do_work
${instructionsBlock}
        inputs:
${inputs}
        outputs:
${outputs}
${extraStep}${helper}`;
}

function richJobYaml(): string {
  return `name: rich_job
summary: Rich job
step_arguments:
  - name: seed
    description: Seed input
    type: string
  - name: report
    description: Report output
    type: file_path
    json_schema:
      $schema: http://json-schema.org/draft-07/schema#
      type: object
    review:
      strategy: individual
      instructions: Check the report
      agent:
        reviewer: careful
      additional_context:
        all_changed_filenames: true
workflows:
  full:
    summary: Full workflow
    agent: planner
    common_job_info_provided_to_all_steps_at_runtime: Shared context
    post_workflow_instructions: Done
    steps:
      - name: do_work
        instructions: Do the work
        inputs:
          seed: {}
        outputs:
          report:
            required: false
            review:
              strategy: matches_together
              instructions: Check together
        process_requirements:
          testing: Work summary MUST mention tests.
`;
}

function externalSchemaJobYaml(schemaPath = "result.schema.json", extraArgumentFields = ""): string {
  return `name: external_schema_job
summary: External schema job
step_arguments:
  - name: result
    description: Structured result
    type: file_path
    json_schema_path: ${JSON.stringify(schemaPath)}
${extraArgumentFields}workflows:
  full:
    summary: Full workflow
    steps:
      - name: create_result
        instructions: Create the result.
        outputs:
          result: {}
`;
}

function indent(value: string, spaces: number): string {
  if (!value) return "";
  return value
    .split("\n")
    .map((line) => `${" ".repeat(spaces)}${line}`)
    .join("\n");
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}
