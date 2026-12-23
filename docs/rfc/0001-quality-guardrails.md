# RFC 0001: Quality guardrails for processout.js

| | |
|---|---|
| Status | Draft, for discussion |
| Scope | Tooling, CI, tests and release safety. No change to source structure or the public contract |
| Out of scope | Moving off TS namespaces, `outFile` or ES5. That is the next refactor, and this RFC is what makes it safe |
| Related repos | `checkout-cdn` (builds, hosts and deploys this SDK) |

## TL;DR

processout.js looks guarded but mostly isn't. Lint and tests pass, yet:

- **The build can fail and CI still goes green.** The `build` and `verify` scripts join steps with `&`, not `&&`.
- **There are no tests against what we ship.** Nothing runs against `dist/`.
- **The core public surface has no tests at all.** That covers `processout.ts`, card fields, card form and 3DS, about 4,000 LOC.
- **No browser tests in this repo.**
- **No check stops the public API from changing.**

On top of that, every push to `checkout-cdn` master goes straight to production, which is a single `latest` URL for every merchant.

The plan comes in five phases. Each phase adds value on its own and none of them changes runtime behaviour:

| Phase | What | Effort | Changes `dist`? |
|---|---|---|---|
| **0. Fix the guards we have** | `&&` scripts, `noEmitOnError`, CI on `pull_request`, typecheck, pinned Node, Prettier baseline | ~2 days | No (byte-identical) |
| **1. Freeze the contract** | Snapshot of the public API from `dist`, a `dist` diff on every PR, ES5 and feature checks, size budget, checkout-cdn compatibility | ~1 week | No |
| **2. Lint and types, ratcheted** | Turn rules on with ESLint bulk suppressions; cheap `tsc` flags | ~3 days | No, or only an audited diff |
| **3. Unit tests for the core** | Characterization tests for `Card`, the `ProcessOut` constructor and `apiRequest`, card field messaging, translator | ~1–2 weeks, ongoing | No |
| **4. Playwright e2e** | The real production bundle in Chromium, Firefox and WebKit with mocked backends; nightly sandbox smoke run | ~2 weeks | No |
| **5. Release safety** (checkout-cdn) | Deploy only after tests pass, staging first, immutable versioned URLs, tags and changelog, automatic submodule bump | Separate RFC | — |

**One rule covers every phase:** a tooling PR must leave `dist/` byte-identical. Phase 1 makes CI enforce that.

---

## 1. Context and constraints

### 1.1 How the SDK is built and shipped

- **How the source is written.** It is TypeScript internal namespaces (`module ProcessOut { … }`) linked by `/// <reference>` and concatenated by `tsc --outFile`. The output is ES5, then `uglify-js --ie8`.
- **What we ship.** Two global scripts, `dist/processout.js` and `dist/modal.js`.
- **`modal.js` contains the whole SDK** (707 KB) because `modal.ts` references `../references.ts`.
- **This repo deploys nothing.** `checkout-cdn` has it as a git submodule pinned to a SHA. Today the pin is `ad3d313` (v1.9.21), 35 commits behind master.
  - It runs `yarn build` and copies `dist/*` to S3/CloudFront at `js.processout.com/processout.js` and `/modal.js`.
  - **Only the latest version is served, and every push to checkout-cdn master deploys to production.**
- **checkout-cdn also compiles our TypeScript source into its own `checkout.js`.** That is the `ccfield.html` card field iframe.
  - It uses its own tsconfig (`lib: [dom, es2015]`).
  - Its `src/Field.ts` uses SDK internals: `new ProcessOut(projectID, null)`, `tokenize`, `refreshCVC`, `endpoint`, `Card.*` statics, `CardField.*` type constants, `Message.parseEvent` and `Exception` codes.
  - **So "public contract" also covers internals that checkout-cdn compiles against.**

### 1.2 Constraints

1. **The public contract must not change.** That means:
   - globals on `window`
   - classes, method names and their arity
   - option shapes
   - callback signatures
   - DOM event names and payloads
   - error codes
   - postMessage formats
   - DOM ids, classes and `data-*` attributes we read or write
2. **The source structure stays as it is.** No module system, no bundler swap, no moving files.
3. **Guardrails must not change the shipped bytes** unless the PR says so on purpose.
4. **The repo is public.** CI must work for fork PRs without secrets. Anything that needs sandbox credentials runs only on trusted events (schedule, push to master, `workflow_dispatch`).

---

## 2. Current state (measured at `6ca320c`)

### 2.1 Tooling and CI

| Area | Today | Problem |
|---|---|---|
| `build` script | `build:processout & build:modal && append-version` | **A single `&` hides failures.** We reproduced it: a type error only in the processout project, `yarn build` exits 0, `dist/processout.js` ships unminified (1.0 MB). There is also a race between `append-version` and uglify. |
| `verify` script | `lint & build && test` | **Lint errors don't fail `verify`.** Reproduced with a `debugger;` statement. |
| `noEmitOnError` | not set | `tsc` writes `dist` even when it reports errors |
| Typecheck in CI | none | Only through `build`, which has the masking problem above. Root `tsconfig.json` is never run, and running it would emit `.js` next to the sources. |
| CI triggers | `on: [push]` | **Fork PRs get no build, lint or test.** The only PR check is "version bumped". |
| Node version | No `setup-node`, `.nvmrc`, `engines` or `packageManager` | CI uses whatever Node `ubuntu-latest` has. The README's Node 18.17.1 is below what ESLint 9 needs (≥18.18). |
| Cache | `node_modules` keyed on the lockfile only | When the key misses, a stale prefix-matched cache is restored and installed over |
| Prettier | `format:check` **fails on 89 files** | lint-staged runs only ESLint, so formatting drifts |
| Pre-commit | `lint-staged` plus a full `yarn build` | Slow, and it has the same masking |
| Branch protection | none we could see (API 404) | No required checks |
| Dependencies | 0 runtime deps; **161 dev-dependency advisories** (8 critical) | Mostly fixed by in-range bumps. `uglify-js` is pinned to 3.8.0 (2020). |
| Releases | One git tag ever (`v1.5.1`), no changelog | `SCRIPT_VERSION` is the only marker of a version |

### 2.2 Static analysis

**ESLint passes because 15 rules are switched off.** Counts if they were switched on:

| Rule | Violations | Can we enable it before the refactor? |
|---|---|---|
| no-explicit-any | 335 | Suppress the baseline |
| triple-slash-reference | 235 | **No.** It is how the code is built |
| no-unused-vars | 208 | Suppress the baseline |
| no-var | 199 | Suppress the baseline. **Do not autofix**, see §5.2 |
| prefer-namespace-keyword | 152 | **Yes, autofix.** `module X` and `namespace X` emit identical output |
| no-namespace | 152 | **No.** It is how the code is built |
| no-unused-expressions | 31 | Suppress the baseline |
| prefer-const | 21 | Yes. Check that output is unchanged |
| no-unsafe-function-type | 19 | Suppress the baseline |
| no-case-declarations | 13 | Yes, review by hand |
| no-useless-escape / no-prototype-builtins / no-this-alias / no-empty / ban-ts-comment | 5 / 4 / 3 / 2 / 1 | Yes |

**Type-aware rules:**
- `no-floating-promises`, `no-misused-promises` and `await-thenable` all have **0 violations**, so they can be turned on today for free.
- `no-unsafe-*` has about 800. Leave those for the refactor.

**Extra `tsc` flags** (errors in the processout project):

| Flag | Errors |
|---|---|
| noFallthroughCasesInSwitch | 0 |
| noImplicitReturns | 6 |
| noUnusedLocals | 7 |
| noUnusedParameters | 63 |
| noImplicitThis | 66 |
| noImplicitAny | 167 |
| strictNullChecks | 490 |
| strict | 917 |

### 2.3 Output

| File | Raw | gzip |
|---|---|---|
| `processout.js` | 707 KB | 136 KB |
| `modal.js` | 707 KB | 137 KB |

- **Syntax is valid ES5** (`es-check es5` passes).
- **The runtime APIs are not ES5.** The bundle uses `Map`, `Set`, `Promise`, `startsWith`, `find`, `Array.from` and **`Proxy`** (`src/apm/utils.ts:154,182`). Proxy can't be polyfilled. So `--ie8`/ES5 holds only for syntax.
- checkout-cdn still runs Selenium on IE11 and Firefox 59. **Nobody has written down which browsers we support.**

### 2.4 Tests

**What exists:**
- 14 Vitest files with 426 tests, run in Node.
- Source files are transpiled one at a time and evaluated with `new Function`.
- The harness recreates bundle order by hand with bridge lines like `const { Translations } = ProcessOut;` and stubs real classes.

**Problems:**
- The order is duplicated and breaks silently.
- Stubs drift from the real classes.
- The code runs as ES2020, not the shipped ES5.
- No polyfills are loaded.
- V8 coverage can't map `new Function` code back to `src/`.

**What it reaches:**
- 26 of 127 non-locale files are loaded, about 25% of LOC.
- **Nothing tests:** `processout.ts` (2,002 LOC), `cardfield.ts`, `cardform.ts`, `card.ts` (which checkout-cdn's `Field.ts` depends on), `threeds`, `gatewayrequest`, `dynamic-checkout.ts`, apm `API`/`StateManager`/`Page`, and anything in `dist/`.

**checkout-cdn e2e:**
- Python 2.7, Selenium 3 and BrowserStack, against the live sandbox (prod API with a `test-` project).
- Covers 3DS1, 3DS2, legacy and native APM, CVC refresh, scheme selection and field isolation.
- **Does not cover** Dynamic Checkout, modal.js, Apple Pay, Google Pay, the new APM flow, locales or mobile.
- Three retries per test.

### 2.5 Where regressions have happened

Of the last 200 commits, about 60 are fixes or reverts. Topics in the recent fixes:

| Topic | Fix commits | Examples |
|---|---|---|
| Dynamic Checkout | ~18 | events, opener-loss, Amex/expiry, saved methods, scheme logos |
| Apple Pay / Google Pay session events | several | |
| IE11/ES5 compatibility | 3 | the POCD-348 series |
| APM and native APM | several | phone contract, polling, OTP |
| Headless APM redirect | 1 revert-of-revert | |
| Telemetry, card field events, locales | a few | |

**The test plan below follows this list.**

### 2.6 Bugs found during the analysis (not fixed here)

None of these are fixed in this RFC. Each gets its own ticket, because fixing them changes behaviour.

| # | Finding | Where | Note |
|---|---|---|---|
| B1 | **Custom field event handlers:** only the first handler is called, once for each handler registered | `src/processout/cardfield.ts:485` (`handlers[0]` should be `handlers[i]`) | A real merchant-facing bug. The fix changes behaviour, which is intended. |
| B2 | Parent-side `message` listeners don't check `event.origin` (8 of 9), and outgoing `postMessage` uses `"*"` | `actionhandler.ts:596`, `modal.ts:94`, `cardfield.ts:369,671,741,802`, `messagehub.ts` | **Needs a security review.** A frame on the merchant page could forge `processout.checkout` success or `onPayment`. checkout-cdn's field isolation tests cover the iframe side only. |
| B3 | `modal.js` bundles the whole SDK. Loading both scripts redefines every class, which breaks `instanceof` for objects created earlier. | `src/modal/modal.ts:1` | Shrinking it is a contract question: do merchants use `ProcessOut.*` with only modal.js loaded? |
| B4 | `newModal()` returns `void`, but `modal.ts:46` keeps the result, so the `isDeleted()` guard never runs | `processout.ts:864`, `modal.ts:46` | |
| B5 | `globalthis.polyfill.js` is in neither bundle, but `google-pay.ts:80` uses `window.globalThis` | `src/polyfills`, both tsconfigs | |
| B6 | Accidental top-level globals: `defaultStyles`, `defaultTheme`, `spinnerLoadingAnimation`, plus TS helpers (`__assign` and others) | `dynamic-checkout/styles/default.ts:3`, `nativeapm/config/theme.ts:13,269` | They are now part of the contract by accident. The snapshot in Phase 1 freezes them. |
| B7 | New APM theme and context are singletons. `off()` matches handlers by `toString()`. | `apm/Context.ts`, `apm/events/EventListener.ts:31` | Two APM instances share state, and `off` can remove the wrong handlers. |
| B8 | Dynamic Checkout writes generic ids into the merchant's document (`card-form`, `country-select`, …) | `src/dynamic-checkout/**` | Collision risk. They are contract now, so don't rename them yet. |

---

## 3. Goals and non-goals

**Goals**
- G1. A PR **cannot merge** if it breaks the build, lint, types, tests or formatting, or **changes the public contract without anyone noticing**.
- G2. Every PR shows exactly how the shipped `dist` changes.
- G3. Real-browser e2e on the **exact production bundle**, deterministic and runnable from a fork PR.
- G4. A written browser support matrix, enforced by CI.
- G5. Lint and type rules hold for new code now, and old code is fixed gradually.
- G6. Safety net for the coming refactor: the contract snapshots and e2e must give the same result before and after it.

**Non-goals**
- Fixing B1–B8 as part of this work (they get separate tickets).
- Rewriting the existing unit tests.
- Replacing checkout-cdn's Selenium suite now (see §7.6).
- Moving to ESM, a bundler or `strict` mode.

---

## 4. Phase 0: Fix the guards we have (≈2 days)

Small PRs, each **byte-identical** on `dist` (check by hand with `shasum dist/*` before and after until Phase 1 automates it).

**PR 0.1: scripts**

```jsonc
"build:processout": "tsc -p src/processout && uglifyjs ... -o dist/processout.js",
"build:modal":      "tsc -p src/modal && uglifyjs ... -o dist/modal.js",
"build":      "yarn build:processout && yarn build:modal && yarn append-version",
"build:test": "yarn build:processout && yarn build:modal && yarn append-debug-mode && yarn append-version",
"typecheck":  "tsc -p src/processout --noEmit && tsc -p src/modal --noEmit",
"verify":     "yarn lint && yarn format:check && yarn typecheck && yarn test && yarn build"
```

- Run the builds one after the other. They take about 1.3 s each, so `run-p` isn't worth the complexity.
- Add `"noEmitOnError": true` to both bundle tsconfigs. With it, a failed compile never leaves a stale or unminified `dist`.
- Give root `tsconfig.json` `"noEmit": true`, or delete it if only editors use it. Fix the `lib` mismatch (`es2015` vs `es2016`) by aligning on what checkout-cdn compiles with (`es2015`), so we can't use an API there that checkout-cdn can't compile.

**PR 0.2: CI**
- Trigger on `pull_request` and on `push` to `master`.
- Add `permissions: contents: read`, `concurrency` with cancel-in-progress, and `timeout-minutes`.
- Use `actions/setup-node` with `node-version-file: .nvmrc` and `cache: yarn`. Cache the yarn cache, not `node_modules`, and always run `yarn install --frozen-lockfile`.
- Split into jobs so failures are easy to read: `lint`, `format`, `typecheck`, `test`, `build` (uploads `dist` as an artifact).
- Require a version bump only when shipped code changes (`src/`, the build scripts, `package.json` scripts or tsconfigs). Otherwise a tooling PR would need a fake bump, which changes `SCRIPT_VERSION` in `dist`.

**PR 0.3: Node and package manager**
- `.nvmrc` = **23.7.0**, the version checkout-cdn's build uses for the production bundle. Building like production matters more than being on an LTS for now. Move both repos to the next LTS together.
- `"engines": { "node": ">=22" }` as the minimum developers can use, plus `"packageManager": "yarn@1.22.22"`.
- Update the README.

**PR 0.4: Prettier baseline**
- One commit runs `yarn format`. Add its SHA to `.git-blame-ignore-revs`.
- **Prettier must leave the emitted JS the same:** `removeComments` is on and uglify follows, so whitespace and quote changes have no effect. Verify the `dist` hash anyway.
- Add `prettier --write` to lint-staged and `format:check` to CI.
- Drop `--ignore-path .gitignore` so `.prettierignore` applies.

**PR 0.5: pre-commit**
- Keep only `lint-staged` (ESLint and Prettier on staged files). Typecheck and build run in CI. The hook currently runs a full build on every commit, which makes people use `--no-verify`.

**PR 0.6: dependencies**
- In-range bumps: vite 6.4, vitest 3.2.x, eslint 9.39 (needed for bulk suppressions, §5.1), typescript-eslint, prettier, lint-staged, concurrently. That fixes most of the 161 advisories, and **all of them are dev-only**.
- Bump `uglify-js` only in its own PR, with the `dist` diff reviewed. It changes the output.
- **Pin TypeScript to `~5.9`.** TS 6 deprecates, and TS 7 removes, `outFile`, `target: es5` and `module`-keyword namespaces. Check the exact list against the TS 6 release notes. Until the refactor, a major TS bump is an architecture change, not a dependency bump.
- Add Renovate or Dependabot, grouped and weekly. Never automerge `typescript` or `uglify-js`.

**PR 0.7: repo settings (admin)**
- Branch protection on `master`: require the CI jobs, one approval, an up-to-date branch, and no force push.
- `CODEOWNERS`: SDK team as default. Contract snapshots (Phase 1) need SDK lead approval.

**Exit criteria:** a deliberate type error, lint error or failing test fails both `yarn verify` and CI, and the `dist` hash is unchanged from before Phase 0.

---

## 5. Phase 1: Freeze the contract (≈1 week)

This is the most valuable phase. It turns "the contract shouldn't change" from a reviewer's memory into a failing check.

### 5.1 Public API snapshot, taken from `dist`

A test loads the **built** `dist/processout.js` in a real browser (Playwright Chromium; see Phase 4 for routing) and writes out a sorted JSON description:

- **Globals:** `Object.keys(window)` after loading minus before. This catches B6-style leaks and polyfill side effects, such as new `Array.prototype` members.
- **The `ProcessOut` namespace:** walk each member recursively. Record:
  - kind (class, function, object, primitive)
  - for classes: prototype method names and `fn.length` (arity), plus static members
  - for enums and constants: their values
- **Non-function constants:** event name constants (`DynamicCheckoutEventsUtils`, `NATIVE_APM_EVENTS`, APM event names), `Message` namespaces, Translator error-code keys for every locale, `ActionFlow`/`Flow`/`TokenType`/`OUTCOME` values, `TestModePrefix`, `apiVersion`.
- Do the same for `modal.js`.

Store it as `contract/processout.api.json` and `contract/modal.api.json`. Compare with `toMatchSnapshot` or a plain JSON deep-equal and a readable diff.

**How to update it**
- Changes need an explicit `yarn contract:update`.
- `CODEOWNERS` requires SDK lead approval on `contract/**`.
- Add a PR template checkbox: "Contract change: additive / breaking", with a reason.

**Additive vs breaking**
- **Additions** (a new method or event) are allowed, but they show up in the diff.
- **Removals, renames and arity changes** are breaking, and the CI job comments that on the PR.

**What it doesn't catch: behaviour.** Payload shapes and DOM ids are covered by the e2e in Phase 4.

**Why in the browser and not Node or jsdom:**
- It runs the actual minified ES5 file, with its polyfills and uglify output.
- It needs no new dependency besides Playwright, which Phase 4 brings in anyway.
- It runs in about 2 s on Chromium alone.

### 5.2 `dist` diff on every PR

The CI job builds the base branch and the PR head, then:

- **Byte-compare** `dist/*`. If the PR has the label `tooling-only` (or touches no `src/` files), any difference fails the job.
- Otherwise it posts a **diff of the unminified build** as a PR comment or artifact. Get it from `tsc` with `noEmitOnError` and no uglify.
  - This catches unintended output changes from refactors, dependency bumps and "harmless" lint autofixes. An example is `no-var` autofix inside loop closures (see `src/modal/modal.ts`'s `for (var i …)` closure). If tsc ever emits block scoping differently, that is a behaviour change.

This is also the safety mechanism for Phase 2: an autofix PR must show an empty or fully explained diff.

### 5.3 Output and browser-support checks

- `es-check es5 dist/*.js` is the syntax floor. It enforces what POCD-348 had to fix by hand.
- **Runtime feature allowlist.** Run `es-check es5 --checkFeatures` (or `eslint-plugin-compat` with a browserslist) against a baseline of APIs **already used today**: `Map`, `Set`, `Promise`, `Proxy`, `Intl` and others. A *new* API outside the allowlist fails CI until someone decides it is acceptable.
- **Write down the support matrix.** This is a decision for the team (see Q1). Our proposal:
  - **Core** (card fields, tokenize, 3DS, modal): stays at ES5 runtime, to match checkout-cdn's IE11 run.
  - **Dynamic Checkout, native APM and the new APM**: evergreen browsers plus the last two Safari/iOS versions. They already need `Proxy`, `Promise` and `Map`.
  - Put the matrix in the README as `.browserslistrc` and use it in the checks above.
- **Size budget.** A gzip size check (`size-limit` or a 10-line script) with the current size plus 2%. If the budget is exceeded, the PR needs an explicit change to the budget file.

### 5.4 checkout-cdn compatibility

checkout-cdn compiles our sources with **its** tsconfig and calls our internals. Two layers:

1. **In this repo (public, fork-safe):**
   - A `typecheck:cdn` job compiles `src/references.ts` with a copy of checkout-cdn's compiler options (`target es5`, `lib [dom, es2015]`, `module system`, `outFile`, `noEmit`).
   - A small **`contract/cdn-internals.json`** snapshot lists the members `Field.ts` uses: `Card.*` statics, `CardField` constants, `Message.parseEvent`, `ProcessOut#tokenize/refreshCVC/endpoint/getProjectID`, and the `Exception` codes. These are added to the §5.1 snapshot and marked "internal but load-bearing".
2. **In checkout-cdn (internal, has secrets):**
   - A workflow, nightly and on `repository_dispatch` from our master, moves the submodule to processout.js `master`.
   - It then runs `make build` and its unit and e2e suites, and **opens the "bump pojs" PR automatically** when everything passes.
   - This replaces the manual bump and shows breakage within a day instead of at release time.

### 5.5 Tests on the `postMessage` protocol

- Add a typed list of every `{namespace, action}` pair in each direction (inventory in Appendix A).
- It goes in the contract snapshot and is shared with checkout-cdn's `Field.ts`, so the two sides can't silently drift.
- The ccfield fixture in Phase 4 is checked against the same list.

**Exit criteria:**
- Renaming any exported member, changing an event name or removing an error-code key fails CI.
- The `dist` diff shows up on every `src/` PR.
- An ES2017+ API in core fails CI.

---

## 6. Phase 2: Lint and types, ratcheted (≈3 days)

### 6.1 ESLint

- Update ESLint to ≥9.24 and use **bulk suppressions** (`eslint --suppress-all` writes `eslint-suppressions.json`).
  - Every rule is set to `error`.
  - Existing violations are recorded per file.
  - **New** violations fail.
  - When a violation is fixed, run `eslint --prune-suppressions` so the count can only go down.
- Which rules go on, and how:

| Rule | How |
|---|---|
| `prefer-namespace-keyword` | **Autofix now**. Emit is identical, and it is required for TS 6 anyway |
| `prefer-const`, `no-empty`, `no-useless-escape`, `no-prototype-builtins`, `no-this-alias`, `ban-ts-comment`, `no-case-declarations` | **Fix now** (≈50 sites), one PR per rule, `dist` diff checked |
| `no-var`, `no-explicit-any`, `no-unused-vars`, `no-unused-expressions`, `no-unsafe-function-type` | Suppression baseline. **No `no-var` autofix**: ES5 downlevelling of `let` in loop closures changes the emitted code. Fix them by hand during the refactor. |
| `triple-slash-reference`, `no-namespace` | Stay off until the refactor. They describe the architecture. |
| `@typescript-eslint/no-floating-promises`, `no-misused-promises`, `await-thenable` | **Turn on now** (0 violations). They need type-aware linting, about 2 s. |
| Add: `no-restricted-globals` / `no-restricted-properties` | Ban `postMessage(..., "*")` in new code and require an origin check in new `message` listeners (guards B2 until the fix lands). Ban `console.log` outside debug paths. |
| Add: `eslint-plugin-compat` | Feeds the support matrix in §5.3 |

### 6.2 `tsc` flags
- Turn on now: `noFallthroughCasesInSwitch` (0), `noImplicitReturns` (6), `noUnusedLocals` (7). That is about 13 fixes, each shown in the `dist` diff.
- **Leave for the refactor:** `noImplicitAny` (167), `strictNullChecks` (490), `strict` (917). With `outFile` there are no per-file overrides, so they are all-or-nothing. After the refactor to modules, `strict` can be enabled module by module.

---

## 7. Phase 3 and Phase 4: Tests

### 7.1 Test layers

| Layer | Tool | Runs against | What it's for | When |
|---|---|---|---|---|
| Unit (existing) | Vitest, Node, `loadNamespace` | Single source files | Pure helpers: DC events, translations, pollers | Every PR |
| **Unit (new): bundle-level** | Vitest + `happy-dom`, loading the **unminified test build** of the bundle | The whole `ProcessOut` namespace from a real build | Characterization tests for the core with no hand-ordered bridges | Every PR |
| **Contract** | Playwright, Chromium | `dist/*.js` (production build) | §5.1 snapshots | Every PR |
| **E2E (mocked)** | Playwright, 3 engines and 2 mobile profiles | `dist/processout.js` served at `https://js.processout.com/processout.js` | User flows, events, DOM contract | Every PR |
| **E2E (sandbox smoke)** | Playwright | Real `processout.ninja` or sandbox, real ccfield | Catches drift between mocks and the real backend or iframe | Nightly, and before a CDN bump |
| Legacy browsers (existing) | checkout-cdn Selenium/BrowserStack | checkout-cdn build | IE11, old Firefox/Safari | checkout-cdn CI |

### 7.2 Phase 3: bundle-level unit tests

- **Add `build:unit`**: `tsc -p src/processout --outFile .tmp/processout.unit.js --sourceMap` with no uglify, and `DEBUG` appended.
  - A Vitest `setupFiles` evaluates it in a `happy-dom` window, using `vm.runInContext` with a filename so source maps and coverage work.
  - Tests use `window.ProcessOut` exactly as a merchant would.
  - This replaces the manual chunk ordering for new tests. Old tests stay until someone touches them.
- **Coverage:** `@vitest/coverage-istanbul` or v8 with source maps. **Check in a spike that coverage maps back to `src/`.** Report it on PRs but don't enforce a threshold at first. After the first characterization round, add a ratchet: coverage can't go down.
- **Characterization tests to write first.** They pin down behaviour as it is today, quirks included. When a test hits a bug (for example B1), assert the current behaviour, add a `// BUG: <ticket>` comment, and fix it separately.
  1. `Card`, `Expiry`, `CardHolder` statics: scheme detection, Luhn, IIN6 and IIN8, formatting, expiry parsing. Pure functions, used by checkout-cdn's `Field.ts`, and cheap to test with tables.
  2. `ProcessOut` constructor:
     - host detection for `com`, `ninja` and `dev`
     - the `not-hosted`, `missing-project-id` and `resource.invalid-type` errors
     - sandbox from `test-`
     - `DEBUG_HOST`
  3. `apiRequest`:
     - headers duplicated into `x-*` query params, `legacyrequest`
     - `API-Version` and `ProcessOut-JS-Version`
     - retries, timeout and the `XDomainRequest` path
     - `ApiRequestError` mapping
  4. `Translator` and `Exception`: every locale has every key, and the fallbacks work.
  5. `CardField` and `CardForm` messaging against a fake iframe `contentWindow`: `setup`, `validate`, `tokenize`, `refresh-cvc` round trips, event fan-out (pins B1), `destroy`.
  6. `ActionHandler`: iframe, popup and new-tab flows, popup blocked, cancel, and the message handling for `success`, `canceled`, `none` and `error`.
  7. `handleInvoiceAction` / `makeCardPayment` / `initiateThreeDS` URL building and the sequence of callbacks.
  8. Native APM and new APM state machines (`StateManager`, polling timeouts).

### 7.3 Phase 4: Playwright e2e, the main idea

**Serve the production bundle from its production URL, inside the test.** Fixture pages include `<script src="https://js.processout.com/processout.js">`. Playwright's `page.route` answers that URL with the local `dist/processout.js`. Then:

- The **real non-DEBUG production build** runs. Host detection, the `not-hosted` check, telemetry and uglify output all behave exactly as in production.
- Every `api.`, `checkout.` and `js.processout.com` request can be intercepted.
- **Default deny:** `context.route('**/*', abort)` first, then allow-list per test. Tests can't reach production by mistake, and a new network call the SDK makes shows up as a failing test.

**Layout** (new top-level `e2e/`; `src/` untouched):

```
e2e/
  playwright.config.ts
  fixtures/
    pages/            # card-form.html, dynamic-checkout.html, native-apm.html, apm.html, modal.html, threeds-return.html
    iframes/          # ccfield.html, messagehub.html: protocol fixtures (see 7.4)
    api/              # JSON responses: invoices, gateway-configurations, native-payment, apm-payment, cards
  support/
    sdk.ts            # routes js.processout.com/{processout,modal}.js → dist, assets → src/assets or stubs
    network.ts        # default-deny + allow-list helpers, request recorders for assertions
    events.ts         # collects window CustomEvents (processout_dynamic_checkout_*, processout_native_apm_*)
    wallets.ts        # fake ApplePaySession (addInitScript), fake google.payments.api.PaymentsClient
  specs/
    contract.spec.ts
    smoke.spec.ts
    card-form.spec.ts
    dynamic-checkout/*.spec.ts
    native-apm.spec.ts
    apm.spec.ts
    threeds.spec.ts
    modal.spec.ts
    wallets.spec.ts
  sandbox/            # nightly only, needs secrets
```

**Fixture pages** are copies of `examples/*`, adjusted to:
- load the SDK from the production URL
- read project and invoice IDs from the query string

The existing `examples/` stay as the manual sandbox playground.

**Config sketch:**

```ts
projects: [
  { name: "contract", testMatch: /contract\.spec/, use: devices["Desktop Chrome"] },
  { name: "chromium", use: devices["Desktop Chrome"] },
  { name: "firefox",  use: devices["Desktop Firefox"] },
  { name: "webkit",   use: devices["Desktop Safari"] },
  { name: "mobile-safari", use: devices["iPhone 14"], grep: /@mobile/ },
  { name: "mobile-chrome", use: devices["Pixel 7"],   grep: /@mobile/ },
],
webServer: { command: "yarn e2e:serve", url: "http://localhost:4173" },  // static server for e2e/fixtures
retries: process.env.CI ? 1 : 0,   // one retry, and report flaky tests; don't hide them
use: { trace: "retain-on-failure", video: "retain-on-failure" },
```

CI runs `build` once, shares `dist` as an artifact, and shards the e2e job by project. Install browsers with `npx playwright install --with-deps` and a cache keyed on the Playwright version.

### 7.4 The card field iframe problem

`ccfield.html` and `messagehub.html` are **in checkout-cdn, not here**. The card form flow tokenizes *inside* that iframe.

**Plan, PR and nightly together:**

- **On PRs:** route `https://js.processout.com/ccfield.html` and `/messagehub.html` to **protocol fixtures**: small pages that implement the `processout.field` and `processout.message-hub` protocol in Appendix A.
  - They answer `setup`, `validate` and `tokenize` with scripted results, and make the `POST /cards` call the real iframe makes, so the request shape can be asserted.
  - This is possible because the parent checks only `namespace` and `frameID` (`cardfield.ts:304-314`).
  - **Watch out:** Dynamic Checkout's card listener checks `e.origin === endpoint("js","")` (`card.ts:701`). Fixtures must be served *from* `https://js.processout.com`, which the routing does.
- **Drift control:** the fixtures read the protocol list from §5.5. The **nightly sandbox suite** runs the same card-form specs against the real iframe on `processout.ninja`, so a difference between fixture and reality shows up within a day.
- Later, for discussion: checkout-cdn could publish `ccfield.html` and `checkout.js` as a versioned artifact that we download in CI, instead of writing a fixture by hand.

### 7.5 First scenarios, in order of value (based on §2.5)

| # | Spec | Covers | Needs |
|---|---|---|---|
| 1 | `smoke` (all engines) | Script loads without errors. `window.ProcessOut` exists, `SCRIPT_VERSION` is set, the `not-hosted` error fires when loaded from a non-PO origin, the host is right for com/ninja/dev, `test-` → sandbox, **no unexpected network calls**, a thrown error reaches telemetry. | Route only |
| 2 | `dynamic-checkout/*` | Render from a mocked invoice. Payment method list and overrides, locale switching, saved methods and the delete-token request, APM redirect → capture → success, opener-loss, poller, cancel and error views. **Assert the full `processout_dynamic_checkout_*` event sequence and payloads** (the biggest regression area). | Invoice fixtures, asset routing |
| 3 | `card-form` | `setupForm` → validate → tokenize → `POST cards` body. Scheme selection, IIN8 exposure, CVC refresh. Error-code mapping. Custom event fan-out (B1, with the current behaviour pinned). | ccfield/messagehub fixtures |
| 4 | `threeds` / action handler | Route `checkout.processout.com/*` to a fixture that posts `processout.checkout` `success`/`canceled`/`error`. Iframe, popup and new-tab flows, popup blocked, fingerprint timeout. | Fixture page |
| 5 | `wallets` @mobile | Google Pay with a stubbed `pay.js`. Apple Pay with an injected `ApplePaySession` and mocked `applepay/available` and `applepay/sessions`. Availability, button render, session events. | `wallets.ts` |
| 6 | `native-apm` | Form → submit → pending (QR, customer instructions) → capture → success, plus input errors. `processout_native_apm_*` events. | Fixtures; stub showdown/qrcode |
| 7 | `apm` (new) | Step forms, polling sequence, timeout and cancel, phone input, headless redirect (the revert-of-revert area). | Sequenced mocks; block fonts and cdnjs |
| 8 | `modal` | `.processout-modal-button` discovery, the `check`/`launch` handshake, `onPayment` and `onPaymentError` callbacks. | `checkout.*` fixture |
| 9 | `sandbox/*` (nightly) | Real tokenization and 3DS2 challenge and frictionless (test cards `4000000000000101` and `4000000000003063`) against the real ccfield. The invoice is created in setup through a server-side helper, using checkout-cdn's proxy-and-allowlist pattern so the key never reaches the page. | Secrets; schedule-only workflow |

Also add a **visual check** of the Dynamic Checkout default theme and native APM default theme: `toHaveScreenshot`, Chromium only, with a tolerance. Merchants restyle these, and CSS regressions have happened.

### 7.6 Relationship with checkout-cdn's Selenium suite

- **Keep it for now.** It is the only thing that runs real IE11 and old Firefox/Safari, and Playwright can't.
- After Phase 4 #3, #4 and #9 are stable for a month, propose to checkout-cdn:
  - drop the scenarios Playwright now covers
  - shrink Selenium to a legacy-browser smoke run that depends on the support matrix decision (Q1)

---

## 8. Phase 5: Release safety (checkout-cdn; separate RFC)

This isn't in this repo, but it is where the remaining risk to merchants sits. Proposed direction:

1. **Deploy only after tests pass.** `deploy.yaml` should `needs:` the test workflow (today they run in parallel on the same push).
2. **Staging first.** Master deploys to `js.processout.ninja` automatically. Production is promoted from the **same built artifact** after the nightly sandbox suite passes, or manually, instead of rebuilding from source.
3. **Immutable versioned URLs.** Publish `/v{version}/processout.js` next to `/processout.js` with long cache headers. Then:
   - rollback means copying a known-good object, not rebuilding
   - support can reproduce exactly what a merchant got
   - merchants who want to pin a version can
4. **Tags and changelog.**
   - Replace the "version bumped" check with Changesets (or Conventional Commits and release-please) in this repo. Each PR declares patch, minor or major plus a changelog line. A release PR makes the tag and `CHANGELOG.md`.
   - **Major is reserved for contract breaks** (§5.1), so the contract snapshot and semver point the same way.
5. **Automatic submodule bump** (§5.4) with the bundle diff and changelog in the PR body.
6. Later: a gradual rollout of `latest` (canary by CloudFront behaviour or a percentage), with telemetry error rate as the guard. `TelemetryClient` already exists.

---

## 9. Rollout plan and owners

| Week | Deliverables | Owner |
|---|---|---|
| 1 | Phase 0: PRs 0.1–0.7 | SDK team (0.7 needs a repo admin) |
| 2 | Phase 1: contract snapshot, `dist` diff job, es-check and feature allowlist, size budget, `typecheck:cdn` | SDK team |
| 2 | Phase 1.4.2 (checkout-cdn auto-bump workflow) | SDK team and checkout-cdn owners |
| 3 | Phase 2 (ESLint suppressions, quick fixes, tsc flags), Playwright scaffold, smoke spec | SDK team |
| 3–5 | Phase 4 specs #2–#8. Phase 3 characterization tests #1–#4 alongside. | SDK team, ~1 engineer |
| 5 | Nightly sandbox suite (#9) and secrets setup | SDK team and platform |
| 6+ | Phase 5 RFC in checkout-cdn. Fix B1–B8 one by one, now covered by tests. Start the refactor RFC. | — |

**What we measure:**
- Time for CI to go red on a deliberately broken PR (target: every check category fails).
- Number of contract snapshot changes per month.
- E2E flake rate (target <1%; quarantine anything above).
- Coverage trend.
- Lint suppression count (goes down only).
- Production incidents traced to processout.js.

**Risks**

| Risk | Mitigation |
|---|---|
| A tooling PR changes the shipped bytes | Byte-identical `dist` rule, enforced in §5.2 |
| Fixture drift (ccfield, API JSON) gives false confidence | Nightly sandbox suite. A shared protocol list. API fixtures recorded from sandbox responses, with the recording date in the file. |
| Flaky e2e erodes trust | Default-deny network, no real timers where they can be avoided (`page.clock`), one retry with flaky reporting, a quarantine tag |
| Snapshot fatigue ("just update the snapshot") | CODEOWNERS on `contract/**`. The bot comment classifies each change as additive or breaking. |
| CI time grows | Build once and share the artifact. Shard e2e by project. The contract job runs on Chromium only. Target <8 min for a whole PR run. |
| Secrets exposed through fork PRs | Sandbox jobs only on `schedule`, `workflow_dispatch` and `push` to master, never on `pull_request_target` |

---

## 10. Open questions

1. **Support matrix.** Do we still promise IE11 (and Firefox 59 or Safari 11) for the core card flow? The new APM already can't run there (`Proxy`). This decides what es-check enforces and what Selenium keeps testing.
2. **Is modal.js standalone?** Do merchants use `ProcessOut.*` with only `modal.js` loaded? The answer decides whether B3 (shrinking modal.js) is a contract change. We can check through CDN logs and referrers or telemetry.
3. **Accidental exports** (§2.6 B6 and Appendix B). Should we freeze them in the snapshot as "public, deprecated", or classify some as internal-only? Freezing is the safe default.
4. **ccfield source.** Can checkout-cdn publish `ccfield.html`, `messagehub.html` and `checkout.js` as a CI artifact we can download, so we don't keep hand-written fixtures?
5. **Sandbox account.** Which sandbox project and credentials does the nightly suite use? Should we share checkout-cdn's `PO_TEST_PROJECT_*`, or have a project of our own for isolation?
6. **Release tooling.** Changesets or release-please? Who owns the release PR?
7. **B2 (postMessage origin checks).** Open a security ticket now, or wait until the e2e from Phase 4 can cover the fix?

---

## Appendix A: Cross-window protocol inventory

Messages are JSON strings: `{namespace, action, frameID?, formID?, projectID?, messageID?, data, errorCode?, errorMessage?}` (`src/processout/message.ts`).

| Namespace | Parent → frame | Frame → parent |
|---|---|---|
| `processout.field` (`js.<host>/ccfield.html`) | `setup`, `resize`, `update`, `registerEvent`, `blur`, `focus`, `validate`, `tokenize`, `refresh-cvc` | `alive`, `ready`, `inputEvent`, `mouseEnterEvent`, `mouseLeaveEvent`, `focusEvent`, `blurEvent`, `next`, `event`, `resize`, plus replies to validate, tokenize and refresh-cvc |
| `processout.message-hub` (`js.<host>/messagehub.html`) | `get`, `set` | `ready`, `value` |
| `processout.modal` (`checkout.<host>/<proj>/oneoff?...`) | `check`, `launch` | `openModal`, `closeModal`, `error`, `onPayment`, `onPaymentError` |
| `processout.checkout` (action handler, 3DS) | — | `success`, `canceled`, `none`, `error` |

## Appendix B: Public surface (summary; the full list is generated by §5.1)

- **Documented:**
  - `new ProcessOut.ProcessOut(projectID, resourceID?)` with `setupForm`, `setupFormCVC`, `tokenize`, `refreshCVC`, `makeCardPayment`, `makeCardToken`, `handleAction`, `handleInvoiceAction*`, `handleCustomerTokenAction*`, `fetchGatewayConfigurations`, `getCardInformation`, `fetchActiveInstallmentPlans`, `incrementAuthorizationAmount`, `newModal`, `setupNativeApm`, `apm.{authorization,tokenization}`, `setupDynamicCheckout`, `applePay.*`, `threeDS.authenticate`
  - `CardForm`, `CardField` and their options and styles
  - `Modal`
  - `NativeApm`, `DynamicCheckout`, `APMImpl`
- **Events:**
  - `processout_dynamic_checkout_*`: 22 events
  - `processout_native_apm_*`: 7 events
  - the new APM emitter: 16 event types plus `*`
- **Errors:** 80 English Translator keys (`card.*`, `customer.*`, `gateway.*`, `payment.*`, `request.*`, `processout-js.*`, `applepay.*`, `three-d-s-2.*`, `resource.*`), plus `invalid_request` and `processout-js.internal-error`, which have no translation.
- **DOM:**
  - `.processout-modal-button`
  - `[data-processout-input=cc-number|cc-exp|cc-exp-month|cc-exp-year|cc-cvc]`, `data-processout-placeholder`
  - `processout-input-focused`, `#processoutjs-action-modal`, `#processoutjs-fingerprint-wrapper`, `#processout-message-hub`
  - about 130 classes prefixed `dco-*`, `native-apm-*` and `processout-*`
  - the Dynamic Checkout ids in B8
- **Accidentally public:**
  - every namespace export, including views, utils, `Translations`, locale objects (`ProcessOut.en`), `DynamicCheckoutEventsUtils`, `StateManager`, `APIImpl`, `MessageHub`, `TelemetryClient`
  - the top-level `defaultStyles`, `defaultTheme`, `spinnerLoadingAnimation`
  - the TS helpers
  - the prototype polyfills
- **Load-bearing internals for checkout-cdn:** see §5.4.
