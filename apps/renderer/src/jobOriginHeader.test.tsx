import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { JobOriginMark } from "@cadrega/contracts";
import { JobOriginHeader, jobOriginLabel } from "./JobOriginHeader";

const origin = (patch: Partial<JobOriginMark> = {}): JobOriginMark => ({
  askingPin: "HHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH",
  askingName: "MacBook Pro",
  askingChatId: "same",
  askingTitle: "Sistema di build",
  delegationId: "00112233-4455-4677-8899-aabbccddeeff",
  at: 1_700_000_000_000,
  ...patch,
});

describe("JobOriginHeader («Affidato da …»)", () => {
  it("renders «Affidato da MacBook Pro · Sistema di build» directly from conversation.jobOrigin (works even when asker is off)", () => {
    const html = renderToStaticMarkup(<JobOriginHeader conversation={{ jobOrigin: origin() }} />);
    expect(html).toContain("Affidato da MacBook Pro · Sistema di build");
    expect(html).toContain('data-job-origin=""');
    expect(html).toContain('data-origin-pin="HHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHHH"');
    expect(html).toContain('data-origin-chat="same"');
    expect(html).toContain('data-origin-delegation="00112233-4455-4677-8899-aabbccddeeff"');
    expect(html).toContain('data-origin-has-title="1"');
  });

  it("falls back cleanly to «Affidato da {askingName}» when askingTitle is empty", () => {
    expect(jobOriginLabel(origin({ askingTitle: "   " }))).toBe("Affidato da MacBook Pro");
    const html = renderToStaticMarkup(<JobOriginHeader conversation={{ jobOrigin: origin({ askingTitle: "" }) }} />);
    expect(html).toContain("Affidato da MacBook Pro");
    expect(html).not.toContain("·");
    expect(html).toContain('data-origin-has-title="0"');
  });

  it("is strictly non-interactive (no link, no button, no tabIndex) and renders nothing without jobOrigin", () => {
    const html = renderToStaticMarkup(<JobOriginHeader conversation={{ jobOrigin: origin() }} />);
    expect(html).not.toMatch(/<a\b|<button\b|tabindex/i);
    expect(renderToStaticMarkup(<JobOriginHeader conversation={{}} />)).toBe("");
    expect(renderToStaticMarkup(<JobOriginHeader conversation={undefined} />)).toBe("");
  });
});
