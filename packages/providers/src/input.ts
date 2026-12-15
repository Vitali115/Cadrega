import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { inlineImages, skippedImagesText } from "./images";
import type { ProviderContext } from "./types";
export function attachmentText(c: Pick<ProviderContext, "attachments">) {
  return c.attachments?.length
    ? "\n\nAttached files (user-provided context; read these paths as needed):\n" +
        c.attachments
          .map((a) =>
            JSON.stringify({
              name: a.name,
              path: a.path,
              type: a.type,
              size: a.size,
            }),
          )
          .join("\n")
    : "";
}
export async function claudePrompt(
  c: ProviderContext,
): Promise<string | AsyncIterable<SDKUserMessage>> {
  if (!c.attachments?.length) return c.text;
  const { images, skipped } = await inlineImages(c.attachments);
  // Images before the text that refers to them, as Anthropic recommends.
  const content: SDKUserMessage["message"]["content"] = [
    ...images.map(({ type, data }) => ({
      type: "image" as const,
      source: {
        type: "base64" as const,
        media_type: type as "image/png",
        data: data.toString("base64"),
      },
    })),
    {
      type: "text",
      text: c.text + attachmentText(c) + skippedImagesText(skipped),
    },
  ];
  return (async function* () {
    yield {
      type: "user",
      session_id: c.session?.nativeId ?? "",
      parent_tool_use_id: null,
      message: { role: "user", content },
    } as SDKUserMessage;
  })();
}
