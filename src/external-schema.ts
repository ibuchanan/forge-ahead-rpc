import { emitSchemaType } from "./generator-schema";
import { externalSchemaType } from "./schema-profile";
import { object } from "./shapes";
import { buildValidatorModule } from "./validator-module";

export function generateExternalSchema(
  value: unknown,
  path: string,
  name: string,
) {
  const schema = object(value, path);
  const type = emitSchemaType(externalSchemaType(schema, path));
  const validator = `validate${name}`;
  const { code, declarations } = buildValidatorModule(
    [
      {
        name: validator,
        key: typeof schema["$id"] === "string" ? schema["$id"] : "",
        schema,
      },
    ],
    [{ name: validator, type: `(value: unknown) => value is ${name}` }],
  );
  return {
    code,
    declarations: `export type ${name} = ${type};\n${declarations}`,
  };
}
