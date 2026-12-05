import { CTX, RAW, INERTIA, REJECTABLE, INDIFFABLE, TERMINATOR, VERSION, SSVERSION, NOOP, RTR_LOG, EVT_OPTS } from "./consts";
import { ReactorEvent } from "./event";
import type { REvent, Target, Payload, Getter, Setter, Deleter, Watcher, Listener, ListenerOptions, ListenerRecord, WatcherRecord, GetterRecord, SetterRecord, DeleterRecord, SyncOptions, ReactorBuild } from "@defs/reactor";
import type { PathBranchValue, Paths, PathKey, PathValue, WildPaths, MaxDepth } from "@defs/obj";
import { canHandle, getTrailRecords, parseEvtOpts, hasPath, getPath, setPath, deletePath, getDepth, nuke } from "@utils/obj";
import { force } from "@utils/meta";
import { BaseReactorModule as ReactorModule } from "@modules/base";

/*
 * ========= THE S.I.A (State & Intent Architecture) `Reactor` CODE PATTERN WATCHLIST =========
 * 1. non-stack loops & multiple optimizations, this is surgical work on the root of reactivity
 * 2. used cached loop lengths to optimize b4 JIT Compiler does for optimal speed throughput,
 * avoided myth of reverse while loops so new CPU's don't waste memory on a forward l1 Cache miss
 * 3. moved any logic involving `?.` or `??` outside repetitions to not accumulate the ~5x slowdown
 * 4. `?.` in cases where only other option was `&&` | `||` cuz `?.` benchmarks were a bit faster
 * 5. adopted nooping strategy since JIT compiler makes it up to 2x faster than other alternatives
 * 6. no unorthodox string deduplication or caching since string interning is now native to JS
 * 7. it's all progressive: light at creation then grows during the use of all desired features
 * 8. Reflect API was avoided, incurs an ~8x slowdown; mediation layer is even powerful enough
 * 9. Core's Class Syntax over global functional closures for instance's lighter memory footprint
 * 10. Avoided object pooling since V8 excels at generational GC for short-lived payloads so no
 * "Stop the World"s. Also no need for wasted recurrent logic, serialize or forget about payloads.
 * 11. Array slicing had to be used in listener loops since unsubscribing is also user-controlled.
 * * With all this, the right has now been earned to run on your hot path; sit back and relax :)
 */

// ===========================================================================
// The S.I.A (State & Intent Architecture) `Reactor`
// ===========================================================================

/**
 * - Core S.I.A runtime for path mediation, observation, and event propagation.
 * - Provides path-level mediators (`get|set|delete`), synchronous watchers (`watch`), and batched listeners (`on`).
 * Supports wildcard/path-based subscriptions, optional reference tracking, and module-based extensions.
 * @typeParam T Root state object type.
 */
export class Reactor<T extends object> {
  /** Logger function for this reactor instance, override if desired, `this.canLog = false` resets. */
  public log: (...args: any[]) => void = NOOP;
  /** The core state object for this reactor instance. */
  public core: T; // `?:`s | pay the ~800 byte price upfront for what u might never use
  /** The modules being used by this reactor. */
  public modules?: Set<ReactorModule<T>>;
  /** Configuration options for this reactor instance. */
  public config: Omit<ReactorBuild<T>, "debug">;
  /** Whether this reactor instance is currently batching updates, a window view into the engine timing */
  public waiting = false; // Async Batching
  protected pending = false; // Deferred post-flush stalled drain when flush() ran inside a tick
  protected ticker = 0; // Active tick nesting depth
  protected staged?: Map<Paths<T>, Payload<T>>; // Batched payloads to flush async
  protected stalled?: Set<() => void>; // Tasks to run after flush
  protected squashed?: Map<Listener<T>, [ListenerRecord<T>, REvent<T>, REvent<T>["type"], REvent<T>["currentTarget"], number]>; // Deduped listener runs per tick
  protected lineage?: WeakMap<object, (object | string)[]>; // { parent, key }: uses maths to avoid extra allocations for pairs
  protected snapCache?: WeakMap<object, any>;
  protected proxyCache = new WeakMap<object, any>();
  protected getters?: Map<WildPaths<T>, Array<GetterRecord<T>>>;
  protected setters?: Map<WildPaths<T>, Array<SetterRecord<T>>>;
  protected deleters?: Map<WildPaths<T>, Array<DeleterRecord<T>>>;
  protected watchers?: Map<WildPaths<T>, Array<WatcherRecord<T>>>;
  protected listeners?: Map<WildPaths<T>, Array<ListenerRecord<T>>>;

  /**
   * Creates a new Reactor instance.
   * @param target Initial state target.
   * @param build Reactor bootstrap/build configuration.
   * @example
   * const rtr = new Reactor({ count: 0 });
   */
  constructor(target: T = {} as T, build?: ReactorBuild<T>) {
    (this as any)[INERTIA] = true;
    this.config = { ...CTX.defaults, ...build };
    this.core = this.proxied(target);
    if (build) this.canLog = !!build.debug;
  }

  public proxied<O extends object>(target: O, rejectable = false, indiffable = false, parent?: object, key?: string, path?: string): O {
    if (!target || "object" !== typeof target) return target;
    target = (target as any)[RAW] || target; // prevents nested proxies
    if (this.config.referenceTracking && parent && key && !this.link(target, parent, key, false)) return target; // already checked types above
    const cached = this.proxyCache.get(target);
    if (cached) return cached;
    if (!canHandle(target, this.config, false)) return target; // handles unless inert, // did light type check for `[Symbol]` so `false` to strictObj typecheck param
    rejectable ||= (target as any)[REJECTABLE];
    indiffable ||= (target as any)[INDIFFABLE];
    const proxy = new Proxy(target, {
      // Robust Proxy handler
      get: (object, key, receiver) => {
        if (key === RAW) return this.log(`👀 [\`get\` Trap] Peeked at ${object}`), object;
        let value = !this.config.preserveContext ? (object as any)[key] : Reflect.get(object, key, receiver);
        const keyStr = String(key),
          fullPath = (path ? path + "." + keyStr : keyStr) as Paths<T>,
          paths = this.config.lineageTracing ? this.trace(object, keyStr) : fullPath;
        this.log(`🔍 [\`get\` Trap] Initiated for "${keyStr}" on [${paths}]`), CTX.autotracker?.track(fullPath, this);
        if (this.config.get) value = this.config.get(object as PathBranchValue<T>, key as PathKey<T>, value, receiver, paths);
        if (this.getters) {
          const wildcords = this.getters.get("*"); // wild cords
          for (let i = 0, len = this.config.lineageTracing ? paths.length : 1; i < len; i++) {
            const currPath = (this.config.lineageTracing ? paths[i] : fullPath) as Paths<T>,
              cords = this.getters.get(currPath);
            if (!cords && !wildcords) continue;
            const target: Target<T> = { path: currPath, value, key: keyStr as PathKey<T>, hadKey: true, object: receiver },
              payload = { type: "get", target, currentTarget: target, root: this.core, reactor: this, rejectable, ...CTX.meta } as Payload<T, Paths<T>>;
            if (cords) value = this.mediate(payload, "get", cords);
            if (!wildcords) continue;
            target.value = value;
            value = this.mediate(payload, "get", wildcords);
          } // Mediators
        }
        return this.proxied(value, rejectable, indiffable, object, keyStr, fullPath);
      },
      set: (object, key, value, receiver) => {
        let unchanged,
          safeValue,
          safeOldValue,
          terminated = false;
        const keyStr = String(key),
          fullPath = (path ? path + "." + keyStr : keyStr) as Paths<T>,
          paths = this.config.lineageTracing ? this.trace(object, keyStr) : fullPath,
          loopLen = this.config.lineageTracing ? paths.length : 1,
          oldValue = !this.config.preserveContext ? (object as any)[key] : Reflect.get(object, key, receiver),
          hadKey = !this.config.preserveContext ? key in object : Reflect.has(object, key);
        this.log(`✏️ [\`set\` Trap] Initiated for "${keyStr}" on [${paths}]`), CTX.autotracker?.track(fullPath, this, true);
        if (this.config.referenceTracking || !indiffable) {
          safeOldValue = oldValue?.[RAW] || oldValue;
          safeValue = value?.[RAW] || value;
          unchanged = this.config.equalityFunction!(safeValue, safeOldValue);
        }
        if (!indiffable && unchanged && !CTX.meta?.forced && keyStr !== "length") return this.log(`🔄 [\`set\` Trap] Unchanged for "${keyStr}" on [${paths}]`), true; // Arrays silently update length before firing set trap, can't risk UI going blind
        if (this.config.set) terminated = (value = this.config.set(object as PathBranchValue<T>, key as PathKey<T>, value, oldValue, receiver, paths)) === TERMINATOR;
        if (this.setters) {
          const wildcords = this.setters.get("*");
          for (let i = 0; i < loopLen; i++) {
            const currPath = (this.config.lineageTracing ? paths[i] : fullPath) as Paths<T>,
              cords = this.setters.get(currPath);
            if (!cords && !wildcords) continue;
            const target: Target<T> = { path: currPath, value, oldValue, key: keyStr as PathKey<T>, hadKey, object: receiver },
              payload = { type: "set", target, currentTarget: target, root: this.core, reactor: this, terminated, rejectable, ...CTX.meta } as Payload<T, Paths<T>>;
            if (cords) {
              const result = this.mediate(payload, "set", cords);
              if (!(terminated ||= payload.terminated!)) value = result;
            }
            if (!wildcords) continue;
            target.value = value;
            const result = this.mediate(payload, "set", wildcords);
            if (!(terminated ||= payload.terminated!)) value = result;
          } // Mediators
        }
        if (terminated) return this.log(`🛡️ [\`set\` Trap] Terminated for "${keyStr}" on [${paths}]`), true; // soft rejection if terminated
        const success = !this.config.preserveContext ? (((object as any)[key] = value), true) : Reflect.set(object, key, value, receiver);
        if (!success) return this.log(`❌ [\`set\` Trap] Failed for "${keyStr}" on [${paths}]`), false; // hard rejection if failed
        if (this.config.referenceTracking) {
          if (this.setters || this.config.set) unchanged = this.config.equalityFunction!((safeValue = value?.[RAW] || value), safeOldValue);
          if (!unchanged) this.config.smartCloning && this.stamp(object), (this.unlink(safeOldValue, object, keyStr), this.link(safeValue, object, keyStr));
        }
        if (this.watchers || this.listeners)
          for (let i = 0; i < loopLen; i++) {
            const currPath = (this.config.lineageTracing ? paths[i] : fullPath) as Paths<T>,
              target: Target<T> = { path: currPath, value, oldValue, key: keyStr as PathKey<T>, hadKey, object: receiver };
            this.notify(currPath, { type: "set", target, currentTarget: target, root: this.core, reactor: this, terminated, rejectable, ...CTX.meta } as Payload<T, Paths<T>>);
          } // Listeners
        return true;
      },
      deleteProperty: (object, key) => {
        let value: any,
          receiver = this.proxyCache.get(object),
          terminated = false;
        const keyStr = String(key),
          fullPath = (path ? path + "." + keyStr : keyStr) as Paths<T>,
          paths = this.config.lineageTracing ? this.trace(object, keyStr) : fullPath,
          loopLen = this.config.lineageTracing ? paths.length : 1,
          oldValue = !this.config.preserveContext ? (object as any)[key] : Reflect.get(object, key, receiver),
          hadKey = !this.config.preserveContext ? key in object : Reflect.has(object, key);
        this.log(`🗑️ [\`deleteProperty\` Trap] Initiated for "${keyStr}" on [${paths}]`), CTX.autotracker?.track(fullPath, this, true);
        if (this.config.deleteProperty) terminated = (value = this.config.deleteProperty(object as PathBranchValue<T>, key as PathKey<T>, oldValue, receiver, paths)) === TERMINATOR;
        if (this.deleters) {
          const wildcords = this.deleters.get("*");
          for (let i = 0; i < loopLen; i++) {
            const currPath = (this.config.lineageTracing ? paths[i] : fullPath) as Paths<T>,
              cords = this.deleters.get(currPath);
            if (!cords && !wildcords) continue;
            const target: Target<T> = { path: currPath, value, oldValue, key: keyStr as PathKey<T>, hadKey, object: receiver },
              payload = { type: "delete", target, currentTarget: target, root: this.core, reactor: this, rejectable, ...CTX.meta } as Payload<T, Paths<T>>;
            if (cords) {
              const result = this.mediate(payload, "delete", cords);
              if (!(terminated ||= payload.terminated!)) value = result;
            }
            if (!wildcords) continue;
            const result = this.mediate(payload, "delete", wildcords);
            if (!(terminated ||= payload.terminated!)) value = result;
          } // Mediators
        }
        if (terminated) return this.log(`🛡️ [\`deleteProperty\` Trap] Terminated for "${keyStr}" on [${paths}]`), true; // soft rejection if terminated
        const success = !this.config.preserveContext ? delete (object as any)[key] : Reflect.deleteProperty(object, key);
        if (!success) return this.log(`❌ [\`deleteProperty\` Trap] Failed for "${keyStr}" on [${paths}]`), false; // hard rejection if failed
        if (this.config.referenceTracking) this.config.smartCloning && this.stamp(object), this.unlink(oldValue?.[RAW] || oldValue, object, keyStr);
        if (this.watchers || this.listeners)
          for (let i = 0; i < loopLen; i++) {
            const currPath = (this.config.lineageTracing ? paths[i] : fullPath) as Paths<T>,
              target: Target<T> = { path: currPath, value, oldValue, key: keyStr as PathKey<T>, hadKey, object: receiver };
            this.notify(currPath, { type: "delete", target, currentTarget: target, root: this.core, reactor: this, rejectable, ...CTX.meta } as Payload<T, Paths<T>>);
          } // Listeners
        return true;
      },
      has: (object, key) => {
        let has = !this.config.preserveContext ? key in object : Reflect.has(object, key);
        const keyStr = String(key),
          fullPath = (path ? path + "." + keyStr : keyStr) as Paths<T>;
        this.log(`❓ [\`has\` Trap] Initiated for "${keyStr}" on '${fullPath}'`), CTX.autotracker?.track(fullPath, this);
        if (this.config.has) has = this.config.has(object as PathBranchValue<T>, key as PathKey<T>, has, this.proxyCache.get(object), fullPath);
        return has;
      },
      getOwnPropertyDescriptor: (object, key) => {
        let descriptor = !this.config.preserveContext ? Object.getOwnPropertyDescriptor(object, key) : Reflect.getOwnPropertyDescriptor(object, key);
        const keyStr = String(key),
          fullPath = (path ? path + "." + keyStr : keyStr) as Paths<T>;
        this.log(`📋 [\`getOwnPropertyDescriptor\` Trap] Initiated for "${keyStr}" on '${fullPath}'`), CTX.autotracker?.track(fullPath, this);
        if (this.config.getOwnPropertyDescriptor) descriptor = this.config.getOwnPropertyDescriptor(object as PathBranchValue<T>, key as PathKey<T>, descriptor, this.proxyCache.get(object), this.config.lineageTracing ? this.trace(object, keyStr) : fullPath);
        return descriptor;
      },
      ownKeys: (object) => {
        let ownKeys = Reflect.ownKeys(object); // no faster accurate way without Reflect API
        const safePath = (path || "*") as Paths<T>;
        this.log(`🔑 [\`ownKeys\` Trap] Initiated on "${safePath}"`), CTX.autotracker?.track(safePath, this);
        if (this.config.ownKeys) ownKeys = this.config.ownKeys(object as PathBranchValue<T>, ownKeys, this.proxyCache.get(object), safePath);
        return ownKeys;
      },
    });
    return this.proxyCache.set(target, proxy), proxy;
  }

  public trace(target: object, path: string, paths: string[] = [], seen = new WeakSet<object>()): Paths<T>[] {
    if (Object.is(target, (this.core as any)[RAW] || this.core)) return paths.push(path), paths as Paths<T>[];
    if (seen.has(target)) return paths as Paths<T>[]; // Stop infinite loops
    seen.add(target);
    const es = (this.lineage ??= new WeakMap()).get(target);
    if (!es) return paths as Paths<T>[];
    for (let i = 0, len = es.length; i < len; i += 2) {
      const prev = es[i + 1];
      this.trace(es[i] as object, prev ? prev + "." + path : path, paths, seen);
    }
    return paths as Paths<T>[];
  } // won't be called without `.config.referenceTracking` so internal guard avoided
  protected link(target: any, parent: object, key: string, typecheck = true, es?: (object | string)[]): boolean {
    if (!canHandle(target, this.config, typecheck)) return false;
    es = (this.lineage ??= new WeakMap()).get(target) ?? (this.lineage!.set(target, (es = [])), es);
    for (let i = 0, len = es.length; i < len; i += 2) if (Object.is(es[i], parent) && es[i + 1] === key) return true;
    return es.push(parent, key), true; // es used as a param: needed storage perk
  }
  protected unlink(target: any, parent: object, key: string): void {
    if (!canHandle(target, this.config)) return;
    const es = (this.lineage ??= new WeakMap()).get(target);
    if (es) for (let i = 0, len = es.length; i < len; i += 2) if (Object.is(es[i], parent) && es[i + 1] === key) return void es.splice(i, 2);
  }
  protected stamp(target: any, typecheck = true, seen = new WeakSet<object>()): void {
    if (typecheck && "object" !== typeof target) return;
    target = target[RAW] || target; // escape hatch from traps
    if (seen.has(target)) return; // Stop infinite loops
    seen.add(target);
    target[VERSION] = (target[VERSION] || 0) + 1;
    const es = (this.lineage ??= new WeakMap()).get(target);
    if (es) for (let i = 0, len = es.length; i < len; i += 2) this.stamp(es[i], false, seen); // walk up the tree; stamp parents
  }

  public mediate<P extends WildPaths<T>>(payload: Payload<T, P>, type: "get", cords: GetterRecord<T>[]): PathValue<T, P>;
  public mediate<P extends WildPaths<T>>(payload: Payload<T, P>, type: "set", cords: SetterRecord<T>[]): PathValue<T, P>;
  public mediate<P extends WildPaths<T>>(payload: Payload<T, P>, type: "delete", cords: DeleterRecord<T>[]): PathValue<T, P>;
  public mediate<P extends WildPaths<T>>(payload: Payload<T, P>, type: "get" | "set" | "delete", cords: Array<GetterRecord<T> | SetterRecord<T> | DeleterRecord<T>>) {
    let terminated = false,
      value = payload.target.value; // mediator called when necessary & ready for the argument work, all facts (params) are brought to the table so no `?.`
    const isGet = type === "get",
      isSet = type === "set",
      scords = cords.slice();
    for (let slen = scords.length, i = !isGet ? 0 : slen - 1, len = !isGet ? slen : -1; i !== len; i += !isGet ? 1 : -1) {
      const cord = scords[i];
      if ((cord as any)._dead) continue;
      if (cord.once) cord.clup();
      const response: any = isGet ? (cord as GetterRecord<T>).cb(value, payload as Payload<T>) : isSet ? (cord as SetterRecord<T>).cb(value, terminated, payload as Payload<T>) : (cord as DeleterRecord<T>).cb(terminated, payload as Payload<T>); // all will mediate
      if (isGet || !(terminated ||= payload.terminated = response === TERMINATOR)) value = response as PathValue<T, P>;
    }
    return value; // set - FIFO, get - LIFO
  }

  public notify<P extends Paths<T>>(path: P, payload: Payload<T, P>): void {
    this.listeners && this.stage(path, payload); // staged is undefined till listeners are available
    if (!this.watchers) return;
    const cords = this.watchers.get(path) as Array<WatcherRecord<T, P>> | undefined,
      wildcords = this.watchers.get("*") as Array<WatcherRecord<T, "*">> | undefined,
      wildscords = wildcords?.slice();
    for (let pass = 0; pass < 2; pass++) {
      const list = pass ? wildcords : cords;
      if (!list) continue;
      const slist = pass ? wildscords! : list.slice();
      for (let i = 0, len = slist.length; i < len; i++) {
        const cord = slist[i];
        if ((cord as any)._dead) continue;
        if (cord.once) cord.clup();
        cord.cb(payload.target.value as any, payload as any); // watchers do not terminate as they're after the OP
      }
    }
  }
  protected stage<P extends Paths<T>>(path: P, payload: Payload<T, P>): void {
    (this.staged ??= new Map()).set(path, payload as Payload<T>), !this.waiting && this.defer();
  }
  protected defer(): void {
    (this.waiting = true), this.config.batchingFunction!(() => this.flush()); // do the `!waiting` check outisde so the func cost is only on first staged
  }
  protected flush(): void {
    (this.waiting = false), this.staged && this.tick(this.staged.keys()); // not slowing dis down with a `?.size` since it's like always filled, rather pay the empty iterator cost once when empty
    this.ticker ? (this.pending = true) : this.drain(); // you can still stall with an empty staged
  }

  public wave<P extends Paths<T>>(path: P, payload: Payload<T, P>): void {
    const e = new ReactorEvent<T>(payload as Payload<T>) as REvent<T>, // a wave is started forly when really necessary all things considered
      chain = getTrailRecords(this.core, path); // either build a large array of refs to climb back up or have to derive each step
    // 1: CAPTURE phase (core -> parent) - intent owners reject here, capture should preferably be used to reject
    if (e.captures) {
      e.eventPhase = ReactorEvent.CAPTURING_PHASE;
      for (let i = 0; i <= chain.length - 2; i++) {
        if (e.propagationStopped) break;
        this.fire(chain[i], e, true);
      }
      if (e.propagationStopped) return;
    }
    // 2: TARGET phase (leaf)
    e.eventPhase = ReactorEvent.AT_TARGET;
    this.fire(chain[chain.length - 1], e, true); // CAPTURE fires
    !e.immediatePropagationStopped && this.fire(chain[chain.length - 1], e, false); // BUBBLE fires
    // 3: BUBBLE phase (parent -> core) - listeners always see it, rejection is just a flag for smart optimists
    if (e.bubbles) {
      e.eventPhase = ReactorEvent.BUBBLING_PHASE;
      for (let i = chain.length - 2; i >= 0; i--) {
        if (e.propagationStopped) break;
        this.fire(chain[i], e, false);
      }
      // if (e.propagationStopped) return;
    }
    // if (e.rejected) return; // 4: DEFAULT phase if ever, whole architecture can be reimagined: `State vs Intent` is my view; reactor is still dumb
  }
  protected fire([path, object, value]: ReturnType<typeof getTrailRecords<T>>[number], e: REvent<T>, isCapture: boolean, cords = this.listeners!.get(path)): void {
    if (!cords) return; // not doing `.listeners?.` in param cuz this is called in a loop and internally, listeners are defined before this is touched
    e.type = path !== e.target.path ? "update" : e.staticType; // `update` for ancestors
    e.currentTarget = { path, value, oldValue: e.type !== "update" ? e.target.oldValue : undefined, key: (e.type !== "update" ? e.target.key : path.slice(path.lastIndexOf(".") + 1) || "") as PathKey<T>, hadKey: e.type !== "update" ? e.target.hadKey : true, object: object as PathBranchValue<T> };
    const scords = cords.slice();
    for (let i = 0, len = scords.length, tDepth; i < len; i++) {
      const cord = scords[i];
      if (e.immediatePropagationStopped) break;
      if (cord.capture !== isCapture || (cord as any)._dead) continue;
      if (cord.depth !== undefined) {
        tDepth ??= getDepth(e.target.path); // calc only if ever needed
        if (tDepth > cord.lDepth! + cord.depth!) continue;
      }
      if (cord.dedupe && this.ticker) {
        const prev = this.squashed?.get(cord.cb);
        prev && prev[0] !== cord && prev[0].once && !(prev[0] as any)._dead && prev[0].clup(); // retire live superseded once cord before overwriting
        (this.squashed ??= new Map()).set(cord.cb, [cord, e, e.type, e.currentTarget, e.eventPhase]); // snapshot mutable event fields across wave phases
      } else cord.once && cord.clup(), cord.cb(e);
    }
  }

  /**
   * Flushes queued listener payloads.
   * @param paths Optional path(s) to flush.
   * @example
   * rtr.tick(); // to flush all paths in staged or pass "*" wildcard
   * @example
   * rtr.tick("user.profile.name");
   */
  public tick(paths?: WildPaths<T> | Iterable<WildPaths<T>>): void {
    if (!paths || paths === "*") return this.flush(); // we are sure listeners are defined before waving since staged depends on them
    let pending = false;
    this.ticker++;
    try {
      if ("string" === typeof paths) this.commit(paths);
      else
        for (const path of paths) {
          if (path === "*" && (this.flush(), true)) break; // * in iterable tweaks flush order
          this.commit(path as Paths<T>);
        }
    } finally {
      if (!--this.ticker) (pending = this.pending), (this.pending = false), this.squashed?.size && this.apply(); // reset pending before drain so errors never leak it
    }
    pending && this.drain(); // runs after finally so stalled tasks skip on throw
  }
  protected commit<P extends Paths<T>>(path: P, payload = this.staged?.get(path)): void {
    if (payload) this.staged!.delete(path), this.wave(path, payload as Payload<T, Paths<T>>);
  }
  protected apply(entries = [...this.squashed!.values()]): void {
    this.squashed!.clear(); // clear upfront so inner ticks inside callbacks don't collide
    for (let i = 0, len = entries.length; i < len; i++) {
      const [cord, ev, type, ct, phase] = entries[i];
      if (!(cord as any)._dead) cord.once && cord.clup(), (ev.type = type), (ev.currentTarget = ct), (ev.eventPhase = phase), cord.cb(ev); // clup before cb prevents re-entry and allows re-arming
    }
  }
  protected drain(): void {
    if (this.stalled?.size) for (const task of this.stalled) task(), this.stalled.delete(task); // slower `?.`, almost always empty; this or empty Iterator cost
  }

  /**
   * Queues a task to run after the current flush cycle.
   * @param task Task callback.
   * @example
   * const task = () => console.log("after flush");
   * rtr.stall(task);
   */
  public stall(task: () => any): void {
    (this.stalled ??= new Set()).add(task), !this.waiting && this.defer();
  }
  /**
   * Removes a queued post-flush task.
   * @param task Task callback.
   * @returns `undefined` when no stalled tasks exist, `false` when stalled tasks exist but callback is not found, `true` when removed.
   */
  public nostall(task: () => any): boolean | undefined {
    return this.stalled?.delete(task);
  }

  public context<P extends WildPaths<T>>(path: P): Target<T, P> {
    const last = path.lastIndexOf("."),
      key = (path.slice(last + 1) || "") as PathKey<T, P>,
      object = (last === -1 ? this.core : getPath(this.core, path.slice(0, last) as Paths<T>)) as PathBranchValue<T, P>;
    return { path, value: getPath(this.core, path), key, hadKey: !object || key in object, object };
  }
  protected binded<Cb>(cord: GetterRecord<T> | SetterRecord<T> | DeleterRecord<T> | WatcherRecord<T> | ListenerRecord<T>, sig?: AbortSignal): Cb {
    if (sig && !(cord as any)._dead) sig.aborted ? cord.clup() : (sig.addEventListener("abort", cord.clup, { once: true }), (cord.sclup = () => sig.removeEventListener("abort", cord.clup))); // once incase spec changes, memory leaks too
    return cord.clup as Cb;
  }
  protected cloned<O>(target: O, raw: boolean, seen = new WeakMap()): O {
    if (!target || "object" !== typeof target) return target;
    const obj = (target as any)[RAW] || target, // escape hatch from traps
      cloned = seen.get(obj);
    if (cloned) return cloned;
    if (!canHandle(obj, this.config, false)) return obj; // no circular references
    const version = obj[VERSION] || 0,
      cached = !raw && this.config.smartCloning && (this.snapCache ??= new WeakMap()).get(obj);
    if (cached && obj[SSVERSION] === version) return cached;
    const clone = !raw ? (this.config.preserveContext ? Object.create(Object.getPrototypeOf(obj)) : Array.isArray(obj) ? [] : {}) : obj;
    seen.set(obj, clone);
    const keys = this.config.preserveContext ? Reflect.ownKeys(obj) : Object.keys(obj);
    for (let i = 0, len = keys.length; i < len; i++) {
      const key = keys[i];
      try {
        clone[key] = this.cloned(obj[key], raw, seen);
      } catch (e) {
        if (e instanceof RangeError) throw e; // internals can skip, not users
      } // call a spade a spade and just skip, no descriptor gymanstics
    }
    if (!raw && this.config.smartCloning) this.snapCache!.set(obj, clone), (obj[SSVERSION] = version);
    return clone;
  }

  protected onSync<P extends WildPaths<T>>(key: "get" | "set" | "delete" | "watch", path: P, cb: any, opts: SyncOptions | undefined, onInit: (type?: "set" | "delete") => void = NOOP): () => boolean | undefined {
    const { once = false, signal, lazy = false, init = false, initType } = parseEvtOpts(opts, EVT_OPTS.MEDIATOR);
    if (signal?.aborted) return NOOP as () => undefined;
    const store = (this[`${key}${key.endsWith("t") ? "t" : ""}ers` as "getters"] ??= new Map()) as Map<WildPaths<T>, Array<GetterRecord<T> | SetterRecord<T> | DeleterRecord<T> | WatcherRecord<T>>>;
    let cords = store.get(path),
      cord: GetterRecord<T> | SetterRecord<T> | DeleterRecord<T> | WatcherRecord<T> | undefined;
    if (cords)
      for (let i = 0, len = cords.length; i < len; i++) {
        const excord = cords[i];
        if (Object.is(excord.cb, cb) && ((cord = excord), true)) break;
      }
    if (cord) return cord.clup;
    let task: () => void;
    cord = { cb, once, clup: () => (lazy && this.nostall(task), this[`no${key}` as "noget"](path, cb)), sclup: NOOP };
    task = () => ((lazy ? store.get(path) : cords) ?? (store.set(path, (cords = [])), cords)).push(cord);
    lazy ? this.stall(task) : task(), init && (init !== "auto" || hasPath(this.core, path)) && onInit(initType);
    return this.binded(cord!, signal);
  } // add synchronous
  protected offSync<P extends WildPaths<T>>(store: Map<WildPaths<T>, any[]> | undefined, path: P, cb: any): boolean | undefined {
    const cords = store?.get(path);
    if (!cords) return undefined;
    for (let i = 0, len = cords.length; i < len; i++) {
      const cord = cords[i];
      if (Object.is(cord.cb, cb)) return cord.sclup(), cords.splice(i, 1), !cords.length && store!.delete(path), ((cord as any)._dead = true);
    }
    return false;
  } // remove synchronous

  /**
   * Registers a get mediator for a path.
   * @param path Path or wildcard path.
   * @param callback Mediator callback.
   * @param options Sync options.
   * @returns Cleanup function.
   * @example
   * const cleanup = rtr.get("user.name", (value) => String(value).trim());
   */
  public get<P extends WildPaths<T>>(path: P, callback: Getter<T, P>, options?: SyncOptions): GetterRecord<T>["clup"] {
    return this.onSync("get", path, callback, options, () => getPath(this.core, path));
  }
  /**
   * Removes a get mediator for a path.
   * @param path Path or wildcard path.
   * @param callback Mediator callback to remove.
   * @returns `undefined` when the path has no records, `false` when records exist but callback is not found, `true` when removed.
   */
  public noget<P extends WildPaths<T>>(path: P, callback: Getter<T, P>): boolean | undefined {
    return this.offSync(this.getters, path, callback);
  }

  /**
   * Registers a set mediator for a path.
   * @param path Path or wildcard path.
   * @param callback Mediator callback.
   * @param options Sync options.
   * @returns Cleanup function.
   * @example
   * rtr.set("user.name", (value) => String(value).trim());
   */
  public set<P extends WildPaths<T>>(path: P, callback: Setter<T, P>, options?: SyncOptions): SetterRecord<T>["clup"] {
    return this.onSync("set", path, callback, options, () => (force(() => setPath(this.core, path, getPath(this.core, path))), this.tick(path)));
  }
  /**
   * Removes a set mediator for a path.
   * @param path Path or wildcard path.
   * @param callback Mediator callback to remove.
   * @returns `undefined` when the path has no records, `false` when records exist but callback is not found, `true` when removed.
   */
  public noset<P extends WildPaths<T>>(path: P, callback: Setter<T, P>): boolean | undefined {
    return this.offSync(this.setters, path, callback);
  }

  /**
   * Registers a delete mediator for a path.
   * @param path Path or wildcard path.
   * @param callback Mediator callback.
   * @param options Sync options.
   * @returns Cleanup function.
   * @example
   * rtr.delete("cache.temp", () => TERMINATOR);
   */
  public delete<P extends WildPaths<T>>(path: P, callback: Deleter<T, P>, options?: SyncOptions): DeleterRecord<T>["clup"] {
    return this.onSync("delete", path, callback, options, () => deletePath(this.core, path));
  }
  /**
   * Removes a delete mediator for a path.
   * @param path Path or wildcard path.
   * @param callback Mediator callback to remove.
   * @returns `undefined` when the path has no records, `false` when records exist but callback is not found, `true` when removed.
   */
  public nodelete<P extends WildPaths<T>>(path: P, callback: Deleter<T, P>): boolean | undefined {
    return this.offSync(this.deleters, path, callback);
  }

  /**
   * Registers a watcher for a path.
   * Watch callbacks run synchronously with the operation, use leaf paths for reliability as it sees exact sets; no bubbling here.
   * @param path Path or wildcard path.
   * @param callback Watch callback.
   * @param options Sync options.
   * @returns Cleanup function.
   * @example
   * const cleanup = rtr.watch("user.name", (value) => console.log(value));
   */
  public watch<P extends WildPaths<T>>(path: P, callback: Watcher<T, P>, options?: SyncOptions): WatcherRecord<T>["clup"] {
    return this.onSync("watch", path, callback, options, (type) => (!type ? ((target) => callback(target.value, { type: "init", target, currentTarget: target, root: this.core, reactor: this, rejectable: false } as Payload<T, P>))(this.context(path)) : (force(() => (type === "set" ? setPath(this.core, path, getPath(this.core, path)) : deletePath(this.core, path))), this.tick(path)))); // no tick since sync
  }
  /** Registers a watcher for a path that only triggers once. */
  public wonce<P extends WildPaths<T>>(path: P, callback: Watcher<T, P>, options?: SyncOptions): WatcherRecord<T>["clup"] {
    return this.watch<P>(path, callback, Object.assign(parseEvtOpts(options, EVT_OPTS.MEDIATOR), { once: true }));
  }
  /**
   * Removes a watcher for a path.
   * @param path Path or wildcard path.
   * @param callback Watch callback to remove.
   * @returns `undefined` when the path has no records, `false` when records exist but callback is not found, `true` when removed.
   */
  public nowatch<P extends WildPaths<T>>(path: P, callback: Watcher<T, P>): boolean | undefined {
    return this.offSync(this.watchers, path, callback);
  }

  /**
   * Registers an event listener for a path.
   * `on` listeners are batched and notified asynchronously by default e.g. `queueMicrotask()`.
   * @param path Path or wildcard path.
   * @param callback Listener callback.
   * @param options Listener options.
   * @returns Cleanup function.
   * @example
   * const cleanup = rtr.on("user.name", (e) => console.log(e.type, e.path));
   */
  public on<P extends WildPaths<T>, const D extends number = MaxDepth>(path: P, callback: Listener<T, P, D>, options?: ListenerOptions<D>): ListenerRecord<T, P, D>["clup"] {
    const { capture = false, once = false, dedupe = false, signal, init = false, initType: type, depth } = parseEvtOpts(options, EVT_OPTS.LISTENER);
    if (signal?.aborted) return NOOP as () => undefined;
    this.listeners ??= new Map();
    let cords = this.listeners.get(path),
      cord: ListenerRecord<T> | undefined;
    if (cords)
      for (let i = 0, len = cords.length; i < len; i++) {
        const excord = cords[i];
        if (Object.is(excord.cb, callback) && capture === excord.capture && ((cord = excord), true)) break;
      }
    if (cord) return cord.clup;
    cord = { cb: callback as Listener<T>, capture, depth: depth as MaxDepth, once, dedupe: !capture && dedupe, clup: () => this.off<P, D>(path, callback, options), sclup: NOOP, lDepth: depth !== undefined ? getDepth(path) : depth };
    (cords ?? (this.listeners.set(path, (cords = [])), cords)).push(cord!);
    if (init && (init !== "auto" || hasPath(this.core, path))) !type ? ((target) => callback(new ReactorEvent<T, P>({ type: "init", target, currentTarget: target, root: this.core, reactor: this, rejectable: false }) as REvent<T, P, D>))(this.context(path)) : (force(() => (type === "set" ? setPath(this.core, path, getPath(this.core, path)) : deletePath(this.core, path))), this.tick(path)); // tick since async
    return this.binded(cord!, signal);
  }
  /** Registers an event listener for a path that only triggers once. */
  public once<P extends WildPaths<T>, const D extends number = MaxDepth>(path: P, callback: Listener<T, P, D>, options?: ListenerOptions<D>): ListenerRecord<T, P, D>["clup"] {
    return this.on<P, D>(path, callback, Object.assign(parseEvtOpts(options, EVT_OPTS.LISTENER), { once: true }));
  }
  /**
   * Removes an event listener for a path.
   * @param path Path or wildcard path.
   * @param callback Listener callback to remove.
   * @param options Listener options used during registration.
   * @returns `undefined` when the path has no records, `false` when records exist but callback is not found, `true` when removed.
   * @example
   * const cb = (e: REvent<T>) => console.log(e.path);
   * rtr.on("user.name", cb);
   * rtr.off("user.name", cb);
   */
  public off<P extends WildPaths<T>, const D extends number = MaxDepth>(path: P, callback: Listener<T, P, D>, options?: ListenerOptions<D>): boolean | undefined {
    const cords = this.listeners?.get(path);
    if (!cords) return undefined;
    const { capture = false } = parseEvtOpts(options, EVT_OPTS.LISTENER);
    for (let i = 0, len = cords.length; i < len; i++) {
      const cord = cords[i];
      if (Object.is(cord.cb, callback) && cord.capture === capture) return cord.sclup(), cords.splice(i, 1), !cords.length && this.listeners!.delete(path), ((cord as any)._dead = true);
    }
    return false;
  }

  /**
   * Creates a snapshot; possibly clone of state (or a state branch).
   * You could alternatively use or serialize your proxied state "as is" except the environment demands no proxies or new references.
   * @param raw Use raw (deep unproxied & uncloned) version of branch, defaults to `true` if `config.smartCloning: false`.
   * @param branch Specific branch to clone.
   * @returns Snapshot deep or smart (structurally shared) clone.
   * @example
   * const snap = rtr.snapshot();
   * @example
   * const snap = rtr.snapshot(false, rtr.core.history.past);
   */
  public snapshot(raw?: boolean): T;
  public snapshot<B>(raw?: boolean, branch?: B): B;
  public snapshot(raw = !this.config.smartCloning, branch?: any) {
    return this.cloned(arguments.length < 2 ? this.core : branch, raw); // raw is true if not smart cloning(structural sharing) for better vanilla performace except explicitly changed
  }

  /**
   * Installs a module instance.
   * @param target Module instance.
   * @param id Optional identification tag for this instance in the module.
   * @returns Current `Reactor` instance for fluent chaining.
   */
  public use(target: ReactorModule<T>, id?: string): this {
    return (this.modules ??= new Set()).add(target.setup(this, id)), this;
  }
  /** Resets this reactor instance to its initial state. */
  public reset(): void {
    for (const store of [this.getters, this.setters, this.deleters, this.watchers, this.listeners]) {
      if (store) for (const cords of store.values()) for (let i = 0, len = cords.length; i < len; i++) ((cords[i] as any)._dead = true), cords[i].sclup(); // mid-wave safe
      store?.clear();
    }
    this.staged?.clear(), this.stalled?.clear(), this.squashed?.clear();
    this.waiting = this.pending = false;
  }
  public destroy(): void {
    if (this.modules) for (const mdle of this.modules) mdle.destroy();
    this.reset(), nuke(this);
  }

  public get canLog(): boolean {
    return this.log !== NOOP;
  }
  public set canLog(value: boolean) {
    this.log = value ? RTR_LOG : NOOP;
  }
  public get canLineageTrace() {
    return this.config.lineageTracing && this.config.referenceTracking;
  }
  public get canSmartClone() {
    return this.config.smartCloning && this.config.referenceTracking;
  }
}
