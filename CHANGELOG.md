# sia-reactor

## 1.0.6

### Patch Changes

- Fixed deduplicated listener edge cases: preserved exact event phase, prevented cancelled one-shot listeners from firing or delivering stale events, bypassed deduplication on capture-phase listeners, and ensured stalled post-flush tasks wait for deduplicated callbacks
- Hardened one-shot and signal-bound subscriptions: prevented synchronous self-re-entry and stranded records on error, allowed one-shot callbacks to re-arm themselves, and skipped registration/init immediately for already-aborted `AbortSignal`s
- Fixed target `currentTarget.key` reporting the full path instead of the property key, `lazy` registrations dropping sibling queued entries on the same path, reference tracking linking pre-mediation values, and missing `reactor` reference on initial `watch` payloads

## 1.0.5

### Patch Changes

- Enabled per-tick update deduplication by default across async React hooks, and exported shared default hook options

## 1.0.4

### Patch Changes

- Added `dedupe` listener option on `rtr.on()` to collapse repeated calls to the same callback within a single tick/flush, enabled by default on async `effect()`

## 1.0.3

### Patch Changes

- Fixed `mergeObjs` coercing falsy primitives (`false`, `0`, `""`) into empty objects when both sides are falsy, preventing persisted falsy values from turning truthy on hydration

## 1.0.2

### Patch Changes

- Temporal pruning jumps back to frame if desired index is ahead in time

## 1.0.1

### Patch Changes

- Preserve causal order and single-wave integrity in synchronous watcher reactions, improve abort signal cleanup on once listeners and reactor reset, and refine event phase handling

## 1.0.0

### Major Changes

- Official v1.0.0 stable release of State & Intent Architecture (S.I.A.) engine. Enterprise-ready data DOM with transactional mutation routing and multi-phase state observation.

## 0.0.63

### Patch Changes

- Allow key events on select and option elements, and minor temporal prune cleanup

## 0.0.62

### Patch Changes

- Import fixes

## 0.0.61

### Patch Changes

- Time travel to Temporal

## 0.0.60

### Patch Changes

- Time travel bug fix

## 0.0.59

### Patch Changes

- Bug fixes on the time travel module

## 0.0.58

### Patch Changes

- Bug fixes on path mirroring

## 0.0.57

### Patch Changes

- Fixed path functions to allow array drilling

## 0.0.56

### Patch Changes

- Time travel physics accuracy and project-wide enhancements

## 0.0.55

### Patch Changes

- Remove instanceof Window hoax for multi-window timeout setups

## 0.0.54

### Patch Changes

- Bug fixes nd key enhancements

## 0.0.53

### Patch Changes

- Clearing returns promise now

## 0.0.52

### Patch Changes

- Added path mirror util

## 0.0.51

### Patch Changes

- Persist fix on destroy

## 0.0.50

### Patch Changes

- Keys modifier logic fixes

## 0.0.49

### Patch Changes

- Keys modifiers allowance

## 0.0.48

### Patch Changes

- Getpaths bug fixes

## 0.0.47

### Patch Changes

- fix: aggressive vite minification stripping regex check from matchPaths

## 0.0.46

### Patch Changes

- Bug fixes

## 0.0.45

### Patch Changes

- Tx bugs fixes nd keys enhancements

## 0.0.44

### Patch Changes

- Silence func allowing more options

## 0.0.43

### Patch Changes

- Mandatory fingerprinting

## 0.0.42

### Patch Changes

- Bug fixes and refined key handling

## 0.0.41

### Patch Changes

- Slight optimizations

## 0.0.40

### Patch Changes

- Supports cloning final set operations in fanouts nd during atomic reactor sync

## 0.0.39

### Patch Changes

- Standardized class prefixes

## 0.0.38

### Patch Changes

- Context added to global scope

## 0.0.37

### Patch Changes

- Slight imporovments

## 0.0.36

### Patch Changes

- improvements

## 0.0.35

### Patch Changes

- Bug fixes and Transaction implementation

## 0.0.34

### Patch Changes

- Bug fixes and maintenance

## 0.0.33

### Patch Changes

- Bug fixes and code optimizations

## 0.0.32

### Patch Changes

- Added utilities for DOM active element and updated codebase to use it for better realms support

## 0.0.31

### Patch Changes

- Cleanups and Code maintenance

## 0.0.30

### Patch Changes

- Fixed overlay time module inference bug

## 0.0.29

### Patch Changes

- Storage Adapters type safety and key defaults

## 0.0.28

### Patch Changes

- Overlay styling fix and naming convention fixed around codebases

## 0.0.27

### Patch Changes

- Cleaner Loops, Removed off bug and Better API

## 0.0.26

### Patch Changes

- Whitelist and blacklist in module path options

## 0.0.25

### Patch Changes

- Cleanups and bug fixes

## 0.0.24

### Patch Changes

- Types reinforcement and multiple optimizations.

## 0.0.23

### Patch Changes

- Bug fixes and fanout optimized with others

## 0.0.22

### Patch Changes

- Multi-reactor modules formerly called plugins added with cleaner typing all round

## 0.0.21

### Patch Changes

- Standardized overlay and still exploring time travel

## 0.0.20

### Patch Changes

- Features added for seamless dev experience

## 0.0.19

### Patch Changes

- Fixed type issues

## 0.0.18

### Patch Changes

- Prevented Circular Loops in types

## 0.0.17

### Patch Changes

- README update

## 0.0.16

### Patch Changes

- Major implementatioin updates across board, react hooks and plugin architecture.

## 0.0.12

### Patch Changes

- ts fixes and cleanups

## 0.0.11

### Patch Changes

- Fixed bugs and optimization issues

## 0.0.10

### Patch Changes

- Polished adapters and optimized library code

## 0.0.9

### Patch Changes

- Cleanups and maintainance along with API possiblity tests

## 0.0.8

### Patch Changes

- Added Start History to READMEs

## 0.0.7

### Patch Changes

- "Initial documentation pass: Added custom READMEs for Dialog, Input, Toast, Utils, and SIA-Reactor, including API references and architectural paradigms."
