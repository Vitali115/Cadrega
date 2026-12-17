import type { OnboardingStatus } from "@cadrega/contracts";
import { z } from "zod";
import { jsonFile } from "./json-file";

const timestamp = z.number().int().nonnegative().nullable();
const schema = z.strictObject({ version: z.literal(1), completedAt: timestamp, dismissedAt: timestamp });
type Saved = z.infer<typeof schema>;

function view(saved: Saved | null, skip = false): OnboardingStatus {
  const completedAt = saved?.completedAt ?? null;
  const dismissed = saved?.dismissedAt != null;
  return { completedAt, completed: completedAt !== null, dismissed, shouldShow: !skip && completedAt === null && !dismissed };
}

export class OnboardingService {
  private file;
  constructor(dataDir: string, private env: NodeJS.ProcessEnv = process.env) {
    this.file = jsonFile(dataDir, "onboarding", schema);
  }

  /** The engine's conversation index is populated from storage before serving requests. */
  async status(hasConversations: boolean): Promise<OnboardingStatus> {
    const { value } = await this.file.read();
    if (this.env.CADREGA_DEMO === "1" || this.env.CADREGA_CHECK_CORE === "1") return view(value, true);
    if (hasConversations && view(value).shouldShow) {
      // Preserve a concurrent explicit choice. Once satisfied, deleting old chats cannot bring it back.
      const saved = await this.file.update(current => {
        if (current && !view(current).shouldShow) return current;
        return { version: 1, completedAt: Date.now(), dismissedAt: null };
      }, true);
      return view(saved.value);
    }
    return view(value);
  }

  async complete(dismissed = false): Promise<OnboardingStatus> {
    const { value } = await this.file.update(current => {
      if (current?.completedAt != null || (dismissed && current?.dismissedAt != null)) return current;
      return { version: 1, completedAt: dismissed ? null : Date.now(), dismissedAt: dismissed ? Date.now() : null };
    }, true);
    return view(value);
  }
}
