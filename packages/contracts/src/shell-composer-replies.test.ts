import { expect, it } from "vitest";
import fixture from "./fixtures/computer-jobs/composer-replies.json";
import { helperToShellSchema } from "./shell";

it("preserves the chat and band generation of a composer's reply", () => {
  for (const message of fixture.valid) expect(helperToShellSchema.parse(message)).toEqual(message);
  for (const message of fixture.invalid) expect(helperToShellSchema.safeParse(message).success).toBe(false);
});
