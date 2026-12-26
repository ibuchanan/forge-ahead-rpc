import { expect, test } from "bun:test";
// fallow-ignore-next-line boundary-violation -- Exercises the catalog parser interface.
import { parseCatalog } from "../src/internal/catalog";

const command = {
  paramStructure: "by-name",
  params: [],
  result: { name: "result", schema: { type: "string" } },
};

test("the parsed catalog exposes Remediation in declaration order, even for __proto__", () => {
  const { methods } = parseCatalog({
    openrpc: "1.3.2",
    info: { title: "Remediation", version: "1.0.0" },
    methods: [
      {
        ...command,
        name: "z.first",
        "x-error-remediation": {
          description: "Choose a next step",
          actions: {
            retry_later: "Try again later",
            correct_input: "Fix the input",
          },
        },
      },
      { ...command, name: "plain" },
      {
        ...command,
        name: "__proto__",
        "x-error-remediation": {
          description: "Choose a next step",
          actions: { contact_admin: "Contact an admin" },
        },
      },
    ],
  });

  expect(
    methods.map(({ name, remediation }) => [
      name,
      remediation && Object.entries(remediation),
    ]),
  ).toEqual([
    [
      "z.first",
      [
        ["retry_later", "Try again later"],
        ["correct_input", "Fix the input"],
      ],
    ],
    ["plain", undefined],
    ["__proto__", [["contact_admin", "Contact an admin"]]],
  ]);
});
