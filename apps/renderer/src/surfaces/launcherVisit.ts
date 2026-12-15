/**
 * Each visit of a launcher page in front (stage 3, the cut): a new number every time a launcher comes
 * in front of the composer page. A launcher's late success opens its chat only for the visit that
 * made the gesture; after A → B → A it is another visit, and nothing moves.
 */
let visit = 0;
export const launcherVisit = () => visit;
export const newLauncherVisit = () => ++visit;
