import { err, ok, type Result } from "@forge-ahead/errors";
import { parseCatalog } from "./catalog";
import { configInvalid } from "./configuration-error";
import type { OpenRpcDocument } from "./openrpc";
import { ownValue } from "./shapes";

export type WireNotification = {
  jsonrpc: "2.0";
  method: string;
  params: unknown;
};
export type NotificationValidator = (
  envelope: unknown,
) => envelope is WireNotification;
type Validated<V> = V extends (envelope: unknown) => envelope is infer E
  ? E
  : never;

/** The union of validated envelopes delivered to a notifier's send callback. */
export type NotificationEnvelope<
  Validators extends Record<string, NotificationValidator>,
  Name extends keyof Validators = keyof Validators,
> = Validated<Validators[Name]>;
export type NotificationFailure =
  | { kind: "method-not-found" }
  | { kind: "invalid-params" }
  | { kind: "send-failed"; cause: unknown };

/** Validate outbound JSON-RPC notifications before handing them to the app. */
export function createNotifier<
  Validators extends Record<string, NotificationValidator>,
  Receipt,
>({
  catalog,
  validators,
  send,
}: {
  catalog: OpenRpcDocument;
  validators: Validators;
  send: (envelope: NotificationEnvelope<Validators>) => Receipt;
}) {
  const checked = new Map<string, NotificationValidator>();
  for (const { name } of parseCatalog(catalog).notifications) {
    const validate = ownValue(validators, name);
    if (typeof validate !== "function")
      throw configInvalid(
        `Notification validator missing or not callable: ${name}`,
      );
    checked.set(name, validate);
  }
  for (const name of Reflect.ownKeys(validators)) {
    if (typeof name !== "string" || !checked.has(name))
      throw configInvalid(`Unexpected notification validator: ${String(name)}`);
  }
  return async <Name extends keyof Validators & string>(
    method: Name,
    params: NotificationEnvelope<Validators, Name>["params"],
  ): Promise<Result<Awaited<Receipt>, NotificationFailure>> => {
    const validate = checked.get(method);
    if (!validate) return err({ kind: "method-not-found" });
    const envelope: WireNotification = { jsonrpc: "2.0", method, params };
    if (!validate(envelope)) return err({ kind: "invalid-params" });
    try {
      return ok(await send(envelope as NotificationEnvelope<Validators>));
    } catch (cause) {
      return err({ kind: "send-failed", cause });
    }
  };
}
