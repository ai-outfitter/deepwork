# Classifier Workflows

The `classifier` job creates a typed result from a request file. It provides a
`boolean` workflow and a `ranking` workflow.

## Start a workflow

Create a request file in the project. The file must contain the question or
ranking criterion. It must also contain all candidate and evidence identifiers.

Start one workflow with this input:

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

The workflow writes `classifier_result.json` in the project root. Pass that path
as `classifier_result` when you finish the step.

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

The ranking workflow requires unique item identifiers. It also requires items
in descending score order. JSON Schema cannot express these two rules. The
workflow instructions enforce them.

The result contains no analysis or hidden reasoning. Each evidence reference
must identify evidence in the request file.

DeepWork validates the result before it starts output reviews. Do not set
`quality_review_override_reason` for classifier runs. That option skips schema
validation and review.

## Job-relative schemas

A file output can use an inline `json_schema` or a `json_schema_path`. Do not use
both fields on one step argument.

DeepWork resolves `json_schema_path` from the directory that contains `job.yml`.
The path must stay in that directory. DeepWork loads, parses, and compiles the
schema during job discovery.
