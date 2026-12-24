import { createHash } from "node:crypto";
import type { Mode } from "./exposure";
import type { OpenRpcDocument } from "./openrpc";
import { publishedDocument } from "./web";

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
 * Resolves with the expected view's digest; rejects with a `DiscoveryMismatch` otherwise.
 */
export async function checkDiscovery(
  client: { call(method: string): Promise<unknown> },
  catalog: OpenRpcDocument,
  selection?: Record<string, Mode>,
): Promise<{ digest: string }> {
  const expected = publishedDocument(catalog, selection);
  const digest = `sha256:${sha256(canonical(expected))}`;
  const differences = compare(expected, await client.call("rpc.discover"));
  if (Object.values(differences).some((names) => names.length > 0))
    throw Object.assign(new Error(describe(differences)), {
      kind: "discovery-mismatch" as const,
      digest,
      differences,
    });
  return { digest };
}

function compare(
  expected: OpenRpcDocument,
  actual: unknown,
): DiscoveryDifferences {
  const { methods: _expectedMethods, ...expectedRest } = expected;
  const { methods, ...actualRest } = isObject(actual) ? actual : {};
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
      .filter(isObject)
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

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** JSON with object keys sorted, so equal documents serialize identically. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
