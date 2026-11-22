/**
 * Decisions around Electron's single-instance lock.
 *
 * Astra runs no server: every process points at a Chromium profile under
 * `userData`. Without a lock, a second launch lives alongside the first and
 * both contend for the same disk cache — noisy at rest, unsafe once Phase 3
 * lets two windows write the same project. The lock is per `userData`
 * directory, so a dev process and a packaged build still coexist.
 *
 * Only the decision logic lives here; acquiring the lock stays in the main
 * entry point so it happens before any window, scheme, or watcher exists.
 */

/** What a process is allowed to do after asking Electron for the lock. */
export type InstanceRole = "primary" | "secondary";

/**
 * Translates Electron's lock result into the process path.
 *
 * Kept as a value rather than inlined so the "must exit" branch is pinned by a
 * unit test and cannot be silently inverted during a refactor.
 */
export function instanceRole(gotLock: boolean): InstanceRole {
  return gotLock ? "primary" : "secondary";
}

/** How the incumbent reacts to a launch that was refused the lock. */
export type SecondInstanceAction = "ignore" | "focus" | "restore-and-focus";

/** The incumbent window facts the reaction depends on. */
export interface IncumbentWindow {
  /** A live window still exists. */
  present: boolean;
  /** That window is minimized and must be revealed before focus. */
  minimized: boolean;
  /** That window has been destroyed and cannot be reused. */
  destroyed: boolean;
}

/**
 * Restores only a minimized window; never creates a replacement from here.
 *
 * The `second-instance` event can outlive a closing window, so both `present`
 * and `destroyed` are checked before touching it. Recreating belongs to the
 * `activate` path, not to a rejected launch.
 */
export function secondInstanceAction(window: IncumbentWindow): SecondInstanceAction {
  if (!window.present || window.destroyed) return "ignore";
  return window.minimized ? "restore-and-focus" : "focus";
}
