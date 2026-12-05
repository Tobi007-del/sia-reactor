import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { reactive, TERMINATOR, volatile } from "@src/ts";
import { force } from "@src/ts/utils";
import { effect } from "@adapters/vanilla";
import { TemporalModule, PersistModule, MemoryAdapter, HistoryEntry, createTxPathMerger, transaction } from "@src/ts/modules";

describe("S.I.A. Engine: 10,000 RPM Stress Test", () => {
  // ===========================================================================
  // MODULE 1: CORE PHYSICS & REACTIVITY
  // ===========================================================================
  describe("Core Physics & Mediation", () => {
    it("must maintain absolute batching integrity during nested mutations", async () => {
      const state = reactive({ count: 0, logs: [] as string[] });

      // Trap: A listener that triggers ANOTHER mutation during an active wave
      state.on("count", (e) => {
        if (e.value === 1) {
          state.logs.push("Caught 1, escalating to 2");
          state.count = 2; // Schedules a nested payload
        }
      });

      state.count = 1;
      state.tick(); // Synchronous flush

      // The engine must process the nested mutation without dropping payloads
      expect(state.count).toBe(2);
      expect(state.logs).toEqual(["Caught 1, escalating to 2"]);
    });

    it("must accurately track deep dot-notation paths and sibling isolation", () => {
      const state = reactive({ server: { status: "offline", latency: 0 } });
      let waveCount = 0;

      state.on("server.status", () => waveCount++);

      state.server.latency = 42;
      state.tick();

      // Sibling paths must not trigger each other's listeners
      expect(waveCount).toBe(0);
      expect(state.server.latency).toBe(42);
    });

    it("must differentiate between synchronous watchers and asynchronous listeners (Effects)", async () => {
      const state = reactive({ fuel: 100 });
      const timeline: string[] = [];

      state.watch("fuel", () => timeline.push("Sync Watcher"));
      state.on("fuel", () => timeline.push("Async Listener"));

      state.fuel = 90;
      timeline.push("Mutation Complete");

      state.tick(); // Flush async listeners

      // Watchers fire instantly, Listeners wait for the tick
      expect(timeline).toEqual(["Sync Watcher", "Mutation Complete", "Async Listener"]);
    });

    it("must bypass equality checks and propagate forced metadata when forced", () => {
      const state = reactive({ count: 10 });
      let eventPayload: any = null;
      let watcherPayload: any = null;

      state.watch("count", (_, p) => (watcherPayload = p));
      state.on("count", (e) => (eventPayload = e));

      // Normal write with same value should be ignored
      state.count = 10;
      state.tick();
      expect(watcherPayload).toBeNull();
      expect(eventPayload).toBeNull();

      // Forced write with same value must trigger and deliver forced: true
      force(() => {
        state.count = 10;
      });
      expect(watcherPayload).not.toBeNull();
      expect(watcherPayload.forced).toBe(true);

      state.tick();
      expect(eventPayload).not.toBeNull();
      expect(eventPayload.forced).toBe(true);

      // Subsequent unforced write with same value should be ignored again
      watcherPayload = null;
      eventPayload = null;
      state.count = 10;
      state.tick();
      expect(watcherPayload).toBeNull();
      expect(eventPayload).toBeNull();
    });

    it("must respect TERMINATOR soft rejections from mediators", () => {
      const state = reactive({ user: { age: 20 } });

      // Reject any age below 18
      state.set("user.age", (val) => (val < 18 ? TERMINATOR : val));

      state.user.age = 15; // Should be rejected
      expect(state.user.age).toBe(20);

      state.user.age = 25; // Should be accepted
      expect(state.user.age).toBe(25);
    });

    it("must halt event bubbling when stopPropagation is invoked", () => {
      const state = reactive({ ui: { modal: { open: false } } });
      let rootFired = false;

      state.on("*", () => (rootFired = true));
      state.on("ui.modal.open", (e) => e.stopPropagation());

      state.ui.modal.open = true;
      state.tick();

      // The root listener should never see the event because the child stopped it
      expect(rootFired).toBe(false);
    });

    it("must surgically auto-track dependencies and isolate effect triggers", async () => {
      // Lineage Tracing MUST be on for the `get` traps to build the dependency tree
      const state = reactive(
        {
          player: { hp: 100, stamina: 50 },
          environment: { time: "day" },
        },
        { referenceTracking: true, lineageTracing: true }
      );

      let runCount = 0;
      let currentStats = "";

      // Initialize the Auto-Tracker
      const cleanup = effect(() => {
        runCount++;
        // We read from `player`, but we COMPLETELY ignore `environment`
        currentStats = `HP: ${state.player.hp} | Stam: ${state.player.stamina}`;
      });

      // 1. Initial execution
      expect(runCount).toBe(1);
      expect(currentStats).toBe("HP: 100 | Stam: 50");

      // 2. Mutate a tracked dependency
      state.player.hp -= 20;
      state.tick(); // Flush the Reactor batch

      expect(runCount).toBe(2);
      expect(currentStats).toBe("HP: 80 | Stam: 50");

      // 3. THE ISOLATION TEST: Mutate an untracked property
      state.environment.time = "night";
      state.tick();

      // If the auto-tracker is flawed, runCount will be 3.
      // If S.I.A.'s O(1) path isolation is perfect, runCount stays 2!
      expect(runCount).toBe(2);

      // 4. Default Effect Dedupe: mutating multiple tracked paths in one tick runs once
      state.player.hp -= 10;
      state.player.stamina -= 5;
      state.tick();
      expect(runCount).toBe(3);

      // 5. Teardown Test
      cleanup(); // Stop tracking
      state.player.stamina -= 10;
      state.tick();

      // The effect should no longer fire after cleanup
      expect(runCount).toBe(3);
    });

    it("must deduplicate target/bubble listeners safely across edge cases", () => {
      const state = reactive({ player: { hp: 100, stamina: 50 }, environment: { time: "day" } });

      // 1. Multi-path collapse, AT_TARGET/BUBBLING_PHASE restoration, once, mid-tick off, and initType: "set"
      let onRuns = 0,
        lastPath = "",
        lastPhase = 0,
        parentRuns = 0,
        parentTarget = "",
        parentType = "",
        parentPhase = 0,
        onceRuns = 0,
        offRuns = 0,
        initOnceRuns = 0;
      const sync = (e: any) => (onRuns++, (lastPath = e.currentTarget.path), (lastPhase = e.eventPhase));
      state.on("player.hp", sync, { dedupe: true });
      state.on("player.stamina", sync, { dedupe: true });
      state.once("player", (e) => (parentRuns++, (parentTarget = e.target.path), (parentType = e.type), (parentPhase = e.eventPhase)), { dedupe: true });
      const onceCb = () => onceRuns++;
      state.on("player.hp", onceCb, { once: true, dedupe: true });
      state.on("player.stamina", onceCb, { once: true, dedupe: true });
      const offCb = () => offRuns++;
      const unsubOff = state.on("player.hp", offCb, { once: true, dedupe: true });
      state.on("player.stamina", () => unsubOff());
      state.once("environment.time", () => initOnceRuns++, { dedupe: true, init: true, initType: "set", signal: new AbortController().signal });
      expect(initOnceRuns).toBe(1);

      state.player.hp -= 10;
      state.player.stamina -= 5;
      state.tick();
      expect(onRuns).toBe(1);
      expect(lastPath).toBe("player.stamina");
      expect(lastPhase).toBe(2);
      expect(parentRuns).toBe(1);
      expect(parentTarget).toBe("player.stamina");
      expect(parentType).toBe("update");
      expect(parentPhase).toBe(3);
      expect(onceRuns).toBe(1);
      expect(offRuns).toBe(0);

      state.player.hp -= 5;
      state.player.stamina -= 5;
      state.tick();
      expect(onRuns).toBe(2);
      expect(parentRuns).toBe(1);
      expect(onceRuns).toBe(1);

      // 2. Capture bypass + mid-tick off & re-on safety
      const d = reactive({ p: { a: 0 }, b: 0, x: 0 }, { eventCapturing: true });
      let blockedRuns = 0;
      d.on("p", (e) => e.stopPropagation(), { capture: true, dedupe: true });
      d.on("p.a", () => blockedRuns++, { dedupe: true });
      d.p.a = 1;
      d.tick();
      expect(blockedRuns).toBe(0);

      let resubRuns = 0;
      const resubCb = () => resubRuns++;
      const unsubA = d.on("x", resubCb, { once: true, dedupe: true });
      d.once("x", () => (unsubA(), d.on("x", resubCb)));
      d.on("b", resubCb, { dedupe: true });
      d.x = 1;
      d.b = 1;
      d.tick();
      expect(resubRuns).toBe(1);
      d.x = 2;
      d.tick();
      expect(resubRuns).toBe(2);

      // 3. Nested tick(["a", "*"]) ordering with stall() and throw recovery
      const seq: string[] = [];
      let shouldThrow = false;
      const q = reactive({ a: 0, b: 0, x: 0 });
      q.on("a", () => {
        if (shouldThrow) throw new Error("boom");
        seq.push("dedupe");
      }, { dedupe: true });
      q.stall(() => seq.push("stall"));
      q.a = 1;
      q.b = 1;
      q.tick(["a", "*"]);
      expect(seq).toEqual(["dedupe", "stall"]);

      shouldThrow = true;
      q.stall(() => seq.push("leaked"));
      q.a = 2;
      q.b = 2;
      expect(() => q.tick(["a", "*"])).toThrow("boom");
      q.x = 1;
      q.tick("x");
      expect(seq).toEqual(["dedupe", "stall"]);
      q.reset();
    });

    it("must preserve latest payload, causal order, and single-wave integrity during synchronous watcher reactions", async () => {
      const state = reactive({ x: 0, intent: { src: "a" }, state: { src: "a" } });
      const seenX: number[] = [];
      const order: string[] = [];

      // 1. Re-mutating the same path inside a watcher must keep the latest payload
      state.watch("x", (v) => v === 1 && (state.x = 2));
      state.on("x", (e) => seenX.push(e.value));
      state.x = 1;

      // 2. Derived writes and tick() inside a watcher must stay causal and fire once
      state.watch("intent.src", (v) => ((state.state.src = v), state.tick()));
      state.on("intent.src", () => order.push("intent.src"));
      state.on("state.src", () => order.push("state.src"));
      state.intent.src = "b";

      await Promise.resolve();

      expect(seenX).toEqual([2]);
      expect(order).toEqual(["intent.src", "state.src"]);
    });
  });

  // ===========================================================================
  // MODULE 2: TIME TRAVEL & SPACETIME PHYSICS
  // ===========================================================================
  describe("TemporalModule: The Spacetime Engine", () => {
    it("must execute O(1) bidirectional teleportation and timeline branching", () => {
      const state = reactive({ volume: 50, playing: false });
      const temporalModule = new TemporalModule();
      state.use(temporalModule);

      state.volume = 60;
      state.tick(); // Frame 0
      state.playing = true;
      state.tick(); // Frame 1
      state.volume = 100;
      state.tick(); // Frame 2

      // Undo 2 steps (Back to Frame 0)
      temporalModule.step(2, false);
      expect(state.volume).toBe(60);
      expect(state.playing).toBe(false);

      // Branch the timeline
      state.volume = 11;
      state.tick();

      // The timeline should have overwritten Frame 1 and 2
      expect(temporalModule.state.history.length).toBe(2);
      expect((temporalModule.state.history[1] as HistoryEntry).to).toBe(11);
    });

    it("must prune history from currentFrame or specified index upwards", () => {
      const state = reactive({ count: 0 });
      const temporalModule = new TemporalModule({ synchronous: true });
      state.use(temporalModule);

      state.count = 1;
      state.count = 2;
      state.count = 3;
      expect(temporalModule.state.history.length).toBe(3);
      expect(temporalModule.state.currentFrame).toBe(3);
      expect(temporalModule.canRedo).toBe(false);

      // Undo 2 steps to frame 1
      temporalModule.undo(2);
      expect(temporalModule.state.currentFrame).toBe(1);
      expect(temporalModule.canRedo).toBe(true);

      // Prune from currentFrame upwards (discards frames 1 and 2)
      temporalModule.prune();
      expect(temporalModule.state.history.length).toBe(1);
      expect(temporalModule.state.currentFrame).toBe(1);
      expect(temporalModule.canRedo).toBe(false);

      // Prune to 0
      temporalModule.prune(0);
      expect(temporalModule.state.history.length).toBe(0);
      expect(temporalModule.state.currentFrame).toBe(0);
      expect(state.count).toBe(0);
    });

    it("must solve the 'Explicit Undefined' paradox using hadKey flags", () => {
      const state = reactive({ session: { token: "abc" } } as any);
      const temporalModule = new TemporalModule();
      state.use(temporalModule);

      // Frame 0: Explicitly set existing key to undefined
      state.session.token = undefined;
      state.tick();

      // Frame 1: Create a brand new key
      state.session.newFlag = true;
      state.tick();

      // Rewind to Genesis
      temporalModule.jumpTo(-1);

      // It must know to delete `newFlag`, but RESTORE `token` to "abc"
      expect(state.session.newFlag).toBeUndefined();
      expect("newFlag" in state.session).toBe(false);
      expect(state.session.token).toBe("abc");
    });

    it("must accurately automate session playback using recorded VCR delays", async () => {
      vi.useRealTimers(); // Requires real-time physics for custom timeouts

      const state = reactive({ position: 0 });
      const temporalModule = new TemporalModule({ maxPlaybackDelay: 100 });
      state.use(temporalModule);

      state.position = 10;
      state.tick();
      await new Promise((r) => globalThis.setTimeout(r, 50));

      state.position = 20;
      state.tick();
      await new Promise((r) => globalThis.setTimeout(r, 150)); // Will cap at 100ms

      state.position = 30;
      state.tick();

      temporalModule.jumpTo(-1); // Reset to Genesis
      expect(state.position).toBe(0);

      // Run the VCR
      await temporalModule.play();

      expect(state.position).toBe(30);
    });

    it("must collapse net-zero mutations and prune containers in nested transactions", () => {
      const state = reactive({ x: 0, y: 0, z: 0 });
      const temporalModule = new TemporalModule({ synchronous: true, beforeEntry: createTxPathMerger() });
      state.use(temporalModule);

      // Root transaction with child transaction where everything net-zeros out
      transaction(() => {
        state.x = 10;
        transaction(() => {
          state.y = 20;
          state.y = 0;
        });
        state.x = 0;
      });
      state.tick();

      expect(temporalModule.state.history.length).toBe(0);
      expect(temporalModule.state.currentFrame).toBe(0);

      // Partial net-zero: child net-zeros, root retains entry
      transaction(() => {
        state.z = 99;
        transaction(() => {
          state.y = 50;
          state.y = 0;
        });
      });
      state.tick();

      expect(temporalModule.state.history.length).toBe(1);
      expect(temporalModule.state.currentFrame).toBe(1);
      const rootTx = temporalModule.state.history[0] as any;
      expect(rootTx.nodes.length).toBe(1);
      expect(rootTx.nodes[0].path).toBe("z");
      expect(rootTx.nodes[0].to).toBe(99);

      // Diffing option in transaction path merger
      const noDiffState = reactive(volatile({ a: 0, b: 0 }));
      const noDiffTemporal = new TemporalModule({ synchronous: true, beforeEntry: createTxPathMerger({ diffing: false }) });
      noDiffState.use(noDiffTemporal);

      transaction(() => {
        noDiffState.a = 0;
        noDiffState.b = 1;
      });
      noDiffState.tick();

      expect(noDiffTemporal.state.history.length).toBe(1);
      const noDiffTx = noDiffTemporal.state.history[0] as any;
      expect(noDiffTx.nodes.length).toBe(2);
      expect(noDiffTx.nodes[0].path).toBe("a");
      expect(noDiffTx.nodes[1].path).toBe("b");
    });
  });

  // ===========================================================================
  // MODULE 3: PERSISTENCE & HYDRATION
  // ===========================================================================
  describe("PersistModule: Storage & Sync", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("must securely isolate payload paths and throttle storage writes", async () => {
      const mockAdapter = new MemoryAdapter();
      const state = reactive({
        settings: { theme: "light" },
        cache: { temp: "foo" },
      });

      state.use(
        new PersistModule({
          key: "REACTOR_TEST",
          whitelist: ["settings"], // Strict path isolation
          throttle: 1000,
          adapter: mockAdapter,
        })
      );

      // Flush hydration microtasks
      await Promise.resolve();

      // Mutate both paths
      state.settings.theme = "neon";
      state.cache.temp = "bar";
      state.tick();

      // Write should be throttled
      expect(mockAdapter.get("REACTOR_TEST")).toBeUndefined();

      // Fast-forward spacetime
      vi.advanceTimersByTime(1500);

      const stored = mockAdapter.get("REACTOR_TEST");
      expect(stored.settings.theme).toBe("neon");
      expect(stored.cache).toBeUndefined(); // Cache must be strictly ignored
    });

    it("must hydrate state cleanly from a populated adapter", async () => {
      const mockAdapter = new MemoryAdapter();
      mockAdapter.set("APP_STATE", { user: { role: "admin" } });

      const state = reactive({ user: { role: "guest" } });

      state.use(
        new PersistModule({
          key: "APP_STATE",
          adapter: mockAdapter,
        })
      );

      await Promise.resolve(); // Await hydration

      expect(state.user.role).toBe("admin");
    });
  });
});

const state = reactive({ user: { profile: { name: { first: "a", fam: { nick: { test: { testt: { testtt: { testttt: { testtttt: { lover: "Kosi" } } } } } } } } }, age: 1 } });
state.on(
  "*",
  (e) => {
    if (e.type === "update") {
      e.target.key;
      e.target.path;
      e.target.value;
    } else {
      e.target.key;
      e.currentTarget.path;
      e.currentTarget.value;
    }
  },
  { depth: 1 }
); // Manual depth inference typecheck

// layered reactivity with optional semantic execution tiers
// Breakdown:
// Tier 0: basic object proxy (simple pub/sub)
// Tier 1: path-based observation (on/watch)
// Tier 2: mediated writes (set/get/delete interceptors)
// Tier 3: intent/state separation (transactional layer)
// Tier 4: propagation system (event wave model)
// Tier 5: modules (persistence, time travel, etc.)