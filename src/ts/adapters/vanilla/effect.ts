import { DEF_HOOK_OPTS } from "@core/consts";
import type { EffectOptions } from "@defs/reactor";
import { Autotracker, withTracker } from "../autotracker";

/**
 * Runs a reactive side effect in vanilla JavaScript.
 * The callback executes immediately, tracks accessed state, and re-runs when
 * tracked dependencies change.
 * @param callback Effect callback.
 * @param options Listener options if `sync: false` else Watcher Options.
 * @returns Cleanup function that stops tracking and releases resources.
 * @example
 * const stop = effect(() => console.log(state.count));
 */
export function effect(callback: () => void, options?: EffectOptions): () => void {
  const atrkr = new Autotracker(),
    opts = toHookOpts(options);
  let destroyed = false;
  const cleanup = () => ((destroyed = true), atrkr.destroy());
  (function execute() {
    if (destroyed) return;
    withTracker(atrkr, callback);
    opts.once ? cleanup() : atrkr.callback(execute, opts);
  })();
  return cleanup;
}

/** Normalizes hook options so async subscriptions default `dedupe` to `true` without allocating on default/sync/explicit calls. */
export const toHookOpts = (options = DEF_HOOK_OPTS) => (options === DEF_HOOK_OPTS || options.sync || "dedupe" in options ? options : { ...options, dedupe: true });
