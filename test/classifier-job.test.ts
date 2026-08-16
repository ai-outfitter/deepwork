import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finishedStep, startWorkflow, type BridgeOptions, type JsonValue } from "../src/bridge.js";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const standardJobsRoot = join(repositoryRoot, "standard_jobs");
const tempDirs: string[] = [];
let previousStandardJobsDir: string | undefined;

beforeEach(() => {
  previousStandardJobsDir = process.env.DEEPWORK_STANDARD_JOBS_DIR;
  process.env.DEEPWORK_STANDARD_JOBS_DIR = standardJobsRoot;
});

afterEach(async () => {
  if (previousStandardJobsDir === undefined) delete process.env.DEEPWORK_STANDARD_JOBS_DIR;
  else process.env.DEEPWORK_STANDARD_JOBS_DIR = previousStandardJobsDir;
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("packaged classifier job", () => {
  // Covers PI-REQ-002.6.12 and PI-REQ-002.6.13 with a valid typed boolean output.
  it("accepts a typed boolean result", async () => {
    const { project, options, started } = await startClassifier("boolean", "boolean-pass");
    await writeResult(project, {
      schema_version: 1,
      kind: "boolean",
      decision: true,
      confidence: 0.8,
      evidence_refs: ["evidence-1"],
    });

    const result = await finishedStep({ outputs: { classifier_result: "classifier_result.json" } }, options);

    expect(asObject(result).status).toBe("workflow_complete");
    const commonJobInfo = String(asObject(asObject(started).begin_step).common_job_info);
    expect(commonJobInfo).toContain("Do not set `quality_review_override_reason`");
    expect(commonJobInfo).toContain("It skips result validation and review");
  });

  // Covers PI-REQ-002.6.12 and PI-REQ-002.6.13 with a valid typed ranking output.
  it("accepts a typed ranking result", async () => {
    const { project, options, started } = await startClassifier("ranking", "ranking-pass");
    await writeResult(project, {
      schema_version: 1,
      kind: "ranking",
      items: [
        { id: "candidate-a", score: 0.9, confidence: 0.8, evidence_refs: ["evidence-1"] },
        { id: "candidate-b", score: 0.4, confidence: 0.7, evidence_refs: ["evidence-2"] },
      ],
    });

    const result = await finishedStep({ outputs: { classifier_result: "classifier_result.json" } }, options);

    expect(asObject(result).status).toBe("workflow_complete");
    const beginStep = asObject(asObject(started).begin_step);
    expect(beginStep.step_instructions).toContain("Use unique candidate identifiers");
    expect(beginStep.step_instructions).toContain("Sort the items by descending score");
    expect(beginStep.common_job_info).toContain("Do not put analysis or hidden reasoning in the result");
    expect(beginStep.common_job_info).toContain("Do not set `quality_review_override_reason`");
    expect(beginStep.common_job_info).toContain("It skips result validation and review");
  });

  // Covers PI-REQ-002.6.13 and PI-REQ-002.6.14 by requiring JSON syntax for a JSON result file.
  it("rejects YAML-only syntax in classifier_result.json", async () => {
    const { project, options } = await startClassifier("boolean", "boolean-yaml-in-json");
    await writeFile(
      join(project, "classifier_result.json"),
      "schema_version: 1\nkind: boolean\ndecision: true\nconfidence: 0.8\nevidence_refs: []\n",
    );

    const response = await finishedStep({ outputs: { classifier_result: "classifier_result.json" } }, options);

    expect(asObject(response).status).toBe("needs_work");
    expect(asObject(response).feedback).toContain("failed to parse");
  });

  // Pins current behavior for PI-REQ-002.6.13: the ranking instructions ask for unique ids and
  // descending scores, but neither rule is validated, so a violating result still completes.
  it("accepts a ranking result with duplicate ids and ascending scores", async () => {
    const { project, options } = await startClassifier("ranking", "ranking-unenforced-semantics");
    await writeResult(project, {
      schema_version: 1,
      kind: "ranking",
      items: [
        { id: "candidate-a", score: 0.2, confidence: 0.8, evidence_refs: ["evidence-1"] },
        { id: "candidate-a", score: 0.9, confidence: 0.7, evidence_refs: ["evidence-2"] },
      ],
    });

    const result = await finishedStep({ outputs: { classifier_result: "classifier_result.json" } }, options);

    expect(asObject(result).status).toBe("workflow_complete");
  });

  // Covers PI-REQ-002.6.13 and PI-REQ-002.6.14 with invalid typed classifier outputs.
  it.each([
    {
      name: "unknown result properties",
      result: {
        schema_version: 1,
        kind: "boolean",
        decision: true,
        confidence: 0.8,
        evidence_refs: ["evidence-1"],
        reasoning: "hidden",
      },
    },
    {
      name: "out-of-range confidence",
      result: {
        schema_version: 1,
        kind: "boolean",
        decision: true,
        confidence: 1.1,
        evidence_refs: ["evidence-1"],
      },
    },
    {
      name: "duplicate evidence references",
      result: {
        schema_version: 1,
        kind: "boolean",
        decision: true,
        confidence: 0.8,
        evidence_refs: ["evidence-1", "evidence-1"],
      },
    },
  ])("rejects $name before review", async ({ name, result }) => {
    const { project, options } = await startClassifier("boolean", `boolean-fail-${name.replace(/\W+/g, "-")}`);
    await writeResult(project, result);

    const response = await finishedStep({ outputs: { classifier_result: "classifier_result.json" } }, options);

    expect(asObject(response).status).toBe("needs_work");
    expect(asObject(response).feedback).toContain("JSON schema validation failed");
  });

  // Covers PI-REQ-002.6.13 and PI-REQ-002.6.14 for invalid typed ranking outputs.
  it.each([
    {
      name: "an unknown item property",
      result: {
        schema_version: 1,
        kind: "ranking",
        items: [{ id: "candidate-a", score: 0.9, confidence: 0.8, evidence_refs: ["evidence-1"], rank: 1 }],
      },
    },
    {
      name: "an out-of-range item score",
      result: {
        schema_version: 1,
        kind: "ranking",
        items: [{ id: "candidate-a", score: 1.5, confidence: 0.8, evidence_refs: ["evidence-1"] }],
      },
    },
    {
      name: "a missing item confidence",
      result: {
        schema_version: 1,
        kind: "ranking",
        items: [{ id: "candidate-a", score: 0.9, evidence_refs: ["evidence-1"] }],
      },
    },
  ])("rejects a ranking result with $name before review", async ({ name, result }) => {
    const { project, options } = await startClassifier("ranking", `ranking-fail-${name.replace(/\W+/g, "-")}`);
    await writeResult(project, result);

    const response = await finishedStep({ outputs: { classifier_result: "classifier_result.json" } }, options);

    expect(asObject(response).status).toBe("needs_work");
    expect(asObject(response).feedback).toContain("JSON schema validation failed");
  });
});

async function startClassifier(workflow: "boolean" | "ranking", sessionId: string) {
  const project = await mkdtemp(join(tmpdir(), "deepwork-classifier-"));
  tempDirs.push(project);
  await mkdir(join(project, ".deepwork", "jobs"), { recursive: true });
  await writeFile(
    join(project, "classifier_request.json"),
    JSON.stringify({ question: "Is the claim supported?", candidates: ["candidate-a", "candidate-b"], evidence: {} }),
  );
  const options: BridgeOptions = { cwd: project, sessionId };
  const started = await startWorkflow(
    {
      goal: "Classify the request",
      job_name: "classifier",
      workflow_name: workflow,
      inputs: { classifier_request: "classifier_request.json" },
    },
    options,
  );
  return { project, options, started };
}

async function writeResult(project: string, result: unknown): Promise<void> {
  await writeFile(join(project, "classifier_result.json"), JSON.stringify(result));
}

function asObject(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
