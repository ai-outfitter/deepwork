# Job Schema Reference

The JSON schema at `.deepwork/job.schema.json` documents all valid fields, types,
and structures for `job.yml` files. You can read it to understand what fields are
available, but you do NOT need to manually validate against it — DeepSchema quality
gates validate `job.yml` files automatically when steps complete.

Key schema rules:
- `step_arguments` is an array of {name, description, type: "string"|"file_path"}.
- Any argument can use `review`. A `file_path` argument can also use one of
  `json_schema` or `json_schema_path`.
- `json_schema_path` is relative to the directory that contains `job.yml`, and the
  schema file must declare `$schema` as a string.
- `json_schema_path` needs a job directory on disk that holds the schema file next to
  `job.yml`. A job registered with `deepwork_register_session_job` gets only a `job.yml`
  file, so a session job must use an inline `json_schema`.
- `workflows` is an object keyed by workflow name, each with {summary, steps[]}
- Each step has {name, instructions (inline string), inputs, outputs, process_requirements}
- Inputs/outputs reference step_arguments by name
- No `version`, no root-level `steps[]`, no `instructions_file`, no hooks, no dependencies
