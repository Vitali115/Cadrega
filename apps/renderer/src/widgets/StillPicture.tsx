/**
 * A widget's still as the gallery shows it (the cards, the summary's strip, the viewer's strip):
 * the whole width of the page at the box's width, never wider than the page was laid out at,
 * its top first. One taller than the box is cut at the bottom; a shorter one is centred on the
 * chat's own ground, which the stills were taken on. In the theme's variant when both exist.
 */
export function StillPicture({ dark, light, width }: { dark?: string; light?: string; width: number }) {
  return (
    <span className="wg-still">
      <picture>
        {dark && light && <source media="(prefers-color-scheme: light)" srcSet={light} />}
        <img src={dark ?? light} alt="" loading="lazy" decoding="async" draggable={false} style={{ maxWidth: width }} />
      </picture>
    </span>
  );
}
