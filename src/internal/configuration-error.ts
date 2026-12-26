export type RpcConfigurationErrorKind =
  "catalog-invalid" | "contract-drift" | "config-invalid" | "selection-invalid";

/** A programmer error detected while configuring RPC. */
export class RpcConfigurationError extends Error {
  override readonly name = "RpcConfigurationError";

  constructor(
    readonly kind: RpcConfigurationErrorKind,
    message: string,
    readonly issue?: { readonly where: string; readonly reason: string },
  ) {
    super(message);
  }
}
