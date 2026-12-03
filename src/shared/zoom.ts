/**
 * Canvas zoom levels (Phase 2.5 S3).
 *
 * Zoom is a *view* setting: it changes the render scale of the preview's own
 * renderer, never the project's HTML/CSS. Keeping the ladder in the shared
 * layer lets the renderer produce a value, the validator bound it, and the main
 * process apply exactly the same number — one definition, three processes.
 *
 * The ladder is deliberately coarse. A free-form percentage invites values the
 * user cannot reproduce (101.7%) and makes the toolbar's step feel arbitrary.
 */

/** Smallest zoom the canvas accepts, as a factor (50%). */
export const CANVAS_ZOOM_MIN = 0.5;

/** Largest zoom the canvas accepts, as a factor (200%). */
export const CANVAS_ZOOM_MAX = 2;

/** Zoom used when the payload omits it, and the value "Actual Size" restores. */
export const CANVAS_ZOOM_DEFAULT = 1;

/** Every zoom step the toolbar and menu walk through. */
export const ZOOM_LEVELS: readonly number[] = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/** True when `value` is a finite factor inside the accepted range. */
export function isCanvasZoom(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= CANVAS_ZOOM_MIN &&
    value <= CANVAS_ZOOM_MAX
  );
}

/** Clamps an arbitrary factor into the accepted range. */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return CANVAS_ZOOM_DEFAULT;
  return Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, value));
}

/**
 * Returns the next level above (`1`) or below (`-1`) `current`.
 *
 * A value that is not on the ladder (a persisted or programmatic zoom) still
 * moves: the search is by magnitude, not by index, so `1.05` steps to `1.1`
 * rather than getting stuck between two buttons.
 */
export function nextZoom(current: number, direction: 1 | -1): number {
  const value = clampZoom(current);
  const epsilon = 1e-6;
  if (direction === 1) {
    return ZOOM_LEVELS.find((level) => level > value + epsilon) ?? CANVAS_ZOOM_MAX;
  }
  const below = [...ZOOM_LEVELS].reverse().find((level) => level < value - epsilon);
  return below ?? CANVAS_ZOOM_MIN;
}

/** Formats a factor as the percentage the toolbar shows, e.g. `1.25` → `125%`. */
export function formatZoom(zoom: number): string {
  return `${Math.round(clampZoom(zoom) * 100)}%`;
}
