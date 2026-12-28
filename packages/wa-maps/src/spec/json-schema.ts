import { readFileSync } from "node:fs";
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";

export type SemanticSchemaNameV1 =
  | "build-inputs"
  | "cell-mask"
  | "room-spec"
  | "map-ir"
  | "world-spec"
  | "rollout-flags"
  | "external-module-input"
  | "mapgen-fixture"
  | "mapgen-fixture-manifest";

const SCHEMA_IDS: Record<SemanticSchemaNameV1, string> = {
  "build-inputs": "https://manytowns.local/schemas/mapgen/build-inputs-v1.json",
  "cell-mask": "https://manytowns.local/schemas/mapgen/cell-mask-v1.json",
  "room-spec": "https://manytowns.local/schemas/mapgen/room-spec-v1.json",
  "map-ir": "https://manytowns.local/schemas/mapgen/map-ir-v1.json",
  "world-spec": "https://manytowns.local/schemas/mapgen/world-spec-v1.json",
  "rollout-flags": "https://manytowns.local/schemas/mapgen/rollout-flags-v1.json",
  "external-module-input":
    "https://manytowns.local/schemas/mapgen/external-module-input-v1.json",
  "mapgen-fixture": "https://manytowns.local/schemas/mapgen/mapgen-fixture-v1.json",
  "mapgen-fixture-manifest":
    "https://manytowns.local/schemas/mapgen/mapgen-fixture-manifest-v1.json",
};

let validators: Map<SemanticSchemaNameV1, ValidateFunction> | undefined;

function readSchema(name: string): object {
  return JSON.parse(
    readFileSync(new URL(`../../schemas/semantic/${name}.schema.json`, import.meta.url), "utf8"),
  ) as object;
}

function semanticValidators(): Map<SemanticSchemaNameV1, ValidateFunction> {
  if (validators) return validators;
  const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
  ajv.addSchema(readSchema("common"));
  for (const name of Object.keys(SCHEMA_IDS) as SemanticSchemaNameV1[]) {
    ajv.addSchema(readSchema(name));
  }
  validators = new Map(
    (Object.entries(SCHEMA_IDS) as Array<[SemanticSchemaNameV1, string]>).map(([name, id]) => {
      const validate = ajv.getSchema(id);
      if (!validate) throw new Error(`semantic schema ${name} did not register as ${id}`);
      return [name, validate];
    }),
  );
  return validators;
}

function issueText(error: ErrorObject): string {
  const location = error.instancePath || "/";
  if (error.keyword === "additionalProperties") {
    const property = String(error.params.additionalProperty ?? "unknown");
    return `${location}: unknown property ${JSON.stringify(property)}`;
  }
  return `${location}: ${error.message ?? error.keyword}`;
}

/** Return deterministic, human-readable JSON-schema issues. */
export function semanticSchemaErrors(schema: SemanticSchemaNameV1, value: unknown): string[] {
  const validate = semanticValidators().get(schema)!;
  if (validate(value)) return [];
  return (validate.errors ?? []).map(issueText).sort();
}

/** Fail closed before normalization or hashing when a wire object is invalid. */
export function assertSemanticSchema(schema: SemanticSchemaNameV1, value: unknown): void {
  const errors = semanticSchemaErrors(schema, value);
  if (errors.length > 0) {
    throw new TypeError(`invalid ${schema}@1 input:\n  - ${errors.join("\n  - ")}`);
  }
}
