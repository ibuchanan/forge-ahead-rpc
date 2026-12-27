export type RpcContractDriftEntry = {
  readonly artifact: string;
  readonly reason: "missing" | "differs";
};

type CatalogIssue = { readonly where: string; readonly reason: string };

type ConfigurationFailure =
  | { readonly kind: "catalog-invalid"; readonly issue: CatalogIssue }
  | {
      readonly kind: "contract-drift";
      readonly drift: readonly RpcContractDriftEntry[];
    }
  | { readonly kind: "config-invalid" }
  | { readonly kind: "selection-invalid" };

export type RpcConfigurationErrorKind = ConfigurationFailure["kind"];

/** A programmer error detected while configuring RPC. */
export type RpcConfigurationError = Error & {
  readonly name: "RpcConfigurationError";
} & ConfigurationFailure;

type ConfigurationErrorArgs =
  | [kind: "catalog-invalid", message: string, issue: CatalogIssue]
  | [
      kind: "contract-drift",
      message: string,
      drift: readonly RpcContractDriftEntry[],
    ]
  | [kind: "config-invalid" | "selection-invalid", message: string];

// Keep one Error prototype while exposing the constructor's correlated variants.
export const RpcConfigurationError = class RpcConfigurationError extends Error {
  override readonly name = "RpcConfigurationError";
  readonly kind: RpcConfigurationErrorKind;

  constructor(...[kind, message, payload]: ConfigurationErrorArgs) {
    super(message);
    this.kind = kind;
    if (kind === "catalog-invalid") Object.assign(this, { issue: payload });
    if (kind === "contract-drift") Object.assign(this, { drift: payload });
  }
} as {
  new (...args: ConfigurationErrorArgs): RpcConfigurationError;
  readonly prototype: RpcConfigurationError;
};

export function catalogInvalid(
  issue: CatalogIssue,
  message = `${issue.where}: ${issue.reason}`,
): RpcConfigurationError {
  return new RpcConfigurationError("catalog-invalid", message, issue);
}

export function configInvalid(message: string): RpcConfigurationError {
  return new RpcConfigurationError("config-invalid", message);
}

export function contractDrift(
  message: string,
  drift: readonly RpcContractDriftEntry[],
): Extract<RpcConfigurationError, { kind: "contract-drift" }> {
  return new RpcConfigurationError("contract-drift", message, drift) as Extract<
    RpcConfigurationError,
    { kind: "contract-drift" }
  >;
}

export function selectionInvalid(message: string): RpcConfigurationError {
  return new RpcConfigurationError("selection-invalid", message);
}
