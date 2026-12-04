import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CapturedEvent, loadOpenerLossFlow } from "../support/loadNamespace"

const INTERVAL_MS = 3000
const TIMEOUT_MS = 15 * 60 * 1000
const CLOSE_CHECK_TIMEOUT_MS = 10 * 1000
const PAYMENT_SUCCESS = "processout_dynamic_checkout_payment_success"
const PAYMENT_ERROR = "processout_dynamic_checkout_payment_error"
const PAYMENT_PENDING = "processout_dynamic_checkout_payment_pending"
const PAYMENT_CANCELLED = "processout_dynamic_checkout_payment_cancelled"

let ProcessOut: Record<string, any>
let dispatchedEvents: CapturedEvent[]

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
    body: { contains: () => true },
  })
  const loaded = loadOpenerLossFlow()
  ProcessOut = loaded.namespace
  dispatchedEvents = loaded.dispatchedEvents
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function createFlow(
  statuses: string[],
  options: {
    showStatusMessage?: boolean
    respond?: boolean
    requestFails?: boolean
    actionStartedAt?: number
  } = {},
) {
  const shownViews: any[] = []
  const container = { appendChild: (element: any) => shownViews.push(element) }
  let call = 0
  const pendingResponses: Array<() => void> = []
  const apiRequest = vi.fn((_method, _path, _data, success, failure) => {
    const status = statuses[Math.min(call, statuses.length - 1)]
    call++
    const respond = () =>
      options.requestFails
        ? failure()
        : success({ invoice: { transaction: { status, authorized: true, captured: true } } })
    if (options.respond === false) {
      pendingResponses.push(respond)
    } else {
      respond()
    }
  })
  const paymentConfig = {
    invoiceId: "iv_test",
    clientSecret: "secret",
    showStatusMessage: options.showStatusMessage ?? true,
    invoiceDetails: { return_url: "https://merchant.test/return" },
  }
  const telemetryReport = vi.fn()
  const flowOptions = {
    processOutInstance: { apiRequest, telemetryClient: { report: telemetryReport } },
    paymentConfig,
    resetContainerHtml: () => container,
    gatewayName: "mercadopagomxcashinaccount",
    paymentMethodDisplayName: "Mercado Pago",
    actionStartedAt: options.actionStartedAt,
  }
  const flow = new ProcessOut.DynamicCheckoutOpenerLossFlow(flowOptions)

  return {
    flow,
    flowOptions,
    apiRequest,
    telemetryReport,
    outcomes: () => telemetryReport.mock.calls.map(([report]) => report.data),
    shownViews: () => shownViews.map(element => element.view),
    respondNow: () => pendingResponses.splice(0).forEach(respond => respond()),
  }
}

const eventBase = {
  payment_method_name: "mercadopagomxcashinaccount",
  payment_method_display_name: "Mercado Pago",
  invoice_id: "iv_test",
  return_url: "https://merchant.test/return",
}

describe("DynamicCheckoutOpenerLossFlow", () => {
  it("shows the awaiting view and emits no event while the transaction is waiting", () => {
    const { flow, shownViews } = createFlow(["waiting"])

    flow.start()
    vi.advanceTimersByTime(INTERVAL_MS * 10)

    expect(shownViews()).toEqual(["DynamicCheckoutPaymentAwaitingConfirmationView"])
    expect(dispatchedEvents).toEqual([])
  })

  it("emits payment_success with the transaction status once the payment completes", () => {
    const { flow, shownViews } = createFlow(["waiting", "completed"])

    flow.start()
    vi.advanceTimersByTime(INTERVAL_MS)

    expect(shownViews()).toEqual([
      "DynamicCheckoutPaymentAwaitingConfirmationView",
      "DynamicCheckoutPaymentSuccessView",
    ])
    expect(dispatchedEvents).toEqual([
      { type: PAYMENT_SUCCESS, detail: { ...eventBase, authorized: true, captured: true } },
    ])
  })

  it("leaves the view to the merchant redirect when status messages are off", () => {
    const { flow, shownViews } = createFlow(["completed"], { showStatusMessage: false })

    flow.start()

    expect(shownViews()).toEqual(["DynamicCheckoutPaymentAwaitingConfirmationView"])
    expect(dispatchedEvents.map(event => event.type)).toEqual([PAYMENT_SUCCESS])
  })

  it("emits payment_error for a failed transaction", () => {
    const { flow, shownViews } = createFlow(["failed"])

    flow.start()

    expect(shownViews()).toEqual([
      "DynamicCheckoutPaymentAwaitingConfirmationView",
      "DynamicCheckoutPaymentErrorView",
    ])
    expect(dispatchedEvents).toEqual([
      {
        type: PAYMENT_ERROR,
        detail: {
          ...eventBase,
          error_type: "gateway.declined",
          error_message: "The payment was not completed.",
          transaction_status: "failed",
        },
      },
    ])
  })

  it("emits payment_pending with reason and timeout only after 15 min", () => {
    const { flow, shownViews } = createFlow(["waiting"])

    flow.start()
    vi.advanceTimersByTime(TIMEOUT_MS - INTERVAL_MS)
    expect(dispatchedEvents).toEqual([])

    vi.advanceTimersByTime(INTERVAL_MS * 2)

    expect(shownViews()).toEqual([
      "DynamicCheckoutPaymentAwaitingConfirmationView",
      "DynamicCheckoutPaymentPendingView",
    ])
    expect(dispatchedEvents).toEqual([
      {
        type: PAYMENT_PENDING,
        detail: { ...eventBase, reason: "opener_isolated", timeout: true },
      },
    ])
  })

  it("Cancel stops polling, checks the transaction once and emits payment_cancelled with tab_closed", () => {
    const { flow, apiRequest, shownViews } = createFlow(["waiting"])

    flow.start()
    const awaitingView = flow["view"]
    const onCancel = awaitingView.args[2]
    onCancel()
    vi.advanceTimersByTime(INTERVAL_MS * 5)

    expect(apiRequest).toHaveBeenCalledTimes(2)
    expect(shownViews()).toEqual([
      "DynamicCheckoutPaymentAwaitingConfirmationView",
      "DynamicCheckoutInvoiceLoadingView",
      "DynamicCheckoutPaymentCancelledView",
    ])
    expect(dispatchedEvents).toEqual([
      { type: PAYMENT_CANCELLED, detail: { ...eventBase, tab_closed: true } },
    ])
  })

  it("Cancel emits payment_success when the payment completed since the last poll", () => {
    const { flow, shownViews } = createFlow(["waiting", "completed"])

    flow.start()
    flow["view"].args[2]()

    expect(shownViews()).toEqual([
      "DynamicCheckoutPaymentAwaitingConfirmationView",
      "DynamicCheckoutInvoiceLoadingView",
      "DynamicCheckoutPaymentSuccessView",
    ])
    expect(dispatchedEvents.map(event => event.type)).toEqual([PAYMENT_SUCCESS])
  })

  it("ignores Cancel on the awaiting view left for the merchant redirect after success", () => {
    const { flow, shownViews } = createFlow(["completed"], { showStatusMessage: false })

    flow.start()
    const onCancel = flow["view"].args[2]
    onCancel()

    expect(shownViews()).toEqual(["DynamicCheckoutPaymentAwaitingConfirmationView"])
    expect(dispatchedEvents.map(event => event.type)).toEqual([PAYMENT_SUCCESS])
  })

  it("takeOver() stops polling and tells whether an outcome was already reported", () => {
    const pending = createFlow(["waiting"])
    pending.flow.start()
    expect(pending.flow.takeOver()).toBe(false)
    vi.advanceTimersByTime(INTERVAL_MS * 5)
    expect(pending.apiRequest).toHaveBeenCalledOnce()

    const resolved = createFlow(["completed"])
    resolved.flow.start()
    expect(resolved.flow.takeOver()).toBe(true)
  })

  describe("confirmClose()", () => {
    it("checks the transaction once and emits payment_success when the payment went through", () => {
      const { flow, apiRequest, shownViews } = createFlow(["completed"])

      flow.confirmClose()
      vi.advanceTimersByTime(INTERVAL_MS * 5)

      expect(apiRequest).toHaveBeenCalledOnce()
      expect(apiRequest.mock.calls[0][1]).toBe("invoices/iv_test?expand=transaction")
      expect(shownViews()).toEqual([
        "DynamicCheckoutInvoiceLoadingView",
        "DynamicCheckoutPaymentSuccessView",
      ])
      expect(dispatchedEvents).toEqual([
        { type: PAYMENT_SUCCESS, detail: { ...eventBase, authorized: true, captured: true } },
      ])
    })

    it.each([["waiting"], ["failed"]])(
      "emits payment_cancelled with tab_closed when the transaction is %s",
      status => {
        const { flow, apiRequest, shownViews } = createFlow([status])

        flow.confirmClose()
        vi.advanceTimersByTime(INTERVAL_MS * 5)

        expect(apiRequest).toHaveBeenCalledOnce()
        expect(shownViews()).toEqual([
          "DynamicCheckoutInvoiceLoadingView",
          "DynamicCheckoutPaymentCancelledView",
        ])
        expect(dispatchedEvents).toEqual([
          { type: PAYMENT_CANCELLED, detail: { ...eventBase, tab_closed: true } },
        ])
      },
    )

    it("emits payment_cancelled when the status request fails", () => {
      const { flow, shownViews } = createFlow(["completed"], { requestFails: true })

      flow.confirmClose()

      expect(shownViews()).toEqual([
        "DynamicCheckoutInvoiceLoadingView",
        "DynamicCheckoutPaymentCancelledView",
      ])
      expect(dispatchedEvents.map(event => event.type)).toEqual([PAYMENT_CANCELLED])
    })

    it("emits nothing when a new attempt takes over before the response", () => {
      const { flow, shownViews, respondNow } = createFlow(["completed"], { respond: false })

      flow.confirmClose()
      expect(flow.takeOver()).toBe(false)
      respondNow()

      expect(shownViews()).toEqual(["DynamicCheckoutInvoiceLoadingView"])
      expect(dispatchedEvents).toEqual([])
    })

    it("emits nothing when the widget was removed before the response", () => {
      vi.stubGlobal("document", {
        visibilityState: "visible",
        addEventListener: () => {},
        removeEventListener: () => {},
        body: { contains: () => false },
      })
      const { flow } = createFlow(["completed"])

      flow.confirmClose()

      expect(dispatchedEvents).toEqual([])
    })

    it("emits payment_cancelled when the status request doesn't answer within 10 s, and ignores a late answer", () => {
      const { flow, shownViews, respondNow } = createFlow(["completed"], { respond: false })

      flow.confirmClose()
      vi.advanceTimersByTime(CLOSE_CHECK_TIMEOUT_MS - 1)
      expect(dispatchedEvents).toEqual([])

      vi.advanceTimersByTime(1)
      respondNow()

      expect(shownViews()).toEqual([
        "DynamicCheckoutInvoiceLoadingView",
        "DynamicCheckoutPaymentCancelledView",
      ])
      expect(dispatchedEvents.map(event => event.type)).toEqual([PAYMENT_CANCELLED])
    })

    it("emits nothing at the 10 s deadline when a new attempt took over", () => {
      const { flow } = createFlow(["completed"], { respond: false })

      flow.confirmClose()
      flow.takeOver()
      vi.advanceTimersByTime(CLOSE_CHECK_TIMEOUT_MS)

      expect(dispatchedEvents).toEqual([])
    })

    it("takeOver() after the check tells that an outcome was reported", () => {
      const { flow } = createFlow(["completed"])

      flow.confirmClose()

      expect(flow.takeOver()).toBe(true)
    })
  })

  it("takeOver() before start() reports nothing to ignore", () => {
    const { flow } = createFlow(["waiting"])

    expect(flow.takeOver()).toBe(false)
  })

  describe("outcome telemetry", () => {
    it.each([
      ["success", ["completed"], 0, "polling"],
      ["failure", ["failed"], 0, "polling"],
      ["timeout", ["waiting"], TIMEOUT_MS + INTERVAL_MS, "polling"],
    ])("reports %s once when polling ends", (outcome, statuses, advanceMs, trigger) => {
      const { flow, outcomes } = createFlow(statuses, { actionStartedAt: Date.now() - 1000 })

      flow.start()
      vi.advanceTimersByTime(advanceMs)
      vi.advanceTimersByTime(INTERVAL_MS * 5)

      expect(outcomes()).toEqual([
        expect.objectContaining({
          outcome,
          trigger,
          gateway_name: "mercadopagomxcashinaccount",
        }),
      ])
      expect(outcomes()[0].ms_since_action_start).toBeGreaterThanOrEqual(1000)
    })

    it("reports the transaction status and the trigger of a check after Cancel", () => {
      const { flow, outcomes } = createFlow(["waiting"])

      flow.start()
      flow["view"].args[2]()

      expect(outcomes()).toEqual([
        expect.objectContaining({
          outcome: "cancelled",
          trigger: "cancel_check",
          transaction_status: "waiting",
        }),
      ])
    })

    it("reports a cancelled close check after a real close", () => {
      const { flow, outcomes } = createFlow(["failed"])

      flow.confirmClose()

      expect(outcomes()).toEqual([
        expect.objectContaining({ outcome: "cancelled", trigger: "close_check" }),
      ])
    })

    it("reports superseded when the normal flow takes over while polling", () => {
      const { flow, outcomes } = createFlow(["waiting"])

      flow.start()
      flow.takeOver()

      expect(outcomes()).toEqual([expect.objectContaining({ outcome: "superseded" })])
    })

    it("reports nothing more after takeOver once an outcome was reported", () => {
      const { flow, outcomes } = createFlow(["completed"])

      flow.start()
      flow.takeOver()

      expect(outcomes().map(data => data.outcome)).toEqual(["success"])
    })
  })

  describe("handleTabClosed()", () => {
    const tabClosed = { code: "customer.canceled", metadata: { reason: "tab_closed" } }

    function stubPage(hasFocus: boolean, visibilityState: string) {
      vi.stubGlobal("document", {
        visibilityState,
        hasFocus: () => hasFocus,
        addEventListener: () => {},
        removeEventListener: () => {},
        body: { contains: () => true },
      })
    }

    it.each([["off"], [undefined], ["shadow"]])(
      "returns null and checks nothing in %s mode",
      mode => {
        stubPage(false, "hidden")
        const { flowOptions, apiRequest } = createFlow(["waiting"])

        expect(
          ProcessOut.DynamicCheckoutOpenerLossFlow.handleTabClosed(tabClosed, mode, flowOptions),
        ).toBeNull()
        expect(apiRequest).not.toHaveBeenCalled()
      },
    )

    it("starts polling for a lost opener in on mode", () => {
      stubPage(false, "hidden")
      const { flowOptions, shownViews } = createFlow(["waiting"])

      const flow = ProcessOut.DynamicCheckoutOpenerLossFlow.handleTabClosed(
        tabClosed,
        "on",
        flowOptions,
      )

      expect(flow).not.toBeNull()
      expect(shownViews()).toEqual(["DynamicCheckoutPaymentAwaitingConfirmationView"])
    })

    it("checks the transaction once after a real close in on mode", () => {
      stubPage(true, "visible")
      const { flowOptions, shownViews } = createFlow(["completed"])

      ProcessOut.DynamicCheckoutOpenerLossFlow.handleTabClosed(tabClosed, "on", flowOptions)

      expect(shownViews()).toEqual([
        "DynamicCheckoutInvoiceLoadingView",
        "DynamicCheckoutPaymentSuccessView",
      ])
    })

    it("returns null for a cancel that isn't a closed tab", () => {
      stubPage(false, "hidden")
      const { flowOptions } = createFlow(["waiting"])

      expect(
        ProcessOut.DynamicCheckoutOpenerLossFlow.handleTabClosed(
          { code: "customer.canceled" },
          "on",
          flowOptions,
        ),
      ).toBeNull()
    })
  })
})
