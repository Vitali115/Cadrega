import type { DiffStats } from "@cadrega/contracts";
import { AnimatedDiffNumber } from "./AnimatedDiffNumber";
export function DiffNumbers({ diff }: { diff: DiffStats }) {
  return (
    <span
      className="diff-numbers"
      aria-label={`+${diff.additions} −${diff.deletions}`}
    >
      <span>
        <AnimatedDiffNumber sign="+" value={diff.additions} />
      </span>
      <span>
        <AnimatedDiffNumber sign="-" value={diff.deletions} />
      </span>
    </span>
  );
}
