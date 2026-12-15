import NumericText from "@numeric-text/react";
import { useEffect, useState } from "react";

// Cadrega-2's count-up entrance, also animated when a live diff changes.
export function AnimatedDiffNumber({
  sign,
  value,
}: {
  sign: "+" | "-";
  value: number;
}) {
  const target = `${sign}${value}`;
  const [display, setDisplay] = useState(() =>
    typeof Element !== "undefined" &&
    typeof Element.prototype.animate === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? `${sign}0`
      : target,
  );
  useEffect(() => {
    setDisplay(target);
  }, [target]);
  return <NumericText value={display} animated respectMotionPreference />;
}
