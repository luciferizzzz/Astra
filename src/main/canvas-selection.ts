/**
 * The canvas selection set (Phase 2.5 S4).
 *
 * Before S4 a click replaced one selection payload. Multi-select needs a set,
 * and the set needs an owner: keeping it in the preview document would make a
 * reload silently forget it, and keeping it in the UI would make the main
 * process unable to paint the outlines for elements the UI has not seen yet.
 * The main process owns it here.
 *
 * This module is pure and Electron-free on purpose. It decides only *which*
 * members belong to the set; hit-testing and painting stay in `canvas-view.ts`.
 * The ordering rule is the one the UI relies on: oldest first, and the primary
 * fields of `CanvasSelectionPayload` mirror the last member — the element the
 * user most recently clicked or enclosed.
 */

import type {
  CanvasRect,
  CanvasSelectionMember,
  CanvasSelectionPayload,
} from "../shared/ipc";

/**
 * A marquee over a large page can intersect thousands of elements. The cap is a
 * payload guard, not a feature limit: the preview is untrusted and its DOM is
 * controlled by the project, so the main process refuses to build an unbounded
 * message. The first 200 in document order are kept.
 */
export const MAX_MARQUEE_MEMBERS = 200;

/**
 * True for a finite rectangle with a non-negative size.
 *
 * The origin may be negative: `getBoundingClientRect()` reports viewport
 * coordinates, and an element scrolled partly above or left of the viewport
 * legitimately starts at a negative `x`/`y`. Only a negative *size* is
 * malformed.
 */
export function isCanvasRect(value: unknown): value is CanvasRect {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const rect = value as Record<string, unknown>;
  const finite = (key: "x" | "y" | "width" | "height"): boolean => {
    const raw = rect[key];
    return typeof raw === "number" && Number.isFinite(raw);
  };
  if (!finite("x") || !finite("y") || !finite("width") || !finite("height")) return false;
  return (rect.width as number) >= 0 && (rect.height as number) >= 0;
}

/**
 * Validates one element described by the preview before it enters the set.
 *
 * The preview is sandboxed but its document is still project-controlled markup,
 * so the main process treats every field as untrusted. A malformed hit is
 * dropped rather than repaired: a selection that points somewhere else is worse
 * than no selection.
 */
export function isSelectionMember(value: unknown): value is CanvasSelectionMember {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.selector === "string" &&
    candidate.selector.length > 0 &&
    typeof candidate.tagName === "string" &&
    candidate.tagName.length > 0 &&
    (candidate.id === null || typeof candidate.id === "string") &&
    (candidate.className === null || typeof candidate.className === "string") &&
    isCanvasRect(candidate.rect) &&
    Array.isArray(candidate.path) &&
    candidate.path.every((segment) => typeof segment === "string")
  );
}

/** Turns a successful click hit into a member, or `null` when it is malformed. */
export function memberFromHit(hit: CanvasSelectionPayload | null | undefined): CanvasSelectionMember | null {
  if (hit === null || hit === undefined || hit.found !== true) return null;
  const candidate: CanvasSelectionMember = {
    selector: hit.selector ?? "",
    tagName: hit.tagName ?? "",
    id: hit.id ?? null,
    className: hit.className ?? null,
    rect: hit.rect ?? { x: 0, y: 0, width: 0, height: 0 },
    path: hit.path ?? [],
  };
  return isSelectionMember(candidate) ? cloneMember(candidate) : null;
}

/** Member identity. The selector is the address the UI and the tree share. */
function isSameMember(a: CanvasSelectionMember, b: CanvasSelectionMember): boolean {
  return a.selector === b.selector;
}

function cloneMember(member: CanvasSelectionMember): CanvasSelectionMember {
  return {
    selector: member.selector,
    tagName: member.tagName,
    id: member.id,
    className: member.className,
    rect: { ...member.rect },
    path: [...member.path],
  };
}

function without(current: readonly CanvasSelectionMember[], member: CanvasSelectionMember): CanvasSelectionMember[] {
  return current.filter((existing) => !isSameMember(existing, member));
}

function appendMissing(
  current: readonly CanvasSelectionMember[],
  incoming: readonly CanvasSelectionMember[],
): CanvasSelectionMember[] {
  const next = current.map(cloneMember);
  for (const member of incoming) {
    if (next.some((existing) => isSameMember(existing, member))) continue;
    next.push(cloneMember(member));
    if (next.length >= MAX_MARQUEE_MEMBERS) break;
  }
  return next;
}

/**
 * Applies one click to the set.
 *
 * A plain click replaces the selection, even when it lands on a member that is
 * already selected: re-clicking an element is how a user returns to a
 * single-selection state. `Shift` toggles — add when absent, remove when
 * present — which is the behaviour the design note promises. Removal is by
 * identity so the remaining order is preserved.
 */
export function applyClickSelection(
  current: readonly CanvasSelectionMember[],
  member: CanvasSelectionMember,
  additive: boolean,
): CanvasSelectionMember[] {
  if (!additive) return [cloneMember(member)];
  if (current.some((existing) => isSameMember(existing, member))) return without(current, member);
  return appendMissing(current, [member]);
}

/**
 * Applies a completed marquee to the set.
 *
 * A plain marquee replaces, an empty plain marquee clears, and `Shift` unions.
 * An empty `Shift` marquee is a no-op — it must not erase a selection the user
 * was extending.
 */
export function applyMarqueeSelection(
  current: readonly CanvasSelectionMember[],
  incoming: readonly CanvasSelectionMember[],
  additive: boolean,
): CanvasSelectionMember[] {
  const valid = incoming.filter(isSelectionMember).map(cloneMember).slice(0, MAX_MARQUEE_MEMBERS);
  if (!additive) return valid;
  if (valid.length === 0) return current.map(cloneMember);
  return appendMissing(current, valid);
}

/**
 * Builds the message the UI receives. The primary fields mirror the last member
 * so a consumer that only knows the single-selection contract (the inspector,
 * the chrome label, S1–S3 tests) keeps working unchanged.
 */
export function buildSelectionPayload(
  members: readonly CanvasSelectionMember[],
  source: CanvasSelectionPayload["source"] = "canvas",
): CanvasSelectionPayload {
  if (members.length === 0) {
    return { found: false, reason: "empty-selection", source, members: [], count: 0 };
  }

  const primary = members[members.length - 1];
  if (primary === undefined) {
    // Unreachable after the length check, but kept so the invariant is checked
    // by the type system rather than asserted with a cast.
    return { found: false, reason: "empty-selection", source, members: [], count: 0 };
  }
  return {
    found: true,
    selector: primary.selector,
    tagName: primary.tagName,
    id: primary.id,
    className: primary.className,
    rect: { ...primary.rect },
    path: [...primary.path],
    source,
    members: members.map(cloneMember),
    count: members.length,
  };
}
