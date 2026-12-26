import {
  createProblemCatalog,
  type DomainProblemDetails,
  err,
  ok,
} from "@forge-ahead/errors";
import type { HandlerMap } from "./generated/contract";

export const errorCatalog = {
  "greeting-name-required": { code: -32042, title: "Greeting name required" },
};
const nameRequired = createProblemCatalog("urn:greeting", errorCatalog).get(
  "greeting-name-required",
);
if (!nameRequired) throw new Error("Missing greeting problem definition");

export const handlers = {
  "greeting.hello": async ({ name }, context) =>
    name.trim()
      ? ok({ message: `${context.prefix}, ${name}!` })
      : err(nameRequired.create("The supplied name was blank.")),
  "greeting.ping": async () => ok(true),
} satisfies HandlerMap<{ prefix: string }, DomainProblemDetails>;
