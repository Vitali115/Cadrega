import { expect, it } from "vitest";
import {
  antigravityHttpMcp,
  antigravityMode,
  antigravityModels,
  antigravityPermissionModes,
  antigravitySteers,
  antigravityVersionAtLeast,
} from "./antigravity-protocol";

const select = (id: string, category: string, currentValue: string, values: string[]) => ({
  id,
  category,
  type: "select",
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});
const named = (...ids: string[]) => ({ availableModels: ids.map((modelId) => ({ modelId, name: modelId })) });
const levels = (setup: unknown) => Object.fromEntries(antigravityModels(setup).map((model) => [model.model, model.efforts]));

// What runtime 1.5.0 answered to `session/new` for a Google AI Pro sign-in on 2026-11-21: the
// level option is the current model's (Gemini 3.8 Flash), the named list has every model's.
const pro = {
  models: {
    currentModelId: "gemini-3.8-flash-high",
    ...named(
      "gemini-4-neon-high", "gemini-4-neon-xhigh", "gemini-4-neon-medium", "gemini-4-neon-low",
      "gemini-4-argon-medium", "gemini-4-argon-high", "gemini-4-argon-low",
      "gemini-4-hydrogen-high", "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low",
      "gemini-3.8-flash-high", "gemini-3.8-flash-medium", "gemini-3.8-flash-low",
    ),
  },
  configOptions: [
    select("model", "model", "gemini-3.8-flash", ["gemini-4-neon", "gemini-4-argon", "gemini-4-hydrogen", "gemini-3.8-flash"]),
    select("thinking_level", "thought_level", "high", ["low", "medium", "high"]),
  ],
};

it("gives each model the thinking levels the runtime names it with, not the current model's", () => {
  expect(levels(pro)).toEqual({
    "gemini-4-neon": ["low", "medium", "high", "xhigh"],
    "gemini-4-argon": ["low", "medium", "high"],
    "gemini-4-hydrogen": ["low", "medium", "high", "xhigh"],
    "gemini-3.8-flash": ["low", "medium", "high"],
  });
  const models = antigravityModels(pro);
  expect(models.map((model) => model.effort)).toEqual(["high", "high", "high", "high"]);
  expect(models.filter((model) => model.isDefault).map((model) => model.model)).toEqual(["gemini-3.8-flash"]);
});

it("keeps a model's fewer levels, and leaves out as its default a level it does not have", () => {
  const setup = {
    models: named("pro-low", "pro-high", "flash-low", "flash-medium", "flash-high"),
    configOptions: [
      select("model", "model", "flash", ["pro", "flash"]),
      select("thinking_level", "thought_level", "medium", ["low", "medium", "high"]),
    ],
  };
  expect(levels(setup)).toEqual({ pro: ["low", "high"], flash: ["low", "medium", "high"] });
  expect(antigravityModels(setup).map((model) => model.effort)).toEqual(["", "medium"]);
});

it("reads a longer model id as a model, never as a level of the shorter one", () => {
  const setup = {
    models: named("flash-low", "flash-high", "flash-lite", "flash-lite-low", "flash-image-high"),
    configOptions: [
      select("model", "model", "flash", ["flash", "flash-lite", "flash-image"]),
      select("thinking_level", "thought_level", "high", ["low", "high"]),
    ],
  };
  expect(levels(setup)).toEqual({ flash: ["low", "high"], "flash-lite": ["low"], "flash-image": ["high"] });
});

it("a model the named list does not mention has the option's levels", () => {
  const setup = {
    models: named("flash-low", "flash-high"),
    configOptions: [
      select("model", "model", "flash", ["flash", "other"]),
      select("thinking_level", "thought_level", "high", ["low", "high"]),
    ],
  };
  expect(levels(setup)).toEqual({ flash: ["low", "high"], other: ["low", "high"] });
});

it("takes nothing from the named list when it disagrees with the option about the current model", () => {
  for (const current of [named("flash-low", "neon-low", "neon-xhigh"), named("flash-low", "flash-high", "flash-max", "neon-xhigh"), named("neon-low", "neon-xhigh"), {}]) {
    const setup = {
      models: current,
      configOptions: [
        select("model", "model", "flash", ["flash", "neon"]),
        select("thinking_level", "thought_level", "high", ["low", "high"]),
      ],
    };
    expect(levels(setup)).toEqual({ flash: ["low", "high"], neon: ["low", "high"] });
  }
});

it("without a level option no model has levels, whatever the named list says", () => {
  const setup = {
    models: named("flash-low", "flash-high"),
    configOptions: [select("model", "model", "flash", ["flash"])],
  };
  expect(levels(setup)).toEqual({ flash: [] });
});

it("without a model option the named models are the models, as before", () => {
  const setup = {
    models: { currentModelId: "flash-high", ...named("flash-high", "flash-low") },
    configOptions: [select("thinking_level", "thought_level", "high", ["low", "high"])],
  };
  expect(levels(setup)).toEqual({ "flash-high": ["low", "high"], "flash-low": ["low", "high"] });
});

it("takes a word after a model's id for a level only when the option shows it or it is a known effort", () => {
  // The list also names models the option does not offer: their names are not levels of the shorter one.
  const list = named("neon-low", "neon-high", "neon-xhigh", "flash-low", "flash-high", "flash-lite", "flash-image", "flash-preview", "flash-x-high", "flash-High", "flash-extra_high", "flash-");
  for (const current of ["neon", "flash"]) {
    const setup = {
      models: list,
      configOptions: [
        select("model", "model", current, ["neon", "flash"]),
        select("thinking_level", "thought_level", "high", current === "neon" ? ["low", "high", "xhigh"] : ["low", "high"]),
      ],
    };
    expect(levels(setup)).toEqual({ neon: ["low", "high", "xhigh"], flash: ["low", "high"] });
  }
});

it("reads the levels from the least to the most, wherever the runtime names one", () => {
  const setup = {
    models: named("neon-high", "neon-max", "neon-minimal", "neon-low", "flash-high", "flash-low"),
    configOptions: [
      select("model", "model", "flash", ["neon", "flash"]),
      select("thinking_level", "thought_level", "high", ["high", "low"]),
    ],
  };
  expect(levels(setup)).toEqual({ neon: ["minimal", "low", "high", "max"], flash: ["low", "high"] });
});

it("keeps a word only the option knows where the option has it, with the known ones after", () => {
  const setup = {
    models: named("neon-adaptive", "neon-xhigh", "neon-high", "flash-high", "flash-adaptive"),
    configOptions: [
      select("model", "model", "flash", ["neon", "flash"]),
      select("thinking_level", "thought_level", "adaptive", ["adaptive", "high"]),
    ],
  };
  expect(levels(setup)).toEqual({ neon: ["adaptive", "high", "xhigh"], flash: ["adaptive", "high"] });
});

it("a model the list names only by its bare id has no levels", () => {
  const setup = {
    models: named("image", "flash-low", "flash-high"),
    configOptions: [
      select("model", "model", "flash", ["image", "flash"]),
      select("thinking_level", "thought_level", "high", ["low", "high"]),
    ],
  };
  expect(levels(setup)).toEqual({ image: [], flash: ["low", "high"] });
  expect(antigravityModels(setup).map((model) => model.effort)).toEqual(["", "high"]);
});

it("a shorter model id that is not the current one keeps only its own levels", () => {
  const setup = {
    models: named("gemini-4-low", "gemini-4-neon-low", "gemini-4-neon-xhigh", "flash-low", "flash-high"),
    configOptions: [
      select("model", "model", "flash", ["gemini-4", "gemini-4-neon", "flash"]),
      select("thinking_level", "thought_level", "high", ["low", "high"]),
    ],
  };
  expect(levels(setup)).toEqual({ "gemini-4": ["low"], "gemini-4-neon": ["low", "xhigh"], flash: ["low", "high"] });
});

it("an empty value among the option's levels gives no model a level without a name", () => {
  const setup = {
    models: named("image", "neon-high", "neon-xhigh", "flash-high"),
    configOptions: [
      select("model", "model", "flash", ["image", "neon", "flash"]),
      select("thinking_level", "thought_level", "high", ["", "high"]),
    ],
  };
  // The list does not give Flash the option's empty value: nothing is taken from it, as before.
  expect(levels(setup)).toEqual({ image: ["", "high"], neon: ["", "high"], flash: ["", "high"] });
  const agreed = { ...setup, configOptions: [setup.configOptions[0], select("thinking_level", "thought_level", "high", ["high"])] };
  expect(levels(agreed)).toEqual({ image: [], neon: ["high", "xhigh"], flash: ["high"] });
});

const agyCli = (version?: unknown, mcpCapabilities?: unknown) => ({
  agentInfo: { name: "Antigravity ACP Server", ...(version === undefined ? {} : { version }) },
  agentCapabilities: mcpCapabilities === undefined ? {} : { mcpCapabilities },
});
const registry = (version: string, mcpCapabilities?: unknown) => ({
  agentInfo: { name: "antigravity-acp", version },
  agentCapabilities: mcpCapabilities === undefined ? {} : { mcpCapabilities },
});

it("compares releases by major.minor.patch and ignores what follows", () => {
  expect(antigravityVersionAtLeast("1.5.25", [1, 5, 0])).toBe(true);
  expect(antigravityVersionAtLeast("1.5.0", [1, 5, 0])).toBe(true);
  expect(antigravityVersionAtLeast(" 1.5.0-rc.1 ", [1, 5, 0])).toBe(true);
  expect(antigravityVersionAtLeast("2.0.0", [1, 5, 0])).toBe(true);
  expect(antigravityVersionAtLeast("1.4.9", [1, 5, 0])).toBe(false);
  expect(antigravityVersionAtLeast("1.10.0", [1, 9, 9])).toBe(true);
  expect(antigravityVersionAtLeast("0.99.99", [1, 0, 0])).toBe(false);
  for (const unreadable of [undefined, null, 15, "", "1.5", "v1.5.25", "latest"])
    expect(antigravityVersionAtLeast(unreadable, [1, 5, 0])).toBe(false);
});

it("steers only the agy CLI from 1.5.0, never the registry runtime of the same release", () => {
  expect(antigravitySteers(agyCli("1.5.25"))).toBe(true);
  expect(antigravitySteers(agyCli("1.5.0"))).toBe(true);
  expect(antigravitySteers(agyCli("1.4.9"))).toBe(false);
  expect(antigravitySteers(agyCli())).toBe(false);
  expect(antigravitySteers(agyCli("unknown"))).toBe(false);
  // 1.5.0 and 1.5.2 answer a second prompt after the turn, with a false "connection lost".
  expect(antigravitySteers(registry("1.5.0"))).toBe(false);
  expect(antigravitySteers(registry("1.5.2"))).toBe(false);
  expect(antigravitySteers({})).toBe(false);
});

it("passes HTTP MCP servers where declared, and to the agy CLI that declares none", () => {
  expect(antigravityHttpMcp(registry("1.5.2", { http: true, sse: true }))).toBe(true);
  expect(antigravityHttpMcp(agyCli("1.5.25"))).toBe(true);
  expect(antigravityHttpMcp(agyCli("1.5.25", {}))).toBe(true);
  expect(antigravityHttpMcp(agyCli("1.5.25", { http: false }))).toBe(false);
  expect(antigravityHttpMcp(registry("1.5.2"))).toBe(false);
  expect(antigravityHttpMcp({})).toBe(false);
});

it("maps every Antigravity permission mode onto the native modes each runtime advertises", () => {
  const cli = ["default", "accept-edits", "auto", "plan"];
  const python = ["default", "auto_edit", "yolo"];
  expect(antigravityMode("ask", cli)).toBe("default");
  expect(antigravityMode("acceptEdits", cli)).toBe("accept-edits");
  // No yolo on the CLI: full access stays in default and Cadrega allows each request.
  expect(antigravityMode("fullAccess", cli)).toBe("default");
  expect(antigravityMode("ask", python)).toBe("default");
  expect(antigravityMode("acceptEdits", python)).toBe("auto_edit");
  expect(antigravityMode("fullAccess", python)).toBe("yolo");
  expect(antigravityMode("acceptEdits", ["default"])).toBeUndefined();
  expect(antigravityMode("ask", ["plan"])).toBeUndefined();
  expect(() => antigravityMode("auto", cli)).toThrow("does not support");
  const modes = (values: string[]) => ({ configOptions: [select("mode", "mode", "default", values)] });
  expect(antigravityPermissionModes(modes(cli))).toEqual(["ask", "acceptEdits", "fullAccess"]);
  expect(antigravityPermissionModes(modes(python))).toEqual(["ask", "acceptEdits", "fullAccess"]);
  expect(antigravityPermissionModes({ modes: { availableModes: [{ id: "default" }] } })).toEqual(["ask", "fullAccess"]);
  expect(antigravityPermissionModes({})).toEqual([]);
});
