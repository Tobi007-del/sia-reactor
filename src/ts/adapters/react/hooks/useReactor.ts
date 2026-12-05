import { useRef, useCallback, useSyncExternalStore, useMemo } from "react";
import { useISOLayoutEffect } from "../utils";
import { CTX, NOOP } from "@core/consts";
import { Reactor } from "@core/reactor";
import { type Reactive, getReactor } from "@core/mixins";
import type { EffectOptions, ReactorBuild } from "@defs/reactor";
import type { DeepReadonly } from "@defs/obj";
import { Autotracker } from "../../autotracker";
import { toHookOpts } from "../../vanilla/effect";

/**
 * Subscribes a component to desired Reactor state and returns it.
 * The hook uses access tracking so re-renders occur only when accessed fields change.
 * @typeParam T Root state object type.
 * @param target Reactive object, Reactor instance, or plain object.
 * @param options Watcher options if `options.sync: false` else Listener options.
 * @param build Optional Reactor build options used when creating a scoped Reactor for plain objects.
 * @returns State for render usage if state is scoped locally or just desired.
 * @example
 * const a = useReactor({ user: { name: "Kosi" } }); // per-component scoped
 * @example
 * const state = reactive({ user: { name: "Kosi" } });
 * const b = useReactor(state);
 * @example
 * const rtr = new Reactor({ user: { name: "Kosi" } });
 * const c = useReactor(rtr);
 */
export function useReactor<T extends object>(target: T | Reactor<T> | Reactive<T>, options?: EffectOptions, build?: ReactorBuild<T>): T {
  const versionRef = useRef(0),
    tgtRef = useRef<T | Reactor<T> | Reactive<T>>(), // HMR Survival
    rtrRef = useRef<Reactor<T>>(),
    rtr = tgtRef.current !== target || !rtrRef.current ? ((tgtRef.current = target), (rtrRef.current = getReactor(target, true, build))) : rtrRef.current,
    atrkrRef = useRef<Autotracker<T>>(),
    prevTrkr = CTX.autotracker,
    atrkr = (CTX.autotracker = atrkrRef.current ||= new Autotracker()),
    optsRef = useRef(options),
    notifyRef = useRef<() => void>(NOOP); // The uSES trigger bridge
  optsRef.current = toHookOpts(options); // preventing staleness
  atrkr.unblock(rtr), queueMicrotask(() => CTX.autotracker === atrkr && (CTX.autotracker = prevTrkr)); // in case of abort
  const getSnapshot = useCallback(() => versionRef.current, []),
    subscribe = useCallback((notify: () => void) => atrkr.callback((notifyRef.current = () => (versionRef.current++, notify())), optsRef.current), [atrkr]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot); // Feed React a primitive number to track tearing, zero cloning.
  return useISOLayoutEffect(() => ((CTX.autotracker = prevTrkr), atrkr.callback(notifyRef.current, optsRef.current)), [atrkr]), rtr.core;
}

/**
 * Subscribes a component to any Reactor state.
 * The hook uses access tracking so re-renders occur only when accessed fields change.
 * @param options Watcher options if `options.sync: false` else Listener options.
 * @example
 * useAnyReactor();
 */
export function useAnyReactor(options?: EffectOptions): void {
  const versionRef = useRef(0),
    atrkrRef = useRef<Autotracker<any>>(),
    prevTrkr = CTX.autotracker,
    atrkr = (CTX.autotracker = atrkrRef.current ||= new Autotracker()), // assigned after to avoid waste of new instances
    optsRef = useRef(options),
    notifyRef = useRef<() => void>(NOOP);
  optsRef.current = toHookOpts(options); // preventing staleness
  atrkr.unblock(), queueMicrotask(() => CTX.autotracker === atrkr && (CTX.autotracker = prevTrkr)); // in case of abort
  const getSnapshot = useCallback(() => versionRef.current, []),
    subscribe = useCallback((notify: () => void) => atrkr.callback((notifyRef.current = () => (versionRef.current++, notify())), optsRef.current), [atrkr]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot); // Feed React a primitive number to track tearing, zero cloning.
  useISOLayoutEffect(() => ((CTX.autotracker = prevTrkr), atrkr.callback(notifyRef.current, optsRef.current)), [atrkr]);
}

/**
 * Subscribes a component to Reactor state and returns a readonly tracked snapshot.
 * Rule of thumb: read from snapshots, mutate the source.
 * The hook uses access tracking so re-renders occur only when accessed fields change.
 * @typeParam T Root state object type.
 * @param target Reactive object, Reactor instance, or plain object.
 * @param options Watcher options if `options.sync: false` else Listener options.
 * @param build Optional Reactor build options used when creating a scoped Reactor for plain objects.
 * @returns Tracked snapshot snap for render usage.
 * @example
 * const a = useReactorSnapshot({ user: { name: "Kosi" } }); // per-component scoped
 * @example
 * const state = reactive({ user: { name: "Kosi" } });
 * const b = useReactorSnapshot(state);
 * @example
 * const rtr = new Reactor({ user: { name: "Kosi" } });
 * const c = useReactorSnapshot(rtr);
 */
export function useReactorSnapshot<T extends object>(target: T | Reactor<T> | Reactive<T>, options?: EffectOptions, build: ReactorBuild<T> = { referenceTracking: true, smartCloning: true }): DeepReadonly<T> {
  const tgtRef = useRef<T | Reactor<T> | Reactive<T>>(),
    rtrRef = useRef<Reactor<T>>(),
    rtr = tgtRef.current !== target || !rtrRef.current ? ((tgtRef.current = target), (rtrRef.current = getReactor(target, true, build))) : rtrRef.current,
    atrkrRef = useRef<Autotracker<T>>(),
    atrkrRtrRef = useRef<Reactor<T>>(),
    atrkr = atrkrRtrRef.current !== rtr || !atrkrRef.current ? ((atrkrRtrRef.current = rtr), (atrkrRef.current = new Autotracker(rtr))) : atrkrRef.current,
    notifyRef = useRef<() => void>(NOOP),
    optsRef = useRef(options);
  rtr.config.referenceTracking = rtr.config.smartCloning = true;
  optsRef.current = toHookOpts(options); // preventing staleness
  const getSnapshot = () => rtr.snapshot(),
    subscribe = useCallback((notify: () => void) => (atrkr.callback((notifyRef.current = notify), optsRef.current), () => atrkr.cleanup()), [atrkr]),
    snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot),
    proxy = useMemo(() => atrkr.tracked(snapshot), [atrkr, snapshot]);
  return useISOLayoutEffect(() => atrkr.callback(notifyRef.current, optsRef.current), [atrkr, proxy]), proxy;
} // Nothing much here, just rebuilding "Valtio.js" `useSnapshot`, Proof of Concept: Reactor is a core of cores
