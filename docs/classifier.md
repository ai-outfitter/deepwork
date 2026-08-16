# Classifier Workflows

The `classifier` job creates a typed result from a request file. It provides a
`boolean` workflow and a `ranking` workflow.

## Start a workflow

Create a request file in the project. The file must contain the question or
ranking criterion. It must also contain all candidate and evidence identifiers.

Call `deepwork_start_workflow` with this input:

```json
{
  "goal": "Classify the request",
  "job_name": "classifier",
  "workflow_name": "boolean",
  "inputs": {
    "classifier_request": "path/to/classifier_request.json"
  }
}
```

Use `ranking` as `workflow_name` for a ranking request.

The workflow writes `classifier_result.json` in the project root. Report the step
with `deepwork_finished_step` and pass that path as the `classifier_result`
output:

```json
{
  "outputs": {
    "classifier_result": "classifier_result.json"
  }
}
```

`deepwork_finished_step` validates the result file against the result schema. It
returns `workflow_complete` for a valid result and `needs_work` with the schema
errors for an invalid one.

## Result contract

The boolean result has these fields:

```json
{
  "schema_version": 1,
  "kind": "boolean",
  "decision": true,
  "confidence": 0.82,
  "evidence_refs": ["evidence-1"]
}
```

The ranking result has these fields:

```json
{
  "schema_version": 1,
  "kind": "ranking",
  "items": [
    {
      "id": "candidate-a",
      "score": 0.91,
      "confidence": 0.78,
      "evidence_refs": ["evidence-1"]
    }
  ]
}
```

Each score and confidence value must be from 0 through 1. Each evidence array
must contain unique strings. The result must not contain other properties.

The ranking workflow instructions ask for unique item identifiers and for items
in descending score order. JSON Schema cannot express these two rules, and
DeepWork does not validate them. A ranking result with duplicate identifiers or
unsorted scores still passes the schema gate. Check these two rules yourself if
your caller depends on them.

The schema gate validates only `classifier_result.json`. It does not compare the
result with `classifier_request`. It does not check that an item identifier is a
requested candidate. It also does not check that an evidence reference occurs
in the request. The caller must check these cross-file rules.

The result contains no analysis or hidden reasoning. Each evidence reference
must identify evidence in the request file.

DeepWork validates the result before it starts output reviews. Do not set
`quality_review_override_reason` for classifier runs. That option skips schema
validation and review.

## Job-relative schemas

A file output can use an inline `json_schema` or a `json_schema_path`. Do not use
both fields on one step argument.

DeepWork resolves `json_schema_path` from the directory that contains `job.yml`.
The path must stay in that directory. The schema file must declare `$schema` as
a string, because that declaration selects the JSON Schema dialect. DeepWork
loads, parses, and compiles the schema during job discovery.

`json_schema_path` needs a job directory on disk that holds the schema file next
to `job.yml`. A job registered with `deepwork_register_session_job` gets only a
`job.yml` file, so it must use an inline `json_schema`.
