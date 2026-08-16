import AjvModule, { type ValidateFunction } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";

// AJV code generation costs ~8ms per schema, and the same schemas are recompiled on every
// job parse and every quality-gate run. Cache by serialized schema. A fresh AJV instance per
// miss keeps schemas carrying the same $id from colliding on a shared instance.
const compiledSchemas = new Map<string, ValidateFunction>();

export function compileOutputJsonSchema(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  const cached = compiledSchemas.get(key);
  if (cached) return cached;

  const schemaDeclaration = typeof schema.$schema === "string" ? schema.$schema : "";
  const module = schemaDeclaration.includes("2020-12") ? Ajv2020Module : AjvModule;
  const AjvCtor = module as unknown as new (options: { allErrors: boolean; strict: boolean }) => {
    compile(schema: unknown): ValidateFunction;
  };
  const validate = new AjvCtor({ allErrors: true, strict: false }).compile(schema);
  compiledSchemas.set(key, validate);
  return validate;
}
