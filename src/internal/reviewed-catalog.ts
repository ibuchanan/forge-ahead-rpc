import {
  type Mode,
  type Policy,
  parseCatalog,
  type ReviewedPolicy,
} from "./catalog";
import { RpcConfigurationError } from "./configuration-error";
import type { OpenRpcDocument } from "./openrpc";
import type { RemediationOptions } from "./remediation";
import { publishedSchemas } from "./schema-profile";
import { canonical, copyDefined } from "./shapes";

type GeneratedReview = Pick<
  RemediationOptions,
  "remediationActions" | "remediationDescriptions"
> & { webPolicy: Policy };

function checkReview(
  supplied: GeneratedReview,
  reviewed: ReadonlyMap<string, ReviewedPolicy>,
  remediationActions: Record<string, string[]>,
  remediationDescriptions: NonNullable<
    RemediationOptions["remediationDescriptions"]
  >,
) {
  if (canonical(Object.fromEntries(reviewed)) !== canonical(supplied.webPolicy))
    throw new RpcConfigurationError(
      "contract-drift",
      "reviewed web policy drift; regenerate contract",
    );
  const actionsByMethod = supplied.remediationActions;
  if (
    actionsByMethod !== undefined &&
    (Object.keys(actionsByMethod).length !==
      Object.keys(remediationActions).length ||
      Object.entries(remediationActions).some(([method, actions]) => {
        const names =
          Object.hasOwn(actionsByMethod, method) && actionsByMethod[method];
        return (
          !Array.isArray(names) ||
          names.length !== actions.length ||
          actions.some((action) => !names.includes(action))
        );
      }))
  )
    throw new RpcConfigurationError(
      "contract-drift",
      "reviewed remediation actions drift; regenerate contract",
    );
  if (
    supplied.remediationDescriptions !== undefined &&
    canonical(supplied.remediationDescriptions) !==
      canonical(remediationDescriptions)
  )
    throw new RpcConfigurationError(
      "contract-drift",
      "reviewed remediation descriptions drift; regenerate contract",
    );
}

/** Snapshot the reviewed contract, independently of dispatch and transport. */
export function reviewedCatalog(
  catalog: OpenRpcDocument,
  generated?: GeneratedReview,
) {
  const { document, methods, reviewed } = parseCatalog(catalog);
  const remediationDescriptions = Object.fromEntries(
    methods.flatMap(({ name, remediation }) =>
      remediation ? [[name, remediation] as const] : [],
    ),
  );
  const remediationActions = Object.fromEntries(
    Object.entries(remediationDescriptions).map(([name, descriptions]) => [
      name,
      Object.keys(descriptions),
    ]),
  );
  if (generated !== undefined)
    checkReview(
      generated,
      reviewed,
      remediationActions,
      remediationDescriptions,
    );

  const critical = (name: string) => reviewed.get(name)?.audit === "critical";
  const hasCritical = [...reviewed.keys()].some(critical);
  const serve = (routable: (name: string) => boolean) => {
    const served = new Map([...reviewed].filter(([name]) => routable(name)));
    const select = (selection: Record<string, Mode>) => {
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
      publish: (selection?: Record<string, Mode>) =>
        webDocument(
          document,
          selection === undefined ? served : select(selection),
        ),
    };
  };
  return {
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
  selection?: Record<string, Mode>,
): OpenRpcDocument {
  return reviewedCatalog(catalog)
    .serve(() => true)
    .publish(selection);
}

/** Project selected methods and transitively referenced schemas; strip private metadata. */
function webDocument(
  document: OpenRpcDocument,
  names: { has(name: string): boolean },
): OpenRpcDocument {
  const { components, copySchema } = publishedSchemas(
    document.components?.schemas ?? {},
  );
  const methods = document.methods
    .filter((method) => names.has(method.name))
    .map((method) => ({
      name: method.name,
      ...copyDefined(method, ["summary", "description"]),
      ...(method.errors !== undefined
        ? {
            errors: method.errors.map((error) => ({
              code: error.code,
              message: error.message,
              ...(error.data !== undefined
                ? { data: structuredClone(error.data) }
                : {}),
            })),
          }
        : {}),
      ...copyDefined(method, ["x-retryable-errors", "x-error-remediation"], {
        "x-retryable-errors": (errors) => [...(errors ?? [])],
        "x-error-remediation": (remediation) => structuredClone(remediation),
      }),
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
