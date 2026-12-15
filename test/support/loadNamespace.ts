import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import * as ts from "typescript"

/**
 * The SDK sources use the TypeScript internal-namespace style
 * (`module ProcessOut { export function ... }`) and are shipped as a single
 * global bundle via `tsc --outFile`. That means they expose nothing to ES
 * module `import`, so we cannot import the helpers directly.
 *
 * Instead, we transpile the real source file and evaluate it in an isolated
 * function scope, returning the resulting `ProcessOut` namespace object. A
 * `navigator` implementation is injected so locale-dependent helpers are
 * deterministic regardless of the machine running the tests.
 *
 * This exercises the exact source that ships — no re-implementation, no
 * test-only hooks baked into the production files.
 */

const compiledCache = new Map<string, string>()

function compile(relativePath: string): string {
  const absolute = resolve(process.cwd(), relativePath)
  if (!compiledCache.has(absolute)) {
    const source = readFileSync(absolute, "utf8")
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    })
    compiledCache.set(absolute, outputText)
  }
  return compiledCache.get(absolute)!
}

export interface FakeNavigator {
  language?: string
  languages?: string[]
  userLanguage?: string
}

/**
 * Load `src/apm/utils.ts` and return its `ProcessOut` namespace, with the
 * given `navigator` shim visible to the module's code.
 */
export function loadApmUtils(navigator: FakeNavigator = {}): Record<string, any> {
  const js = compile("src/apm/utils.ts")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function("module", "exports", "navigator", `${js}\nmodule.exports = ProcessOut;`)
  run(moduleShim, moduleShim.exports, navigator)
  return moduleShim.exports
}

/**
 * Dynamic Checkout locale files and the `ProcessOut` const each one exports.
 * The two differ only where the tag is not a valid identifier (zh-cn → zhCN).
 */
export const LOCALES = [
  { file: "ar", name: "ar" },
  { file: "bg", name: "bg" },
  { file: "bn", name: "bn" },
  { file: "cs", name: "cs" },
  { file: "da", name: "da" },
  { file: "de", name: "de" },
  { file: "el", name: "el" },
  { file: "en", name: "en" },
  { file: "es", name: "es" },
  { file: "fi", name: "fi" },
  { file: "fr", name: "fr" },
  { file: "he", name: "he" },
  { file: "hi", name: "hi" },
  { file: "id", name: "id" },
  { file: "it", name: "it" },
  { file: "ja", name: "ja" },
  { file: "kn", name: "kn" },
  { file: "ko", name: "ko" },
  { file: "nb", name: "nb" },
  { file: "nl", name: "nl" },
  { file: "pl", name: "pl" },
  { file: "pt", name: "pt" },
  { file: "ro", name: "ro" },
  { file: "ru", name: "ru" },
  { file: "sv", name: "sv" },
  { file: "ta", name: "ta" },
  { file: "te", name: "te" },
  { file: "th", name: "th" },
  { file: "tr", name: "tr" },
  { file: "uk", name: "uk" },
  { file: "vi", name: "vi" },
  { file: "zh-cn", name: "zhCN" },
  { file: "zh-tw", name: "zhTW" },
]

export interface CapturedEvent {
  type: string
  detail: any
}

export interface DynamicCheckoutNamespace {
  namespace: Record<string, any>
  dispatchedEvents: CapturedEvent[]
}

/**
 * Load the Dynamic Checkout locale/config/event helpers and return the resulting
 * `ProcessOut` namespace, plus the list of events the code dispatched.
 *
 * Each file is transpiled in isolation, so cross-file references (a locale const
 * used by `Translations`, `Translations` used by `getStatusMessage`) compile to
 * bare identifiers rather than `ProcessOut.x`. The bridge lines below re-expose
 * the namespace members under those names, in the same order the real
 * `tsc --outFile` bundle concatenates them.
 */
export function loadDynamicCheckout(extraChunks: string[] = []): DynamicCheckoutNamespace {
  return runDynamicCheckout(extraChunks)
}

/**
 * Same as `loadDynamicCheckout`, plus the payment method button components (card, APMs, saved
 * payment methods). They build their UI on construction, so a `document` (see `createFakeDocument`)
 * must be provided.
 */
export function loadDynamicCheckoutPaymentMethods(
  document: Record<string, any>,
): DynamicCheckoutNamespace {
  return runDynamicCheckout(
    [
      compile("src/dynamic-checkout/config/assets.ts"),
      `const { TRASH_ICON } = ProcessOut;`,
      compile("src/nativeapm/utils/events.ts"),
      `const { NATIVE_APM_EVENTS } = ProcessOut;`,
      // Core SDK class the saved APM button constructs; not part of the Dynamic Checkout bundle.
      `function ActionHandlerOptions(flow, gatewayLogo) { this.flow = flow; this.gatewayLogo = gatewayLogo; }`,
      compile("src/dynamic-checkout/utils/elements.ts"),
      `const { HTMLElements } = ProcessOut;`,
      compile("src/dynamic-checkout/utils/opener-loss.ts"),
      compile("src/dynamic-checkout/utils/opener-loss-flow.ts"),
      `const { DynamicCheckoutOpenerLossUtils, DynamicCheckoutOpenerLossFlow } = ProcessOut;`,
      compile("src/dynamic-checkout/elements/payment-method-button.ts"),
      compile("src/dynamic-checkout/elements/saved-payment-method-button.ts"),
      `const { PaymentMethodButton, SavedPaymentMethodButton } = ProcessOut;`,
      compile("src/dynamic-checkout/payment-methods/card.ts"),
      compile("src/dynamic-checkout/payment-methods/apm.ts"),
      compile("src/dynamic-checkout/payment-methods/native-apm.ts"),
      compile("src/dynamic-checkout/payment-methods/saved-card.ts"),
      compile("src/dynamic-checkout/payment-methods/saved-apm.ts"),
    ],
    document,
  )
}

function runDynamicCheckout(
  extraChunks: string[],
  document?: Record<string, any>,
): DynamicCheckoutNamespace {
  const chunks = [
    ...LOCALES.map(locale => compile(`src/dynamic-checkout/locales/${locale.file}.ts`)),
    `const { ${LOCALES.map(locale => locale.name).join(", ")} } = ProcessOut;`,
    compile("src/dynamic-checkout/utils/translations.ts"),
    `const { Translations } = ProcessOut;`,
    compile("src/dynamic-checkout/utils/status-messages.ts"),
    compile("src/dynamic-checkout/config/payment-config.ts"),
    compile("src/dynamic-checkout/utils/events.ts"),
    `const { DynamicCheckoutEventsUtils } = ProcessOut;`,
    // Core SDK types the Google Pay client constructs; not part of the Dynamic Checkout bundle.
    `const TokenType = { GooglePay: "googlepay" };`,
    `function PaymentToken(type, token) { this.type = type; this.token = token; }`,
    compile("src/dynamic-checkout/clients/google-pay.ts"),
    compile("src/dynamic-checkout/clients/apple-pay.ts"),
    ...extraChunks,
  ]

  const dispatchedEvents: CapturedEvent[] = []

  function FakeCustomEvent(this: any, type: string, init: any) {
    this.type = type
    this.detail = init ? init.detail : undefined
  }

  const windowShim = {
    CustomEvent: FakeCustomEvent,
    dispatchEvent: (event: CapturedEvent) => {
      dispatchedEvents.push(event)
      return true
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  }

  const moduleShim = { exports: {} as Record<string, any> }
  // Only shadow the global `document` when one is given, so tests can still stub it themselves
  const params = ["module", "exports", "window", "CustomEvent", ...(document ? ["document"] : [])]
  const run = new Function(...params, `${chunks.join("\n")}\nmodule.exports = ProcessOut;`)
  run(moduleShim, moduleShim.exports, windowShim, FakeCustomEvent, document)

  return { namespace: moduleShim.exports, dispatchedEvents }
}

/**
 * Load the core Apple Pay session class and its wrapper and return their `ProcessOut`
 * namespace. `ApplePaySession` is the browser global the SDK wraps, so tests inject a fake.
 */
export function loadApplePay(ApplePaySession: unknown): Record<string, any> {
  const js = [
    // Core SDK exception; the real one pulls in the translator.
    `function Exception(code, message) { this.code = code; this.message = message; }`,
    compile("src/processout/applepay.ts"),
    `const { ApplePay } = ProcessOut;`,
    compile("src/processout/applepay-wrapper.ts"),
  ].join("\n")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "ApplePaySession",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, { location: { hostname: "merchant.test" } }, ApplePaySession)
  return moduleShim.exports
}

/**
 * Load `src/processout/telemetry.ts` and return its `ProcessOut` namespace.
 */
export function loadTelemetry(): Record<string, any> {
  const js = compile("src/processout/telemetry.ts")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function("module", "exports", `${js}\nmodule.exports = ProcessOut;`)
  run(moduleShim, moduleShim.exports)
  return moduleShim.exports
}

/**
 * Load the native APM customer instructions helper (with `StylesUtils`, which it uses) and return its
 * `ProcessOut` namespace. `document` and `window` are injected so the DOM helpers run without a browser.
 */
export function loadNativeApmCustomerInstructions(
  document: Record<string, any>,
  window: Record<string, any>,
): Record<string, any> {
  const js = [
    compile("src/nativeapm/utils/styles.ts"),
    `const { StylesUtils } = ProcessOut;`,
    compile("src/nativeapm/views/customer-instructions.ts"),
  ].join("\n")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "document",
    "window",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, document, window)
  return moduleShim.exports
}

export interface FakeElement {
  tagName: string
  attributes: Record<string, string>
  style: Record<string, unknown>
  children: FakeElement[]
  setAttribute(name: string, value: string): void
  appendChild(child: FakeElement): void
}

/**
 * Load `src/processout/actionhandler.ts` with a minimal DOM shim that records
 * every element the handler creates, so tests can inspect iframe attributes.
 */
export function loadActionHandler(): {
  namespace: Record<string, any>
  createdElements: FakeElement[]
  messageListeners: Array<(event: { data: string }) => void>
} {
  const messageListeners: Array<(event: { data: string }) => void> = []
  const createdElements: FakeElement[] = []
  const makeElement = (tagName: string): FakeElement => {
    const el: FakeElement = {
      tagName,
      attributes: {},
      style: {},
      children: [],
      setAttribute(name, value) {
        el.attributes[name] = value
      },
      appendChild(child) {
        el.children.push(child)
      },
    }
    createdElements.push(el)
    return el
  }
  const documentShim = { createElement: makeElement, createEvent: () => ({ initEvent() {} }) }
  const windowShim = {
    addEventListener(type: string, listener: (event: { data: string }) => void) {
      if (type === "message") messageListeners.push(listener)
    },
    dispatchEvent() {},
    focus() {},
  }
  const translatorShim = { translateMessage: (_key: string, fallback: string) => fallback }

  const js = [
    compile("src/processout/message.ts"),
    `const { Message } = ProcessOut;`,
    compile("src/processout/actionhandler.ts"),
  ].join("\n")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "document",
    "window",
    "navigator",
    "Translator",
    // Stand-ins for the core SDK classes the handler uses at run time (listenEvents, errors).
    `class MessageHub { constructor() {} }\nfunction Exception(code, message) { this.code = code; this.message = message; }\n${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, documentShim, windowShim, { userAgent: "" }, translatorShim)
  return { namespace: moduleShim.exports, createdElements, messageListeners }
}

/**
 * Load `src/dynamic-checkout/utils/opener-loss.ts` and return its `ProcessOut` namespace.
 * `window` and `navigator` are injected so the telemetry fields are deterministic.
 */
export function loadOpenerLoss(
  windowShim: unknown = { location: { host: "merchant.test" } },
  navigatorShim: unknown = { userAgent: "test-agent" },
): Record<string, any> {
  const js = compile("src/dynamic-checkout/utils/opener-loss.ts")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "navigator",
    "document",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, windowShim, navigatorShim, undefined)
  return moduleShim.exports
}

/**
 * Load `src/dynamic-checkout/utils/transaction-poller.ts` and return its `ProcessOut` namespace.
 */
export function loadTransactionPoller(): Record<string, any> {
  const js = compile("src/dynamic-checkout/utils/transaction-poller.ts")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function("module", "exports", `${js}\nmodule.exports = ProcessOut;`)
  run(moduleShim, moduleShim.exports)
  return moduleShim.exports
}

/**
 * Load the opener-loss flow on top of the Dynamic Checkout events. Views are stubbed with classes
 * that record their name, so tests can assert which view is shown without a DOM.
 */
export function loadOpenerLossFlow(): DynamicCheckoutNamespace {
  const viewStub = (name: string) =>
    `var ${name} = function () { this.element = { view: "${name}", args: Array.prototype.slice.call(arguments) } };`
  return loadDynamicCheckout([
    viewStub("DynamicCheckoutPaymentAwaitingConfirmationView"),
    viewStub("DynamicCheckoutPaymentCancelledView"),
    viewStub("DynamicCheckoutPaymentSuccessView"),
    viewStub("DynamicCheckoutPaymentInfoView"),
    viewStub("DynamicCheckoutPaymentErrorView"),
    viewStub("DynamicCheckoutPaymentPendingView"),
    viewStub("DynamicCheckoutInvoiceLoadingView"),
    compile("src/dynamic-checkout/utils/transaction-poller.ts"),
    `const { DynamicCheckoutTransactionPoller } = ProcessOut;`,
    compile("src/dynamic-checkout/utils/opener-loss.ts"),
    `const { DynamicCheckoutOpenerLossUtils } = ProcessOut;`,
    compile("src/dynamic-checkout/utils/opener-loss-flow.ts"),
  ])
}

/**
 * Load the APM context, storage, API client, success view and page (`load()` logic) and return their `ProcessOut`
 * namespace. `sessionStorage` and `window` are shimmed; the view's UI dependencies are stubbed
 * (see below) because only its event payload logic is under test.
 */
export function loadApmApi(): Record<string, any> {
  const js = [
    compile("src/apm/Context.ts"),
    `const { ContextImpl } = ProcessOut;`,
    compile("src/apm/Storage.ts"),
    `const { storage } = ProcessOut;`,
    // Phone country names are irrelevant here; the real table lives in elements/phone.ts.
    `const COUNTRY_DICT = {};`,
    compile("src/apm/API.ts"),
    // Minimal stand-ins for the view base class and UI helpers Success.ts uses at load/render time.
    `const elements = { div: () => null };`,
    `const css = () => "";`,
    `const ThemeImpl = { instance: { get: () => "" } };`,
    `class APMViewImpl { constructor(container, shadow, props) { this.props = props } componentWillUnmount() {} unmount() { this.componentWillUnmount() } }`,
    `const Main = () => null, Button = () => null, Header = () => null, SubHeader = () => null;`,
    `const StatusTick = () => null, renderElements = () => [], formatCurrency = () => "";`,
    compile("src/apm/views/Success.ts"),
    // Page.ts reads sibling namespace members as bare identifiers; the other views are inert stand-ins
    // exposed on the namespace so tests can assert which view was rendered.
    `const { APMViewSuccess, APIImpl, isPendingState } = ProcessOut;`,
    `class APMViewRedirect {}`,
    `class APMViewNextSteps {}`,
    `class APMViewPending {}`,
    `class APMViewError {}`,
    compile("src/apm/Page.ts"),
    `Object.assign(ProcessOut, { APMViewRedirect, APMViewNextSteps, APMViewPending, APMViewError });`,
  ].join("\n")

  const store = new Map<string, string>()
  const sessionStorageShim = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  // Delegate to the globals at call time so vitest fake timers are honoured.
  const windowShim = {
    location: { host: "merchant.test" },
    setTimeout: (...args: [any, any]) => setTimeout(...args),
    clearTimeout: (id: any) => clearTimeout(id),
  }

  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "sessionStorage",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, windowShim, sessionStorageShim)
  return moduleShim.exports
}

/**
 * Load the APM context, storage, API client and the real redirect view (`src/apm/views/Redirect.ts`) and return
 * their `ProcessOut` namespace. The view base class, UI helpers and `ActionHandlerOptions` are inert stand-ins, and
 * `window` / `sessionStorage` are shimmed; tests stub `APIImpl.pollRedirect` where polling is not under test.
 */
export function loadApmRedirectView(opts: { realPopupFallback?: boolean } = {}): Record<string, any> {
  const js = [
    compile("src/apm/Context.ts"),
    `const { ContextImpl } = ProcessOut;`,
    compile("src/apm/Storage.ts"),
    `const { storage } = ProcessOut;`,
    `const COUNTRY_DICT = {};`,
    compile("src/apm/API.ts"),
    `const { APIImpl, getRedirectKey } = ProcessOut;`,
    `const elements = { div: () => null };`,
    `const css = () => "";`,
    `class APMViewImpl { constructor(container, shadow, props) { this.props = props } componentWillUnmount() {} }`,
    `class ActionHandlerOptions { constructor(gatewayName, gatewayLogo) { this.gatewayName = gatewayName; this.gatewayLogo = gatewayLogo } }`,
    `const APMPageImpl = class {}${opts.realPopupFallback ? "" : ", APMViewPopupBlockedFallback = class {}"};`,
    `const Main = (props) => props.buttons, Button = (props, label) => label, CancelButton = () => null, Header = () => null, SubHeader = () => null;`,
    `const Loader = () => null, page = () => null;`,
    compile("src/apm/utils.ts"),
    `const { formatCurrency, redirectButtonLabel } = ProcessOut;`,
    ...(opts.realPopupFallback
      ? [compile("src/apm/views/PopupBlockedFallback.ts"), `const { APMViewPopupBlockedFallback } = ProcessOut;`]
      : []),
    compile("src/apm/views/Redirect.ts"),
  ].join("\n")

  const store = new Map<string, string>()
  const sessionStorageShim = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  const windowShim = {
    location: { host: "merchant.test" },
    setTimeout: (...args: [any, any]) => setTimeout(...args),
    clearTimeout: (id: any) => clearTimeout(id),
  }

  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "sessionStorage",
    "navigator",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, windowShim, sessionStorageShim, { language: "en-US" })
  return moduleShim.exports
}

/**
 * Load the real `APMImpl` (`src/apm/index.ts`) on top of the APM context, storage, API client and utils, and
 * return their `ProcessOut` namespace. The page, the events emitter and the theme are inert stand-ins: the page
 * records its calls in `calls` so tests can assert nothing is rendered or loaded after `cleanUp()`.
 */
export function loadApmImpl(): Record<string, any> {
  const js = [
    compile("src/apm/utils.ts"),
    `const { MIN_15 } = ProcessOut;`,
    compile("src/apm/Context.ts"),
    `const { ContextImpl } = ProcessOut;`,
    compile("src/apm/Storage.ts"),
    `const { storage } = ProcessOut;`,
    `const COUNTRY_DICT = {};`,
    compile("src/apm/API.ts"),
    `const { APIImpl } = ProcessOut;`,
    `const DEBUG = false;`,
    `const ThemeImpl = { instance: { update() {} } };`,
    `class APMEventsImpl { emit() {} on() {} off() {} }`,
    `class APMPageImpl { constructor() { this.calls = [] } render() { this.calls.push("render") } load() { this.calls.push("load") } cleanUp() { this.calls.push("cleanUp") } }`,
    compile("src/apm/index.ts"),
  ].join("\n")

  const store = new Map<string, string>()
  const sessionStorageShim = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  const windowShim = {
    location: { host: "merchant.test" },
    setTimeout: (...args: [any, any]) => setTimeout(...args),
    clearTimeout: (id: any) => clearTimeout(id),
  }

  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "sessionStorage",
    "navigator",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, windowShim, sessionStorageShim, {})
  return moduleShim.exports
}

/**
 * Load `src/processout/processout.ts` (the core client) and return its `ProcessOut` namespace. `window` and
 * `XMLHttpRequest` are injected. Like the build (`scripts/append-script-metadata.js`), `scriptVersion` is
 * assigned on the namespace after the bundle, which is where the compiled code reads `SCRIPT_VERSION` from.
 */
export function loadProcessOut(
  window: Record<string, any>,
  XMLHttpRequest: unknown,
  scriptVersion?: string,
): Record<string, any> {
  const js = compile("src/processout/processout.ts")
  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "XMLHttpRequest",
    `${js}\n${scriptVersion ? `ProcessOut.SCRIPT_VERSION = ${JSON.stringify(scriptVersion)};` : ""}\nmodule.exports = ProcessOut;`,
  )
  run(moduleShim, moduleShim.exports, window, XMLHttpRequest)
  return moduleShim.exports
}

/**
 * Load the APM context, storage, API client (for the real `isPendingState`) and the real page (`src/apm/Page.ts`) and
 * return their `ProcessOut` namespace. The DOM, theme and style helpers are shimmed so the page constructs in Shadow
 * DOM mode. The views are fake classes that record `mount` / `unmount` calls in the returned `mounted` list, so tests can
 * assert which view the page renders. `APMViewCancelRequest` stands in for any non-pending view.
 */
export function loadApmPage(): { namespace: Record<string, any>; mounted: string[] } {
  const js = [
    compile("src/apm/Context.ts"),
    `const { ContextImpl } = ProcessOut;`,
    compile("src/apm/Storage.ts"),
    `const { storage } = ProcessOut;`,
    `const COUNTRY_DICT = {};`,
    compile("src/apm/API.ts"),
    `const { APIImpl, isPendingState } = ProcessOut;`,
    `const ThemeImpl = { instance: { createStyles: () => "", get: () => '"Work sans", Arial, sans-serif' } };`,
    `const injectStyleTag = () => {};`,
    `class FakeView { constructor(container, shadow, props) { this.props = props; this.mounted = false } mount() { this.mounted = true; mounted.push("mount:" + this.constructor.name) } unmount() { this.mounted = false; mounted.push("unmount:" + this.constructor.name) } }`,
    `class APMViewRedirect extends FakeView {}`,
    `class APMViewNextSteps extends FakeView {}`,
    `class APMViewSuccess extends FakeView {}`,
    `class APMViewPending extends FakeView {}`,
    `class APMViewError extends FakeView {}`,
    `class APMViewCancelRequest extends FakeView {}`,
    compile("src/apm/Page.ts"),
    `Object.assign(ProcessOut, { APMViewRedirect, APMViewNextSteps, APMViewSuccess, APMViewPending, APMViewError, APMViewCancelRequest });`,
  ].join("\n")

  const mounted: string[] = []
  const makeElement = (): Record<string, any> => ({
    setAttribute() {},
    appendChild() {},
    attachShadow: () => ({ appendChild() {} }),
  })
  const documentShim = {
    createElement: makeElement,
    head: { querySelector: () => ({}), appendChild() {} },
  }
  const ElementShim = { prototype: { attachShadow: () => ({}) } }

  const moduleShim = { exports: {} as Record<string, any> }
  const run = new Function(
    "module",
    "exports",
    "window",
    "sessionStorage",
    "document",
    "Element",
    "mounted",
    `${js}\nmodule.exports = ProcessOut;`,
  )
  run(
    moduleShim,
    moduleShim.exports,
    { location: { host: "merchant.test" } },
    { getItem: () => null, setItem() {}, removeItem() {} },
    documentShim,
    ElementShim,
    mounted,
  )
  return { namespace: moduleShim.exports, mounted }
}
