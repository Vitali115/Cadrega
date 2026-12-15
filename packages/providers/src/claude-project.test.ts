import { expect, it } from "vitest";
import { claudeProjectName } from "./claude-project";
it("uses the pinned SDK project encoding, including Unicode normalization input and long-path hash", () => {
  expect(claudeProjectName("/Users/me/project-name")).toBe(
    "-Users-me-project-name",
  );
  expect(claudeProjectName("/tmp/è/with spaces")).toBe("-tmp---with-spaces");
  const prefix = "/tmp/" + "a".repeat(210);
  expect(claudeProjectName(prefix)).toMatch(/^-tmp-a{195}-[a-z0-9]+$/);
  expect(claudeProjectName(prefix + "a")).not.toBe(
    claudeProjectName(prefix + "b"),
  );
});
