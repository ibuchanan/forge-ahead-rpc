import { expect, test } from "bun:test";
import { generateContract } from "../src/generator";
import { RpcConfigurationError } from "../src/index";
// fallow-ignore-next-line boundary-violation -- Exercises the catalog parser interface.
import { parseCatalog } from "../src/internal/catalog";

const command = {
  paramStructure: "by-name",
  params: [],
  result: { name: "result", schema: { type: "string" } },
};

const catalog = {
  openrpc: "1.3.2",
  info: { title: "Catalog", version: "1" },
  methods: [{ ...command, name: "read" }],
};

test("generation rejects non-storable responses only on the action path", () => {
  const generate = (callPath: string[]) =>
    generateContract(
      {
        ...catalog,
        methods: [
          {
            ...catalog.methods[0],
            "x-forge-ahead": {
              callPath,
              execution: "asApp",
              audit: "standard",
              response: { store: false },
            },
          },
        ],
      },
      "example.json",
    );

  expect(() => generate(["web", "action"])).toThrow(
    expect.objectContaining({ kind: "catalog-invalid" }),
  );
  for (const path of ["web", "resolver"])
    expect(generate([path])["web-policy.ts"]).toContain('"store": false');
});

test("generation reserves the context parameter only on the action path", () => {
  const generate = (callPath: string[]) =>
    generateContract(
      {
        ...catalog,
        methods: [
          {
            ...catalog.methods[0],
            params: [{ name: "context", schema: { type: "string" } }],
            "x-forge-ahead": {
              callPath,
              execution: "asApp",
              audit: "standard",
            },
          },
        ],
      },
      "example.json",
    );

  expect(() => generate(["action"])).toThrow(
    expect.objectContaining({ kind: "catalog-invalid" }),
  );
  expect(generate(["web", "resolver"])["contract.ts"]).toContain(
    '"context"?: string',
  );
});

test.each([
  [
    "non-boolean required flag",
    {
      ...catalog,
      methods: [
        {
          ...command,
          name: "read",
          params: [
            { name: "key", required: "true", schema: { type: "string" } },
          ],
        },
      ],
    },
    { where: "methods[0]", reason: "invalid required flag for key" },
  ],
  [
    "non-string result name",
    {
      ...catalog,
      methods: [
        { ...command, name: "read", result: { ...command.result, name: 1 } },
      ],
    },
    { where: "methods[0].result.name", reason: "expected string" },
  ],
  [
    "non-string info version",
    { ...catalog, info: { ...catalog.info, version: 1 } },
    { where: "info.version", reason: "expected string" },
  ],
] as const)("catalog rejects a %s", (_label, document, issue) => {
  let failure: unknown;
  try {
    generateContract(document, "openrpc.json");
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(RpcConfigurationError);
  expect(failure).toMatchObject({ kind: "catalog-invalid", issue });
});

test("catalog accepts a notification payload with a single object type", () => {
  const artifacts = generateContract(
    {
      ...catalog,
      "x-notifications": [
        {
          name: "read.completed",
          payload: { type: ["object"], additionalProperties: false },
        },
      ],
    },
    "openrpc.json",
  );
  expect(artifacts["contract.ts"]).toContain('"read.completed"');
});

test("the parsed catalog exposes reviewed policy on each web Command and in the reviewed table", () => {
  const policy = { execution: "asApp", audit: "critical" } as const;
  const { methods, reviewed } = parseCatalog({
    openrpc: "1.3.2",
    info: { title: "Review", version: "1.0.0" },
    methods: [
      { ...command, name: "plain" },
      {
        ...command,
        name: "internal",
        "x-forge-ahead": { web: false, ...policy },
      },
      {
        ...command,
        name: "__proto__",
        "x-forge-ahead": { web: true, ...policy },
      },
    ],
  });

  const reviewedPolicy = { callPath: ["web"], ...policy } as const;
  expect(methods.map(({ policy }) => policy)).toEqual([
    undefined,
    undefined,
    reviewedPolicy,
  ]);
  expect([...reviewed]).toEqual([["__proto__", reviewedPolicy]]);
});

test("the parsed catalog exposes Remediation in declaration order, even for __proto__", () => {
  const { methods, remediationDescriptions } = parseCatalog({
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
  expect(Object.entries(remediationDescriptions)).toEqual([
    [
      "z.first",
      { retry_later: "Try again later", correct_input: "Fix the input" },
    ],
    ["__proto__", { contact_admin: "Contact an admin" }],
  ]);
});
