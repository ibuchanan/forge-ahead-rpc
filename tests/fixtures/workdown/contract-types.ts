// Typecheck-only fixture: `bun run typecheck` proves the generated Workdown
// contract is usable by handwritten handlers and callers.
import { ok } from "@forge-ahead/errors";
import type { Caller, Commands, HandlerMap } from "./generated/contract";
import { inputValidators, outputValidators } from "./generated/validators";

const handlers = {
  "document.get": async ({ document }) =>
    ok(
      document === "issue/10042"
        ? {
            status: "retained",
            updateSequenceNumber: 12,
            loopback: false,
            workdown: "# Retained Workdown",
          }
        : { status: "missing" },
    ),
  "document.history": async ({ limit = 20 }) =>
    ok(
      [
        { updateSequenceNumber: 12, author: "557058:0f1e2d3c", summary: null },
      ].slice(0, limit),
    ),
  "document.put": async ({ updateSequenceNumber }) =>
    ok({ status: "applied", updateSequenceNumber: updateSequenceNumber + 1 }),
  "document.reindex": async () => ok(0),
} satisfies HandlerMap<object, string>;
void handlers;

const crossed: Commands["document.get"]["result"] = {
  status: "missing",
  // @ts-expect-error a union member keeps its own discriminated fields
  workdown: "",
};
void crossed;

const revisions: Commands["document.history"]["result"] = [
  // @ts-expect-error array items follow the referenced component schema
  { updateSequenceNumber: "12", author: "557058:0f1e2d3c", summary: null },
];
void revisions;

declare const call: Caller;
void call("document.history", { document: "issue/10042" });
// @ts-expect-error bounded integers are still numbers
void call("document.history", { document: "issue/10042", limit: "2" });

declare const value: unknown;
if (outputValidators["document.put"](value) && value.status === "conflict") {
  const current: number = value.current;
  void current;
}
if (inputValidators["document.get"](value)) {
  const connection: string = value.connection;
  void connection;
}
