import AjvModule, { type ValidateFunction } from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";

export function compileOutputJsonSchema(schema: Record<string, unknown>): ValidateFunction {
  const schemaDeclaration = typeof schema.$schema === "string" ? schema.$schema : "";
  const module = schemaDeclaration.includes("2020-12") ? Ajv2020Module : AjvModule;
  const AjvCtor = module as unknown as new (options: { allErrors: boolean; strict: boolean }) => {
    compile(schema: unknown): ValidateFunction;
  };
  return new AjvCtor({ allErrors: true, strict: false }).compile(schema);
}
