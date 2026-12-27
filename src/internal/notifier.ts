import { err, ok, type Result } from "@forge-ahead/errors";
import { parseCatalog } from "./catalog";
import { RpcConfigurationError } from "./configuration-error";
import type { OpenRpcDocument } from "./openrpc";
import { ownValue } from "./shapes";

type Envelope = { jsonrpc: "2.0"; method: string; params: unknown };
type Validator = (envelope: unknown) => envelope is Envelope;
type Validated<V> = V extends (envelope: unknown) => envelope is infer E
  ? E
  : never;
export type NotificationFailure =
  | { kind: "method-not-found" }
  | { kind: "invalid-params" }
  | { kind: "send-failed"; cause: unknown };

/** Validate outbound JSON-RPC notifications before handing them to the app. */
export function createNotifier<
  Validators extends Record<string, Validator>,
  Receipt,
>({
  catalog,
  validators,
  send,
}: {
  catalog: OpenRpcDocument;
  validators: Validators;
  send: (envelope: Validated<Validators[keyof Validators]>) => Receipt;
}) {
  const checked = new Map<string, Validator>();
  for (const { name } of parseCatalog(catalog).notifications) {
    const validate = ownValue(validators, name);
    if (typeof validate !== "function")
      throw new RpcConfigurationError(
        "config-invalid",
        `Notification validator missing or not callable: ${name}`,
      );
    checked.set(name, validate);
  }
  for (const name of Reflect.ownKeys(validators)) {
    if (typeof name !== "string" || !checked.has(name))
      throw new RpcConfigurationError(
        "config-invalid",
        `Unexpected notification validator: ${String(name)}`,
      );
  }
  return async <Name extends keyof Validators & string>(
    method: Name,
    params: Validated<Validators[Name]>["params"],
  ): Promise<Result<Awaited<Receipt>, NotificationFailure>> => {
    const validate = checked.get(method);
    if (!validate) return err({ kind: "method-not-found" });
    const envelope: Envelope = { jsonrpc: "2.0", method, params };
    if (!validate(envelope)) return err({ kind: "invalid-params" });
    try {
      return ok(
        await send(envelope as Validated<Validators[keyof Validators]>),
      );
    } catch (cause) {
      return err({ kind: "send-failed", cause });
    }
  };
}
