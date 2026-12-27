import { createHash } from "node:crypto";
import { err, errAsync, ok, type ResultAsync } from "@forge-ahead/errors";
import type { Mode } from "./catalog";
import type { RpcClientFailure } from "./client";
import { RpcConfigurationError } from "./configuration-error";
import { failureError } from "./failure";
import type { OpenRpcDocument } from "./openrpc";
import { publishedDocument } from "./reviewed-catalog";
import { canonical, isPlainObject } from "./shapes";

/** Which parts of the deployed view differ; names only, never response content. */
export type DiscoveryDifferences = {
  /** Methods the endpoint serves that the expected view lacks. */
  added: string[];
  /** Expected methods the endpoint does not serve. */
  removed: string[];
  /** Methods both serve, with the method members that differ. */
  changed: { method: string; parts: string[] }[];
  /** Top-level document members, other than `methods`, that differ. */
  document: string[];
};

/** The deployed endpoint does not serve the catalog's published view. */
export type DiscoveryMismatch = Error & {
  kind: "discovery-mismatch";
  /** Digest of the expected view. */
  digest: string;
  differences: DiscoveryDifferences;
};

/**
 * Confirm a deployed endpoint's `rpc.discover` result equals the catalog's published view.
 * `selection` is the installation's name-to-mode map; omit it for the reviewed maximum.
 * Returns the expected view's digest, a mismatch, an unchanged client failure,
 * or a configuration error. Invalid configuration prevents any request.
 */
export function checkDiscovery(
  client: { call(method: string): ResultAsync<unknown, RpcClientFailure> },
  catalog: OpenRpcDocument,
  selection?: Record<string, Mode>,
): ResultAsync<
  { digest: string },
  DiscoveryMismatch | RpcClientFailure | RpcConfigurationError
> {
  let expected: OpenRpcDocument;
  try {
    expected = publishedDocument(catalog, selection);
  } catch (error) {
    if (!(error instanceof RpcConfigurationError)) throw error;
    return errAsync(error);
  }
  const digest = `sha256:${createHash("sha256").update(canonical(expected)).digest("hex")}`;
  return client.call("rpc.discover").andThen((actual) => {
    const differences = compare(expected, actual);
    if (Object.values(differences).some((names) => names.length > 0))
      return err(
        failureError(describe(differences), {
          kind: "discovery-mismatch",
          digest,
          differences,
        }),
      );
    return ok({ digest });
  });
}

function compare(
  expected: OpenRpcDocument,
  actual: unknown,
): DiscoveryDifferences {
  const { methods: _expectedMethods, ...expectedRest } = expected;
  const { methods, ...actualRest } = isPlainObject(actual) ? actual : {};
  const want = byName(expected.methods);
  const got = byName(methods);
  // A missing, malformed, or duplicated method list cannot match by name alone.
  const methodsMalformed =
    !Array.isArray(methods) || got.size !== methods.length;
  return {
    added: [...got.keys()].filter((name) => !want.has(name)),
    removed: [...want.keys()].filter((name) => !got.has(name)),
    changed: [...want]
      .filter(([name]) => got.has(name))
      .map(([method, members]) => ({
        method,
        parts: differingMembers(members, got.get(method) ?? {}),
      }))
      .filter(({ parts }) => parts.length > 0),
    document: [
      ...differingMembers(expectedRest, actualRest),
      ...(methodsMalformed ? ["methods"] : []),
    ],
  };
}

function differingMembers(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
): string[] {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter((key) => canonical(expected[key]) !== canonical(actual[key]))
    .sort();
}

function byName(methods: unknown): Map<string, Record<string, unknown>> {
  const named = Array.isArray(methods) ? methods : [];
  return new Map(
    named
      .filter(isPlainObject)
      .filter((method) => typeof method["name"] === "string")
      .map((method) => [method["name"] as string, method]),
  );
}

function describe({
  added,
  removed,
  changed,
  document,
}: DiscoveryDifferences): string {
  const parts = [
    added.length > 0 && `added ${added.join(", ")}`,
    removed.length > 0 && `removed ${removed.join(", ")}`,
    changed.length > 0 &&
      `changed ${changed
        .map(({ method, parts }) => `${method} (${parts.join(", ")})`)
        .join(", ")}`,
    document.length > 0 && `changed document (${document.join(", ")})`,
  ].filter(Boolean);
  return `Deployed discovery does not match the catalog: ${parts.join("; ")}`;
}
