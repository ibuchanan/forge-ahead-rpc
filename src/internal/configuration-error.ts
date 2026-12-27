export type RpcContractDriftEntry = {
  readonly artifact: string;
  readonly reason: "missing" | "differs";
};

export type RpcCatalogIssue = {
  readonly where: string;
  readonly reason: string;
};

export type RpcConfigurationFailure =
  | { readonly kind: "catalog-invalid"; readonly issue: RpcCatalogIssue }
  | {
      readonly kind: "contract-drift";
      readonly drift: readonly RpcContractDriftEntry[];
    }
  | { readonly kind: "config-invalid" }
  | { readonly kind: "selection-invalid" };

export type RpcConfigurationErrorKind = RpcConfigurationFailure["kind"];

/** A programmer error detected while configuring RPC. */
export type RpcConfigurationError = Error & {
  readonly name: "RpcConfigurationError";
} & RpcConfigurationFailure;

export type RpcConfigurationErrorArgs =
  | [kind: "catalog-invalid", message: string, issue: RpcCatalogIssue]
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

  constructor(...[kind, message, payload]: RpcConfigurationErrorArgs) {
    super(message);
    this.kind = kind;
    if (kind === "catalog-invalid") Object.assign(this, { issue: payload });
    if (kind === "contract-drift") Object.assign(this, { drift: payload });
  }
} as {
  new (...args: RpcConfigurationErrorArgs): RpcConfigurationError;
  readonly prototype: RpcConfigurationError;
};

export function catalogInvalid(
  issue: RpcCatalogIssue,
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
