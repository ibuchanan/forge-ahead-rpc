import { requiredAuthorityNames } from "./authority";
import {
  type Catalog,
  type ExecutionMode,
  parseCatalog,
  type ReviewedPolicy,
  type ReviewedPolicyTable,
} from "./catalog";
import { RpcConfigurationError } from "./configuration-error";
import type { OpenRpcDocument, OpenRpcSchema } from "./openrpc";
import type { RemediationOptions } from "./remediation";
import { mapSchema, type SchemaRecord } from "./schema-keywords";
import { componentName, type Walk, walkSchemas } from "./schema-walk";
import { canonical, copyDefined } from "./shapes";

function publishReferences(
  schemas: SchemaRecord,
  components: Map<string, OpenRpcSchema>,
) {
  return (ref: string, where: string, walk: Walk): OpenRpcSchema => {
    const name = componentName(ref, schemas, where);
    if (!components.has(name)) {
      // Reserve a slot so published components stay in first-reference order.
      components.set(name, {});
      components.set(name, walk(schemas[name], name));
    }
    return { $ref: ref };
  };
}

function publishedSchemas(schemas: SchemaRecord) {
  const components = new Map<string, OpenRpcSchema>();
  const publishReference = publishReferences(schemas, components);
  const copySchema = walkSchemas((schema, where, walk) => {
    if ("$ref" in schema)
      return publishReference(schema["$ref"] as string, where, walk);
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
> & { webPolicy: ReviewedPolicyTable };

function assertReviewedArtifact(
  artifact: string,
  supplied: unknown,
  expected: unknown,
) {
  if (canonical(supplied) !== canonical(expected))
    throw new RpcConfigurationError(
      "contract-drift",
      `reviewed ${artifact} drift; regenerate contract`,
      [{ artifact, reason: "differs" }],
    );
}

function checkReview(
  supplied: GeneratedReview,
  { reviewed, remediationActions, remediationDescriptions }: Catalog,
) {
  const expectedPolicy = Object.fromEntries(reviewed);
  const suppliedPolicy = supplied.webPolicy;
  if (canonical(suppliedPolicy) !== canonical(expectedPolicy)) {
    // Classify authority mismatches separately without re-reading matching policies.
    const suppliedPolicies = new Map(Object.entries(suppliedPolicy ?? {}));
    for (const name of new Set([
      ...reviewed.keys(),
      ...suppliedPolicies.keys(),
    ])) {
      const expected = reviewed.get(name)?.authority;
      const actual = suppliedPolicies.get(name)?.authority;
      if (canonical(actual) !== canonical(expected))
        throw new RpcConfigurationError(
          "config-invalid",
          `reviewed authority drift for ${name}; regenerate contract`,
        );
    }
    throw new RpcConfigurationError(
      "contract-drift",
      "reviewed web policy drift; regenerate contract",
      [{ artifact: "web policy", reason: "differs" }],
    );
  }
  if (supplied.remediationActions !== undefined)
    assertReviewedArtifact(
      "remediation actions",
      supplied.remediationActions,
      remediationActions,
    );
  if (supplied.remediationDescriptions !== undefined)
    assertReviewedArtifact(
      "remediation descriptions",
      supplied.remediationDescriptions,
      remediationDescriptions,
    );
}

/** Snapshot the reviewed contract, independently of dispatch and transport. */
export function reviewedCatalog(
  catalog: OpenRpcDocument,
  generated?: GeneratedReview,
) {
  const parsed = parseCatalog(catalog);
  const { document, reviewed, remediationActions, remediationDescriptions } =
    parsed;
  if (generated !== undefined) checkReview(generated, parsed);

  const critical = (name: string) => reviewed.get(name)?.audit === "critical";
  const hasCritical = [...reviewed.keys()].some(critical);
  const serve = (routable: (name: string) => boolean) => {
    const served = new Map([...reviewed].filter(([name]) => routable(name)));
    const select = (selection: Record<string, ExecutionMode>) => {
      const selected = new Map<string, ReviewedPolicy>();
      for (const [name, policy] of served) {
        if (!Object.hasOwn(selection, name)) continue;
        if (selection[name] !== policy.execution)
          throw new RpcConfigurationError(
            "selection-invalid",
            `selection mode mismatch for ${name}`,
          );
        selected.set(name, policy);
      }
      return selected;
    };
    return {
      select,
      publish: (selection?: Record<string, ExecutionMode>) =>
        webDocument(
          document,
          selection === undefined ? served : select(selection),
        ),
    };
  };
  return {
    hasUnprotectedCommands: [...reviewed.values()].some(
      ({ authority }) => !authority?.length,
    ),
    requiredAuthorities: requiredAuthorityNames(reviewed.values()),
    critical,
    hasCritical,
    remediationActions,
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
      name: method.name,
      ...copyDefined(method, [
        "summary",
        "description",
        "errors",
        "x-retryable-errors",
        "x-error-remediation",
      ]),
      paramStructure: "by-name" as const,
      params: method.params.map((param) => ({
        name: param.name,
        ...(param.required === true ? { required: true } : {}),
        ...(typeof param.description === "string"
          ? { description: param.description }
          : {}),
        schema: copySchema(param.schema),
      })),
      result: {
        name: method.result.name,
        schema: copySchema(method.result.schema),
      },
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
