// DeepWork reads job and schema folders from the environment. A developer who
// has those set for their own vault would otherwise pull real jobs into the
// fixtures, so the golden tests pass in CI and fail on their machine. Clear
// them for every run.
for (const name of [
  "DEEPWORK_ADDITIONAL_JOBS_FOLDERS",
  "DEEPWORK_STANDARD_JOBS_DIR",
  "DEEPWORK_ADDITIONAL_SCHEMAS_FOLDERS",
  "DEEPWORK_STANDARD_SCHEMAS_DIR",
  "DEEPWORK_PROJECT_DIR",
  "DEEPWORK_SESSION_ID",
]) {
  delete process.env[name];
}
