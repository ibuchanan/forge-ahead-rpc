import {
  type CallPath,
  type Catalog,
  type ExecutionMode,
  parseCatalog,
  type ReviewedPolicy,
  type ReviewedPolicyTable,
} from "./catalog";
import { contractDrift, selectionInvalid } from "./configuration-error";
import type { OpenRpcDocument, OpenRpcSchema } from "./openrpc";
import type { RemediationOptions } from "./remediation";
import { mapSchema, type SchemaRecord } from "./schema-keywords";
import { componentName, walkSchemas } from "./schema-walk";
import { canonical } from "./shapes";

function publishedSchemas(schemas: SchemaRecord) {
  const components = new Map<string, OpenRpcSchema>();
  const copySchema = walkSchemas((schema, where, walk) => {
    if ("$ref" in schema) {
      const ref = schema["$ref"] as string;
      const name = componentName(ref, schemas, where);
      if (!components.has(name)) {
        // Reserve a slot so published components stay in first-reference order.
        components.set(name, {});
        components.set(name, walk(schemas[name], name));
      }
      return { $ref: ref };
    }
    const { examples: _examples, ...copy } = mapSchema(schema, (child, path) =>
      walk(child, `${where}${path}`),
    );
    return copy;
  });
  return {
    components,
    copySchema: (value: OpenRpcSchema) => copySchema(value, "schema"),
  };
}

type GeneratedReview = Pick<
  RemediationOptions,
  "remediationActions" | "remediationDescriptions"
> & { webPolicy?: ReviewedPolicyTable };

function assertReviewedArtifact(
  artifact: string,
  supplied: unknown,
  expected: unknown,
) {
  if (canonical(supplied) !== canonical(expected))
    throw contractDrift(`reviewed ${artifact} drift; regenerate contract`, [
      { artifact, reason: "differs" },
    ]);
}

function checkReview(
  supplied: GeneratedReview,
  { reviewed, remediationDescriptions }: Catalog,
) {
  if (supplied.webPolicy !== undefined)
    assertReviewedArtifact(
      "web policy",
      supplied.webPolicy,
      Object.fromEntries(reviewed),
    );
  if (supplied.remediationActions !== undefined)
    assertReviewedArtifact(
      "remediation actions",
      supplied.remediationActions,
      Object.fromEntries(
        Object.entries(remediationDescriptions).map(([name, messages]) => [
          name,
          Object.keys(messages),
        ]),
      ),
    );
  if (supplied.remediationDescriptions !== undefined)
    assertReviewedArtifact(
      "remediation descriptions",
      supplied.remediationDescriptions,
      remediationDescriptions,
    );
}

/** The reviewed contract view that dispatch and transports read. */
export type ReviewedCatalog = ReturnType<typeof reviewedCatalog>;

/** Snapshot the reviewed contract, independently of dispatch and transport. */
export function reviewedCatalog(
  catalog: OpenRpcDocument,
  generated?: GeneratedReview,
) {
  const parsed = parseCatalog(catalog);
  const { document, reviewed, remediationDescriptions } = parsed;
  if (generated !== undefined) checkReview(generated, parsed);

  const critical = (name: string) => reviewed.get(name)?.audit === "critical";
  /** The reviewed Commands one call path may reach, and their path-specific policy. */
  const on = (path: CallPath) => {
    const policies = new Map(
      [...reviewed].filter(([, policy]) => policy.callPath.includes(path)),
    );
    return {
      methods: [...policies.keys()],
      critical: (name: string) => policies.get(name)?.audit === "critical",
      hasUnprotectedCommands: [...policies.values()].some(
        ({ authority }) => !authority?.length,
      ),
      responseMustNotBeStored: (name: string) =>
        policies.get(name)?.response?.store === false,
    };
  };
  const serve = (routable: (name: string) => boolean) => {
    const served = new Map([...reviewed].filter(([name]) => routable(name)));
    const allows = (method: string, callPath: CallPath) =>
      served.get(method)?.callPath.includes(callPath) === true;
    const select = (
      selection: Record<string, ExecutionMode>,
      callPath: CallPath,
    ) => {
      const selected = new Map<string, ReviewedPolicy>();
      for (const [name, policy] of served) {
        if (
          !policy.callPath.includes(callPath) ||
          !Object.hasOwn(selection, name)
        )
          continue;
        if (selection[name] !== policy.execution)
          throw selectionInvalid(`selection mode mismatch for ${name}`);
        selected.set(name, policy);
      }
      return selected;
    };
    return {
      allows,
      select,
      publish: (selection?: Record<string, ExecutionMode>) =>
        webDocument(
          document,
          selection === undefined
            ? { has: (name) => allows(name, "web") }
            : select(selection, "web"),
        ),
    };
  };
  return {
    requiredAuthorities: new Set(
      [...reviewed.values()].flatMap(({ authority }) => authority ?? []),
    ),
    execution: (method: string) => reviewed.get(method)?.execution,
    critical,
    on,
    remediationDescriptions,
    serve,
  };
}

/** Publish the reviewed maximum, or the reviewed Commands selected by an installation. */
export function publishedDocument(
  catalog: OpenRpcDocument,
  selection?: Record<string, ExecutionMode>,
): OpenRpcDocument {
  return reviewedCatalog(catalog)
    .serve(() => true)
    .publish(selection);
}

/** Project selected methods and transitively referenced schemas; strip private metadata. */
function webDocument(
  document: Catalog["document"],
  names: { has(name: string): boolean },
): OpenRpcDocument {
  const { components, copySchema } = publishedSchemas(
    document.components?.schemas ?? {},
  );
  const methods = document.methods
    .filter((method) => names.has(method.name))
    .map((method) => ({
      ...method,
      params: method.params.map((param) => ({
        ...param,
        schema: copySchema(param.schema),
      })),
      result: { ...method.result, schema: copySchema(method.result.schema) },
    }));
  const view: OpenRpcDocument = {
    openrpc: document.openrpc,
    info: { title: document.info.title, version: document.info.version },
    methods,
  };
  if (components.size)
    view.components = { schemas: Object.fromEntries(components) };
  return view;
}
