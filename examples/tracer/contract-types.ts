import { ok } from "@forge-ahead/errors";
import type {
  Caller,
  HandlerMap,
  RemediationAction,
} from "./generated/contract";

const valid = {
  "greeting.hello": async ({ name }) => ok({ message: name }),
  "greeting.ping": async () => ok(true),
} satisfies HandlerMap<object, string>;
void valid;

// @ts-expect-error generated contracts require all handlers
const incomplete: HandlerMap<object, string> = {
  "greeting.hello": async () => ok({ message: "Hello" }),
};
void incomplete;

declare const call: Caller;
void call("greeting.hello", { name: "Ada" });
// @ts-expect-error generated named parameters reject wrong types
void call("greeting.hello", { name: 42 });
// @ts-expect-error generated catalog rejects unknown methods
void call("greeting.unknown", {});

const actions: RemediationAction<"greeting.hello">[] = [
  "correct_input",
  "retry_later",
];
void actions;
// @ts-expect-error a Command cannot use an undeclared action
const undeclared: RemediationAction<"greeting.hello"> = "ask_admin";
void undeclared;
declare const noAction: RemediationAction<"greeting.ping">;
const mustBeNever: never = noAction;
void mustBeNever;
