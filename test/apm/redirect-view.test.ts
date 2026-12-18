import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadApmRedirectView } from "../support/loadNamespace"

const URL = "https://pay.example/redirect"

function setup(
  opts: { handler?: any | null; redirect?: any; actionId?: string | null; reloadedByRedirectPoll?: boolean; flow?: string; redirectKey?: string } = {},
) {
  const ns = loadApmRedirectView()
  const handler = opts.handler === undefined ? { cancel: vi.fn() } : opts.handler
  const stops: Array<ReturnType<typeof vi.fn>> = []
  const polls: Array<{ baseline: any; onLeft: () => void }> = []
  ns.APIImpl.pollRedirect = vi.fn((baseline: any, onLeft: () => void) => {
    polls.push({ baseline, onLeft })
    const stop = vi.fn()
    stops.push(stop)
    return stop
  })
  const checks: Array<{ baseline: any; callbacks: { onLeft: () => void; onUnchanged: () => void } }> = []
  const cancels: Array<ReturnType<typeof vi.fn>> = []
  ns.APIImpl.checkRedirectOnce = vi.fn((baseline: any, callbacks: any) => {
    checks.push({ baseline, callbacks })
    const cancel = vi.fn()
    cancels.push(cancel)
    return cancel
  })
  ns.APIImpl.getCurrentStep = vi.fn()
  const resultLoader = vi.fn()
  ns.APIImpl.getCurrentStepAfterRedirect = vi.fn(() => resultLoader)
  const calls: Array<{ success: (token?: unknown) => void; error: (err: any) => void }> = []
  const events = { emit: vi.fn(), on: vi.fn() }
  const page = { load: vi.fn(), criticalFailure: vi.fn() }
  ns.ContextImpl.instance.initialise({
    events,
    page,
    redirect: opts.redirect || {},
    flow: opts.flow,
    poClient: {
      handleAction: vi.fn((_url: string, success: () => void, error: (err: any) => void) => {
        calls.push({ success, error })
        return handler
      }),
    },
  })
  const view = new ns.APMViewRedirect(null, null, {
    config: {
      ...(opts.actionId === null ? {} : { action_id: opts.actionId === undefined ? "act_1" : opts.actionId }),
      redirect: { url: URL, ...(opts.redirectKey ? { key: opts.redirectKey } : {}) },
    },
    ...(opts.reloadedByRedirectPoll ? { reloadedByRedirectPoll: true } : {}),
  })
  return { ns, view, resultLoader, handler, stops, polls, calls, events, page, checks, cancels }
}

const emitted = (events: any, name: string) => events.emit.mock.calls.filter((c: any[]) => c[0] === name)

describe("APMViewRedirect polling", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("tokenization: a gway_req_ token from the handler goes to the next step as the redirect result", () => {
    const { view, ns, calls, page, resultLoader } = setup({ flow: "tokenization" })
    view.handleRedirectClick()
    calls[0].success("gway_req_abc")
    expect(ns.APIImpl.getCurrentStepAfterRedirect).toHaveBeenCalledWith("gway_req_abc", undefined)
    expect(page.load).toHaveBeenCalledTimes(1)
    expect(page.load).toHaveBeenCalledWith(resultLoader)
  })

  it.each([[undefined], [""], ["other_abc"], [42]])("tokenization: token %j loads the step without a redirect result", (token) => {
    const { view, ns, calls, page, resultLoader } = setup({ flow: "tokenization" })
    view.handleRedirectClick()
    calls[0].success(token)
    expect(ns.APIImpl.getCurrentStepAfterRedirect).toHaveBeenCalledWith(undefined, undefined)
    expect(page.load).toHaveBeenCalledWith(resultLoader)
  })

  it("authorization: a gway_req_ token is ignored", () => {
    const { view, ns, calls, page, resultLoader } = setup({ flow: "authorization" })
    view.handleRedirectClick()
    calls[0].success("gway_req_abc")
    expect(ns.APIImpl.getCurrentStepAfterRedirect).toHaveBeenCalledWith(undefined, undefined)
    expect(page.load).toHaveBeenCalledWith(resultLoader)
  })

  it("starts pollRedirect with the action_id and the url on click", () => {
    const { view, ns, polls } = setup()
    view.handleRedirectClick()
    expect(ns.APIImpl.pollRedirect).toHaveBeenCalledTimes(1)
    expect(polls[0].baseline).toEqual({ actionId: "act_1", redirectUrl: URL })
  })

  it("passes the key and type of the redirect in the baseline to pollRedirect", () => {
    const { view, polls } = setup()
    view.props.config.redirect = { url: URL, key: "k1", type: "deep_link" }
    view.handleRedirectClick()
    expect(polls[0].baseline).toEqual({ actionId: "act_1", redirectUrl: URL, redirectKey: "k1", redirectType: "deep_link" })
  })

  it("treats an empty key as no key in the baseline", () => {
    const { view, polls } = setup()
    view.props.config.redirect = { url: URL, key: "" }
    view.handleRedirectClick()
    expect(polls[0].baseline.redirectKey).toBeUndefined()
  })

  it("onLeftRedirect silently cancels, emits redirect-completed once and reloads once", () => {
    const { view, ns, polls, handler, events, page } = setup()
    view.handleRedirectClick()
    polls[0].onLeft()
    expect(handler.cancel).toHaveBeenCalledWith({ silent: true })
    expect(emitted(events, "redirect-completed")).toHaveLength(1)
    expect(page.load).toHaveBeenCalledTimes(1)
    expect(page.load).toHaveBeenCalledWith(ns.APIImpl.getCurrentStep)
  })

  it("a later customer.canceled after polling completed emits no failure", () => {
    const { view, polls, calls, events, page } = setup()
    view.handleRedirectClick()
    polls[0].onLeft()
    calls[0].error({ code: "customer.canceled", message: "canceled" })
    expect(emitted(events, "failure")).toHaveLength(0)
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("handler success stops polling and reloads once", () => {
    const { view, stops, calls, events, page } = setup()
    view.handleRedirectClick()
    calls[0].success()
    expect(stops[0]).toHaveBeenCalledTimes(1)
    expect(emitted(events, "redirect-completed")).toHaveLength(1)
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("handler success does nothing once polling has completed", () => {
    const { view, polls, calls, events, page } = setup()
    view.handleRedirectClick()
    polls[0].onLeft()
    calls[0].success()
    expect(emitted(events, "redirect-completed")).toHaveLength(1)
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("handler error stops polling and still emits failure", () => {
    const { view, stops, calls, events } = setup()
    view.handleRedirectClick()
    calls[0].error({ code: "customer.canceled", message: "closed" })
    expect(stops[0]).toHaveBeenCalledTimes(1)
    expect(emitted(events, "failure")).toEqual([
      ["failure", { failure: { message: "closed", code: "customer.canceled" } }],
    ])
  })

  it("a blocked pop-up starts no polling", () => {
    const { view, ns } = setup({ handler: null })
    view.handleRedirectClick()
    expect(ns.APIImpl.pollRedirect).not.toHaveBeenCalled()
  })

  it("unmount stops polling", () => {
    const { view, stops } = setup()
    view.handleRedirectClick()
    view.componentWillUnmount()
    expect(stops[0]).toHaveBeenCalledTimes(1)
  })

  it("a second click stops the first polling chain", () => {
    const { view, stops, ns } = setup()
    view.handleRedirectClick()
    view.handleRedirectClick()
    expect(stops[0]).toHaveBeenCalledTimes(1)
    expect(stops[1]).not.toHaveBeenCalled()
    expect(ns.APIImpl.pollRedirect).toHaveBeenCalledTimes(2)
  })
})

describe("APMViewRedirect last poll after the tab was closed", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const closed = { code: "customer.canceled", message: "closed", metadata: { reason: "tab_closed" } }

  it("tab_closed checks once with the baseline and emits no failure yet", () => {
    const { view, ns, calls, checks, events } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(ns.APIImpl.checkRedirectOnce).toHaveBeenCalledTimes(1)
    expect(checks[0].baseline).toEqual({ actionId: "act_1", redirectUrl: URL })
    expect(emitted(events, "failure")).toHaveLength(0)
  })

  it("tab_closed passes the key and type of the redirect in the baseline", () => {
    const { view, calls, checks } = setup()
    view.props.config.redirect = { url: URL, key: "k1", type: "web" }
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(checks[0].baseline).toEqual({ actionId: "act_1", redirectUrl: URL, redirectKey: "k1", redirectType: "web" })
  })

  it("onLeft emits redirect-completed once and reloads once, with no failure", () => {
    const { view, ns, calls, checks, events, page } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    checks[0].callbacks.onLeft()
    expect(emitted(events, "redirect-completed")).toHaveLength(1)
    expect(page.load).toHaveBeenCalledTimes(1)
    expect(page.load).toHaveBeenCalledWith(ns.APIImpl.getCurrentStep)
    expect(emitted(events, "failure")).toHaveLength(0)
  })

  it("onUnchanged emits failure with customer.canceled", () => {
    const { view, calls, checks, events, page } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    checks[0].callbacks.onUnchanged()
    expect(emitted(events, "failure")).toEqual([
      ["failure", { failure: { message: "closed", code: "customer.canceled" } }],
    ])
    expect(page.load).not.toHaveBeenCalled()
  })

  it("in headless mode onUnchanged runs the headless path", () => {
    const { view, calls, checks, events, page } = setup({ redirect: { enableHeadlessMode: true } })
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(page.criticalFailure).not.toHaveBeenCalled()
    checks[0].callbacks.onUnchanged()
    expect(page.criticalFailure).toHaveBeenCalledTimes(1)
    expect(page.criticalFailure.mock.calls[0][0]).toMatchObject({ code: "customer.canceled" })
    expect(emitted(events, "failure")).toHaveLength(0)
  })

  it("a plain customer.canceled and a popup-blocked error take no last poll", () => {
    const { view, ns, calls, events } = setup()
    view.handleRedirectClick()
    calls[0].error({ code: "customer.canceled", message: "canceled" })
    calls[0].error({ code: "customer.popup-blocked", message: "blocked" })
    expect(ns.APIImpl.checkRedirectOnce).not.toHaveBeenCalled()
    expect(emitted(events, "failure")).toHaveLength(2)
  })

  it("tab_closed after polling completed does nothing", () => {
    const { view, ns, polls, calls, events, page } = setup()
    view.handleRedirectClick()
    polls[0].onLeft()
    calls[0].error(closed)
    expect(ns.APIImpl.checkRedirectOnce).not.toHaveBeenCalled()
    expect(emitted(events, "failure")).toHaveLength(0)
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("unmount during the last poll cancels it", () => {
    const { view, calls, cancels } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    view.componentWillUnmount()
    expect(cancels[0]).toHaveBeenCalledTimes(1)
  })

  it("a second click cancels the pending last poll", () => {
    const { view, calls, cancels } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    view.handleRedirectClick()
    expect(cancels[0]).toHaveBeenCalledTimes(1)
  })

  it("a click after the polling completed is a no-op", () => {
    const { view, ns, polls, calls, events } = setup()
    view.handleRedirectClick()
    polls[0].onLeft()
    events.emit.mockClear()
    view.handleRedirectClick()
    expect(ns.APIImpl.pollRedirect).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(1)
    expect(emitted(events, "redirect-initiated")).toHaveLength(0)
  })

  it("a click after the last check completed the payment is a no-op", () => {
    const { view, calls, checks } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    checks[0].callbacks.onLeft()
    view.handleRedirectClick()
    expect(calls).toHaveLength(1)
  })

  it("handler success after tab_closed cancels the last check and reloads once", () => {
    const { view, calls, checks, cancels, events, page } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    calls[0].success()
    expect(cancels[0]).toHaveBeenCalledTimes(1)
    expect(page.load).toHaveBeenCalledTimes(1)
    checks[0].callbacks.onLeft()
    checks[0].callbacks.onUnchanged()
    expect(emitted(events, "failure")).toHaveLength(0)
  })

  it("a click after the handler success callback is a no-op", () => {
    const { view, ns, calls, page } = setup()
    view.handleRedirectClick()
    calls[0].success()
    view.handleRedirectClick()
    expect(calls).toHaveLength(1)
    expect(ns.APIImpl.pollRedirect).toHaveBeenCalledTimes(1)
    expect(page.load).toHaveBeenCalledTimes(1)
  })
})

describe("APMViewRedirect without an action id (legacy backend)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    return () => void vi.useRealTimers()
  })

  const closed = { code: "customer.canceled", message: "closed", metadata: { reason: "tab_closed" } }

  for (const actionId of [null, ""]) {
    const label = actionId === null ? "no action_id" : "an empty action_id"

    it(`${label}: sends no request while the tab is open`, () => {
      const { view, ns } = setup({ actionId })
      view.handleRedirectClick()
      vi.advanceTimersByTime(300000)
      expect(ns.APIImpl.pollRedirect).not.toHaveBeenCalled()
      expect(ns.APIImpl.checkRedirectOnce).not.toHaveBeenCalled()
    })

    it(`${label}: closing the tab fails at once without a request`, () => {
      const { view, ns, calls, events } = setup({ actionId })
      view.handleRedirectClick()
      calls[0].error(closed)
      expect(ns.APIImpl.checkRedirectOnce).not.toHaveBeenCalled()
      expect(ns.APIImpl.pollRedirect).not.toHaveBeenCalled()
      expect(emitted(events, "failure")).toEqual([
        ["failure", { failure: { message: "closed", code: "customer.canceled" } }],
      ])
    })
  }

  it("a link key without an action_id still polls while the tab is open", () => {
    const { view, ns } = setup({ actionId: null, redirectKey: "web" })
    view.handleRedirectClick()
    expect(ns.APIImpl.pollRedirect).toHaveBeenCalledTimes(1)
  })

  it("a link key without an action_id still checks once when the tab is closed", () => {
    const { view, ns, calls, events } = setup({ actionId: null, redirectKey: "web" })
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(ns.APIImpl.checkRedirectOnce).toHaveBeenCalledTimes(1)
    expect(emitted(events, "failure")).toHaveLength(0)
  })
})

describe("APMViewRedirect reload after the redirect poll", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const closed = { code: "customer.canceled", message: "closed", metadata: { reason: "tab_closed" } }
  const headless = { enableHeadlessMode: true }

  it("headless mount opens the tab on its own without the prop", () => {
    const { view, calls } = setup({ redirect: headless })
    ;(view as any).showPopupBlockedFallbackOverlay = vi.fn()
    ;(view as any).componentDidMount()
    expect(calls).toHaveLength(1)
  })

  it("headless mount after a poll reload opens no tab and takes the popup-blocked path", () => {
    const { view, calls, events } = setup({ redirect: headless, reloadedByRedirectPoll: true })
    const overlay = vi.fn()
    ;(view as any).showPopupBlockedFallbackOverlay = overlay
    ;(view as any).componentDidMount()
    expect(calls).toHaveLength(0)
    expect(overlay).toHaveBeenCalledTimes(1)
    const blocked = emitted(events, "redirect-popup-blocked")
    expect(blocked).toHaveLength(1)
    expect(typeof blocked[0][1].retry).toBe("function")
  })

  it("popupBlockedOverlay false shows no overlay but still emits the event", () => {
    const { view, calls, events } = setup({
      redirect: { ...headless, popupBlockedOverlay: false },
      reloadedByRedirectPoll: true,
    })
    const overlay = vi.fn()
    ;(view as any).showPopupBlockedFallbackOverlay = overlay
    ;(view as any).componentDidMount()
    expect(calls).toHaveLength(0)
    expect(overlay).not.toHaveBeenCalled()
    expect(emitted(events, "redirect-popup-blocked")).toHaveLength(1)
  })

  it("retry from the popup-blocked event opens the tab", () => {
    const { view, calls, events } = setup({ redirect: headless, reloadedByRedirectPoll: true })
    ;(view as any).showPopupBlockedFallbackOverlay = vi.fn()
    ;(view as any).componentDidMount()
    emitted(events, "redirect-popup-blocked")[0][1].retry()
    expect(calls).toHaveLength(1)
  })

  it("a non headless mount with the prop does nothing", () => {
    const { view, calls, events } = setup({ reloadedByRedirectPoll: true })
    ;(view as any).componentDidMount()
    expect(calls).toHaveLength(0)
    expect(emitted(events, "redirect-popup-blocked")).toHaveLength(0)
  })

  it("the redirect poll marks the reload before loading the step", () => {
    const { view, ns, polls, page } = setup()
    page.load.mockImplementation(() => expect(ns.APIImpl.takeReloadAfterRedirectPoll()).toBe(true))
    view.handleRedirectClick()
    polls[0].onLeft()
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("the tab-close check marks the reload before loading the step", () => {
    const { view, ns, calls, checks, page } = setup()
    page.load.mockImplementation(() => expect(ns.APIImpl.takeReloadAfterRedirectPoll()).toBe(true))
    view.handleRedirectClick()
    calls[0].error(closed)
    checks[0].callbacks.onLeft()
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("the redirect tab posting back does not mark the reload", () => {
    const { view, ns, calls, page } = setup()
    view.handleRedirectClick()
    calls[0].success()
    expect(page.load).toHaveBeenCalledTimes(1)
    expect(ns.APIImpl.takeReloadAfterRedirectPoll()).toBe(false)
  })
})

describe("APMViewRedirect stale callbacks", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const closed = { code: "customer.canceled", message: "closed", metadata: { reason: "tab_closed" } }

  it("unmount silently cancels the handler", () => {
    const { view, handler } = setup()
    view.handleRedirectClick()
    view.componentWillUnmount()
    expect(handler.cancel).toHaveBeenCalledTimes(1)
    expect(handler.cancel).toHaveBeenCalledWith({ silent: true })
  })

  it("a late handler success after unmount emits nothing and does not reload", () => {
    const { view, calls, events, page } = setup()
    view.handleRedirectClick()
    view.componentWillUnmount()
    events.emit.mockClear()
    calls[0].success()
    expect(emitted(events, "redirect-completed")).toHaveLength(0)
    expect(page.load).not.toHaveBeenCalled()
  })

  it("a late tab_closed error after unmount starts no check and emits no failure", () => {
    const { view, ns, calls, events, page } = setup()
    view.handleRedirectClick()
    view.componentWillUnmount()
    calls[0].error(closed)
    expect(ns.APIImpl.checkRedirectOnce).not.toHaveBeenCalled()
    expect(emitted(events, "failure")).toHaveLength(0)
    expect(page.load).not.toHaveBeenCalled()
  })

  it("a late poll answer after unmount does nothing", () => {
    const { view, polls, events, page } = setup()
    view.handleRedirectClick()
    view.componentWillUnmount()
    polls[0].onLeft()
    expect(emitted(events, "redirect-completed")).toHaveLength(0)
    expect(page.load).not.toHaveBeenCalled()
  })

  it("a late last-check answer after unmount does nothing", () => {
    const { view, calls, checks, events, page } = setup()
    view.handleRedirectClick()
    calls[0].error(closed)
    view.componentWillUnmount()
    checks[0].callbacks.onLeft()
    checks[0].callbacks.onUnchanged()
    expect(emitted(events, "redirect-completed")).toHaveLength(0)
    expect(emitted(events, "failure")).toHaveLength(0)
    expect(page.load).not.toHaveBeenCalled()
  })

  it("the first click's tab_closed error after a second click does not stop the second polling", () => {
    const { view, ns, stops, calls, events } = setup()
    view.handleRedirectClick()
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(stops[1]).not.toHaveBeenCalled()
    expect(ns.APIImpl.checkRedirectOnce).not.toHaveBeenCalled()
    expect(emitted(events, "failure")).toHaveLength(0)
    // The second click still works
    calls[1].error(closed)
    expect(stops[1]).toHaveBeenCalledTimes(1)
    expect(ns.APIImpl.checkRedirectOnce).toHaveBeenCalledTimes(1)
  })

  it("the first click's success after a second click is ignored, the second one works", () => {
    const { view, calls, events, page } = setup()
    view.handleRedirectClick()
    view.handleRedirectClick()
    calls[0].success()
    expect(page.load).not.toHaveBeenCalled()
    calls[1].success()
    expect(emitted(events, "redirect-completed")).toHaveLength(1)
    expect(page.load).toHaveBeenCalledTimes(1)
  })

  it("a late success of the old click after a context switch does nothing on the new context", () => {
    const { view, ns, calls, events, page } = setup()
    view.handleRedirectClick()
    const newEvents = { emit: vi.fn(), on: vi.fn() }
    const newPage = { load: vi.fn(), criticalFailure: vi.fn() }
    ns.ContextImpl.instance.initialise({ events: newEvents, page: newPage, redirect: {}, poClient: { handleAction: vi.fn() } })
    events.emit.mockClear()
    calls[0].success()
    calls[0].error(closed)
    expect(newEvents.emit).not.toHaveBeenCalled()
    expect(newPage.load).not.toHaveBeenCalled()
    expect(events.emit).not.toHaveBeenCalled()
    expect(page.load).not.toHaveBeenCalled()
  })

  it("a click after unmount does nothing", () => {
    const { view, ns } = setup()
    view.componentWillUnmount()
    view.handleRedirectClick()
    expect(ns.ContextImpl.context.poClient.handleAction).not.toHaveBeenCalled()
    expect(ns.APIImpl.pollRedirect).not.toHaveBeenCalled()
  })

  it("the normal path still works and the unmount after it is harmless", () => {
    const { view, handler, calls, events, page } = setup()
    view.handleRedirectClick()
    calls[0].success()
    view.componentWillUnmount()
    expect(emitted(events, "redirect-completed")).toHaveLength(1)
    expect(page.load).toHaveBeenCalledTimes(1)
    expect(emitted(events, "failure")).toHaveLength(0)
    expect(handler.cancel).toHaveBeenCalledWith({ silent: true })
  })

  it("headless popup-blocked retry starts a new handler and unmount silently cancels it", () => {
    const { view, ns, events, polls } = setup({ redirect: { enableHeadlessMode: true } })
    ;(view as any).showPopupBlockedFallbackOverlay = vi.fn()
    const retryHandler = { cancel: vi.fn() }
    let blockedFirst = true
    const handleAction = vi.fn((_url: string, _success: () => void, error: (err: any) => void) => {
      if (blockedFirst) {
        blockedFirst = false
        error({ code: "customer.popup-blocked", message: "blocked" })
        return null
      }
      return retryHandler
    })
    ns.ContextImpl.context.poClient.handleAction = handleAction
    ;(view as any).componentDidMount()
    expect(handleAction).toHaveBeenCalledTimes(1)
    expect(polls).toHaveLength(0)
    const blocked = emitted(events, "redirect-popup-blocked")
    expect(blocked).toHaveLength(1)

    blocked[0][1].retry()
    expect(handleAction).toHaveBeenCalledTimes(2)
    expect(polls).toHaveLength(1)

    view.componentWillUnmount()
    expect(retryHandler.cancel).toHaveBeenCalledWith({ silent: true })
  })
})

describe("redirect button label", () => {
  function renderButtons(config: any) {
    const { ns, view } = setup()
    ns.ContextImpl.context.confirmation = { allowCancelation: false }
    view.props.config = config
    return view.render()
  }

  it("shows the amount when the invoice is present", () => {
    const buttons = renderButtons({
      action_id: "act_1",
      redirect: { url: URL, hint: "Continue to payment" },
      invoice: { amount: "10.50", currency: "USD" },
    })
    expect(buttons[0]).toBe("Pay $10.50")
  })

  it("renders without throwing and shows the trimmed hint when there is no invoice", () => {
    const buttons = renderButtons({ action_id: "act_1", redirect: { url: URL, hint: "  Continue to payment " } })
    expect(buttons[0]).toBe("Continue to payment")
  })

  it("falls back to Continue without invoice and without a hint", () => {
    expect(renderButtons({ redirect: { url: URL } })[0]).toBe("Continue")
    expect(renderButtons({ redirect: { url: URL, hint: "   " } })[0]).toBe("Continue")
  })

  it("redirectButtonLabel covers configs used by the popup-blocked fallback", () => {
    const { ns } = setup()
    expect(ns.redirectButtonLabel({ redirect: { url: URL, hint: "Go" } })).toBe("Go")
    expect(ns.redirectButtonLabel({ redirect: { url: URL } })).toBe("Continue")
    expect(ns.redirectButtonLabel({})).toBe("Continue")
    expect(ns.redirectButtonLabel({ invoice: { amount: "1", currency: "EUR" } })).toBe("Pay €1.00")
  })
})

describe("popup-blocked fallback button label", () => {
  function renderButtons(config: any) {
    const ns = loadApmRedirectView({ realPopupFallback: true })
    ns.ContextImpl.instance.initialise({ events: { emit: vi.fn(), on: vi.fn() }, page: {}, redirect: {}, poClient: {} })
    ns.ContextImpl.context.confirmation = { allowCancelation: false }
    const view = new ns.APMViewPopupBlockedFallback(null, null, { config, onRetry: vi.fn() })
    return view.render()
  }

  it("shows the hint without throwing when there is no invoice", () => {
    const buttons = renderButtons({ redirect: { url: URL, hint: "Continue to payment" } })
    expect(buttons[0]).toBe("Continue to payment")
  })

  it("shows the amount when the invoice is present", () => {
    const buttons = renderButtons({
      redirect: { url: URL, hint: "Continue to payment" },
      invoice: { amount: "10.50", currency: "USD" },
    })
    expect(buttons[0]).toBe("Pay $10.50")
  })
})

describe("APMViewRedirect redirect success report on reload", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    return () => void vi.useRealTimers()
  })

  const closed = { code: "customer.canceled", message: "closed", metadata: { reason: "tab_closed" } }

  // Real API client: only the transport is a mock, so the loader given to page.load can be run
  function setupReal(opts: { flow?: string } = {}) {
    const ns = loadApmRedirectView()
    const apiRequest = vi.fn()
    const calls: Array<{ success: (token?: unknown) => void; error: (err: any) => void }> = []
    const page = { load: vi.fn(), criticalFailure: vi.fn() }
    ns.ContextImpl.instance.initialise({
      events: { emit: vi.fn(), on: vi.fn() },
      page,
      redirect: {},
      flow: opts.flow || "authorization",
      invoiceId: "iv_test",
      customerId: "cust_test",
      customerTokenId: "tok_test",
      gatewayConfigurationId: "gway_conf_test",
      confirmation: { requiresAction: false, timeout: 900 },
      success: { enabled: true, autoDismissDuration: 3, manualDismissDuration: 60, requiresAction: false },
      logger: { error: vi.fn(), warn: vi.fn() },
      poClient: {
        apiRequest,
        handleAction: vi.fn((_url: string, success: () => void, error: (err: any) => void) => {
          calls.push({ success, error })
          return { cancel: vi.fn() }
        }),
      },
    })
    const view = new ns.APMViewRedirect(null, null, {
      config: { action_id: "act_1", redirect: { url: URL, key: "k1", type: "web" } },
    })
    return { ns, view, apiRequest, calls, page }
  }

  const runLoader = (ns: Record<string, any>, page: { load: ReturnType<typeof vi.fn> }, apiRequest: ReturnType<typeof vi.fn>) => {
    const loader = page.load.mock.calls[0][0]
    apiRequest.mockClear()
    // The plain getCurrentStep is a static method, so it needs its class as this
    loader.call(ns.APIImpl, {})
    return apiRequest.mock.calls[0][2]
  }

  it("success before the first poll answer reloads with the key", () => {
    const { ns, view, calls, page, apiRequest } = setupReal()
    view.handleRedirectClick()
    calls[0].success()
    expect(runLoader(ns, page, apiRequest).redirect).toEqual({ success: true, key: "k1" })
  })

  it("tab-close check that finds the payment left reloads without the report", () => {
    const { ns, view, calls, page, apiRequest } = setupReal()
    apiRequest.mockImplementation((_m: any, _e: any, _d: any, onSuccess: any) =>
      onSuccess({ success: true, state: "SUCCESS" }),
    )
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(page.load).toHaveBeenCalledTimes(1)
    expect(page.load).toHaveBeenCalledWith(ns.APIImpl.getCurrentStep)
    expect(runLoader(ns, page, apiRequest)).not.toHaveProperty("redirect")
  })

  it("tokenization: a gway_req_ token success sends the result and the key in one request", () => {
    const { ns, view, calls, page, apiRequest } = setupReal({ flow: "tokenization" })
    view.handleRedirectClick()
    calls[0].success("gway_req_abc")
    const body = runLoader(ns, page, apiRequest)
    expect(apiRequest).toHaveBeenCalledTimes(1)
    expect(body._redirect_result).toBe("gway_req_abc")
    expect(body.redirect).toEqual({ success: true, key: "k1" })
  })

  it("a key left by an unanswered chain is not sent for a later view with another key", () => {
    const { ns, view, calls, page, apiRequest } = setupReal()
    // The tab-close check finds the payment still on the step
    apiRequest.mockImplementation((_m: any, _e: any, _d: any, onSuccess: any) =>
      onSuccess({ success: true, state: "NEXT_STEP_REQUIRED", action_id: "act_1", redirect: { hint: "", url: URL, key: "k1" } }),
    )
    view.handleRedirectClick()
    calls[0].error(closed)
    expect(page.load).not.toHaveBeenCalled()

    const later = new ns.APMViewRedirect(null, null, {
      // No action_id and no key: this view starts no poll chain, so nothing replaces the pending key
      config: { redirect: { url: URL } },
    })
    later.handleRedirectClick()
    calls[1].success()
    expect(runLoader(ns, page, apiRequest)).not.toHaveProperty("redirect")
  })
})
