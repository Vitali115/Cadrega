import assert from "node:assert/strict";
import test from "node:test";
import { buildCore } from "./build-core.mjs";

// The server needs the command schemas. Check each output separately, since
// esbuild's top-level inputs are shared by all entries in the build.
const [core] = await buildCore("dist", { sourcemap: false, write: false });
test("core outputs bundle the shared i18n runtime", () => {
  assert.ok(Object.hasOwn(core.outputs["dist/core/core.mjs"].inputs, "packages/i18n/src/index.ts"));
  for (const [file, output] of Object.entries(core.outputs)) {
    assert.ok(!output.imports.some(({ path }) => /^@cadrega\/i18n(?:$|\/)/.test(path)), file);
  }
});
for (const name of ["workspace-worker", "semantic-worker", "cli", "persistence-worker"]) {
  test(`${name} excludes the contracts barrel`, () => {
    const output = core.outputs[`dist/core/${name}.mjs`];
    assert.ok(output?.entryPoint, `Missing ${name} entry`);
    const barrel = "packages/contracts/src/index.ts";
    const importers = Object.keys(output.inputs).filter((file) =>
      core.inputs[file].imports.some(({ path }) => path === barrel),
    );
    assert.ok(!Object.hasOwn(output.inputs, barrel), `Import contract leaves in ${importers.join(", ")}`);
    assert.ok(!output.imports.some(({ path }) => path === "@cadrega/contracts"));

    // Connect and persistence have their own validators. Neither of the
    // other workers needs any schema at runtime.
    if (name === "workspace-worker" || name === "semantic-worker") {
      assert.ok(!output.imports.some(({ path }) => path === "zod" || path.startsWith("zod/")));
    }
  });
}
