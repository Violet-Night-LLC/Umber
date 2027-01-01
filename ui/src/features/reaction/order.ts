/**
 * Reaction-mode scene ordering.
 *
 * The compositor draws `getActiveDrawables()` left-to-right into the layout
 * slots. Enabled fixed sources (camera / screen) and enabled imported clips are
 * merged here so the user can choose whether the clip or the camera takes the
 * first (left / primary) slot. Pure and deterministic so it is unit-testable.
 */

/**
 * Order scene drawables for compositing.
 *
 * @param fixedIds Enabled fixed-source ids (camera, screen, ...), already sorted.
 * @param mediaIds Enabled imported-media drawables (`media:<id>`).
 * @param mediaFirst When true the clip(s) lead and land in the first/left slot;
 *   when false the fixed sources lead (the historical default: camera left,
 *   clip right).
 * @returns The ordered drawable id list. Order within each group is preserved;
 *   only the two groups swap. The input arrays are not mutated.
 */
export function orderSceneDrawables(
  fixedIds: string[],
  mediaIds: string[],
  mediaFirst: boolean,
): string[] {
  return mediaFirst ? [...mediaIds, ...fixedIds] : [...fixedIds, ...mediaIds];
}