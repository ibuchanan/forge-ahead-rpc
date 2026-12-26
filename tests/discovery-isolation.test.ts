import { expect, test } from "bun:test";

// The root entry also exports the dispatcher. Check the discovery module's own dependency graph.
test("discovery checking does not load the web dispatcher module", async () => {
  const result = await Bun.build({
    entrypoints: ["src/internal/discovery-check.ts"],
    target: "node",
    packages: "external",
    plugins: [
      {
        name: "exclude-web-dispatcher",
        setup(build) {
          build.onLoad({ filter: /[/\\]internal[/\\]web\.ts$/ }, () => {
            throw new Error("discovery loaded the web dispatcher");
          });
        },
      },
    ],
  });
  expect(result.success).toBe(true);
});
