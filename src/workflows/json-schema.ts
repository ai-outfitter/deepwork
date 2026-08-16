import AjvModule, { type ValidateFunction } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";

// AJV code generation costs ~8ms per schema, and the same schemas are recompiled on every
// job parse and every quality-gate run. Cache by serialized schema. A fresh AJV instance per
// miss keeps schemas carrying the same $id from colliding on a shared instance.
const MAX_COMPILED_SCHEMAS = 128;
const compiledSchemas = new Map<string, ValidateFunction>();

export function compileOutputJsonSchema(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  const cached = compiledSchemas.get(key);
  if (cached) {
    compiledSchemas.delete(key);
    compiledSchemas.set(key, cached);
    return cached;
  }

  const schemaDeclaration = typeof schema.$schema === "string" ? schema.$schema : "";
  const module = schemaDeclaration.includes("2020-12") ? Ajv2020Module : AjvModule;
  const AjvCtor = module as unknown as new (options: { allErrors: boolean; strict: boolean }) => {
    compile(schema: unknown): ValidateFunction;
  };
  const validate = new AjvCtor({ allErrors: true, strict: false }).compile(schema);
  if (compiledSchemas.size >= MAX_COMPILED_SCHEMAS) {
    const oldest = compiledSchemas.keys().next().value;
    if (oldest !== undefined) compiledSchemas.delete(oldest);
  }
  compiledSchemas.set(key, validate);
  return validate;
}

export function clearOutputJsonSchemaCacheForTests(): void {
  compiledSchemas.clear();
}

export function outputJsonSchemaCacheSizeForTests(): number {
  return compiledSchemas.size;
}
