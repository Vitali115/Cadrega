/**
 * Cadrega's mark, ▙▚, drawn rather than typed: two cells of a 2 × 2 grid of quadrants, the first
 * with three in an L (▙), the second with two that touch at a corner (▚), as the system monospace
 * draws them on macOS (0.6 × 1.02 em a cell, device/scene3d/parts.ts `brandMark`). Typed, Windows'
 * and Linux's fallback fonts squash or stretch the quadrants; drawn, it is the same everywhere. On
 * a 24 × 20 grid (1.2 : 1, the glyphs' 1.18 : 1 within a pixel): whole pixels at 1×, 1.5× and 2×,
 * its edges kept crisp at any other scale.
 */
export function BrandMark({ className = "cc-brand-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 20" width="24" height="20" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      <path d="M0 0h6v10h6v10H0Z" />
      <path d="M12 0h6v10h-6ZM18 10h6v10h-6Z" />
    </svg>
  );
}

/** The app's name in the titlebar: the ▙▚ mark (`BrandMark`), then «Cadrega». */
export function BrandName() {
  return (
    <span className="cc-brand">
      <BrandMark />
      <span>Cadrega</span>
    </span>
  );
}
