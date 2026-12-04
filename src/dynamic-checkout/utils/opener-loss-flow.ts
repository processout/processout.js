module ProcessOut {
  export const OPENER_LOSS_PENDING_REASON = "opener_isolated"
  // apiRequest has no XHR timeout: without an answer by then, the close check falls back to "payment cancelled".
  export const OPENER_LOSS_CLOSE_CHECK_TIMEOUT_MS = 10 * 1000
  const OPENER_LOSS_OUTCOME_TELEMETRY_MESSAGE = "dynamic checkout opener loss outcome"

  // How the flow ended: the outcome DC reported, or "superseded" when the normal flow returned a result after all
  // or the shopper started a new attempt.
  type OpenerLossOutcome = "success" | "failure" | "timeout" | "cancelled" | "superseded"
  // What decided the outcome: polling after a lost opener, the status check after a real close, or after Cancel.
  type OpenerLossOutcomeTrigger = "polling" | "close_check" | "cancel_check"

  export type DynamicCheckoutOpenerLossFlowOptions = {
    processOutInstance: ProcessOut
    paymentConfig: DynamicCheckoutPaymentConfig
    resetContainerHtml: () => HTMLElement
    gatewayName: string
    paymentMethodDisplayName: string
    customerTokenId?: string
    actionStartedAt?: number
  }

  /**
   * Waits for the outcome of a payment whose PSP tab lost its link to the checkout. DC shows the
   * awaiting-confirmation view and polls the transaction; it emits no event until the outcome is known,
   * because the HPP (and likely merchants) treat payment_pending as final.
   */
  export class DynamicCheckoutOpenerLossFlow {
    private options: DynamicCheckoutOpenerLossFlowOptions
    private poller: DynamicCheckoutTransactionPoller | null = null
    private view: Element | null = null
    private closeCheckPending = false
    private closeCheckTimer: number | null = null
    private closeCheckReported = false
    private trigger: OpenerLossOutcomeTrigger = "polling"
    private outcomeReported = false

    constructor(options: DynamicCheckoutOpenerLossFlowOptions) {
      this.options = options
    }

    /**
     * Shared by the APM handlers. Must run first in the handleAction error callback: PO.js refocuses the window
     * right after it. Returns the flow that took over (pending for a lost opener, or a status check before
     * "payment cancelled" for a real close, `on` mode only), or null when DC reports "payment cancelled" as today.
     */
    public static handleTabClosed(
      error: Exception,
      mode: string | undefined,
      options: DynamicCheckoutOpenerLossFlowOptions,
    ): DynamicCheckoutOpenerLossFlow | null {
      const handling = DynamicCheckoutOpenerLossUtils.getTabClosedHandling(
        options.processOutInstance,
        error,
        {
          mode,
          gatewayName: options.gatewayName,
          invoiceId: options.paymentConfig.invoiceId,
          actionStartedAt: options.actionStartedAt,
        },
      )
      if (handling === "cancel") {
        return null
      }

      const flow = new DynamicCheckoutOpenerLossFlow(options)
      if (handling === "opener_loss") {
        flow.start()
      } else {
        flow.confirmClose()
      }
      return flow
    }

    public start() {
      const { processOutInstance, paymentConfig } = this.options

      this.view = new DynamicCheckoutPaymentAwaitingConfirmationView(
        processOutInstance,
        paymentConfig,
        () => this.cancel(),
      ).element
      this.options.resetContainerHtml().appendChild(this.view)

      this.poller = new DynamicCheckoutTransactionPoller({
        processOutInstance,
        invoiceId: paymentConfig.invoiceId,
        clientSecret: paymentConfig.clientSecret,
        onSuccess: transaction => this.showSuccess(transaction),
        onFailure: transaction => this.showFailure(transaction),
        onTimeout: () => this.showTimeout(),
        isMounted: () => !!this.view && document.body.contains(this.view),
      })
      this.poller.start()
    }

    /**
     * After a real tab close: checks the transaction once instead of reporting "payment cancelled" right away.
     * Success → the same views and event as polling; anything else, or a request error → "payment cancelled".
     */
    public confirmClose() {
      this.trigger = "close_check"
      this.checkTransactionOnce()
    }

    private checkTransactionOnce() {
      const { processOutInstance, paymentConfig } = this.options

      this.view = new DynamicCheckoutInvoiceLoadingView(paymentConfig.locale).element
      this.options.resetContainerHtml().appendChild(this.view)
      this.closeCheckPending = true
      this.closeCheckTimer = window.setTimeout(
        () => this.finishCloseCheck(null),
        OPENER_LOSS_CLOSE_CHECK_TIMEOUT_MS,
      )

      processOutInstance.apiRequest(
        "GET",
        `invoices/${paymentConfig.invoiceId}?expand=transaction`,
        {},
        data => this.finishCloseCheck(data && data.invoice ? data.invoice.transaction : null),
        () => this.finishCloseCheck(null),
        0,
        {
          isLegacy: false,
          clientSecret: paymentConfig.clientSecret,
        },
      )
    }

    /**
     * Called when the normal flow returns a result after all (e.g. a postMessage that got through).
     * Returns true when this flow already reported an outcome, so the caller must ignore its result.
     */
    public takeOver(): boolean {
      if (this.closeCheckPending) {
        this.closeCheckPending = false
        this.clearCloseCheckTimer()
        this.reportOutcome("superseded")
        return false
      }
      if (!this.poller) {
        return this.closeCheckReported
      }
      const alreadyResolved = this.poller.isFinished()
      this.poller.stop()
      if (!alreadyResolved) {
        this.reportOutcome("superseded")
      }
      return alreadyResolved
    }

    private finishCloseCheck(transaction: PolledTransaction | null) {
      if (!this.closeCheckPending) {
        return
      }
      this.closeCheckPending = false
      this.clearCloseCheckTimer()
      if (!this.view || !document.body.contains(this.view)) {
        return
      }

      this.closeCheckReported = true
      if (transaction && DynamicCheckoutTransactionPoller.isSuccessfulStatus(transaction.status)) {
        this.showSuccess(transaction)
      } else {
        this.showCancelled(transaction)
      }
    }

    // The awaiting view stays mounted after success when the merchant redirects, so Cancel must not report a second outcome.
    // A payment can complete between two polls, so Cancel checks the transaction once, like after a real close.
    private cancel() {
      if (this.poller.isFinished()) {
        return
      }
      this.poller.stop()
      this.trigger = "cancel_check"
      this.checkTransactionOnce()
    }

    private clearCloseCheckTimer() {
      if (this.closeCheckTimer !== null) {
        window.clearTimeout(this.closeCheckTimer)
        this.closeCheckTimer = null
      }
    }

    private showCancelled(transaction?: PolledTransaction | null) {
      this.reportOutcome("cancelled", transaction)
      this.options
        .resetContainerHtml()
        .appendChild(
          new DynamicCheckoutPaymentCancelledView(
            this.options.processOutInstance,
            this.options.paymentConfig,
          ).element,
        )

      DynamicCheckoutEventsUtils.dispatchPaymentCancelledEvent({
        ...this.getEventBase(),
        tab_closed: true,
      })
    }

    private showSuccess(transaction: PolledTransaction) {
      const { processOutInstance, paymentConfig } = this.options
      this.reportOutcome("success", transaction)

      if (paymentConfig.showStatusMessage) {
        this.options
          .resetContainerHtml()
          .appendChild(
            new DynamicCheckoutPaymentSuccessView(processOutInstance, paymentConfig).element,
          )
      } else if (!paymentConfig.invoiceDetails.return_url) {
        this.options
          .resetContainerHtml()
          .appendChild(
            new DynamicCheckoutPaymentInfoView(processOutInstance, paymentConfig).element,
          )
      }

      DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
        ...this.getEventBase(),
        customer_token_id: this.options.customerTokenId,
        ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(transaction),
      })
    }

    private showFailure(transaction: PolledTransaction) {
      const { processOutInstance, paymentConfig } = this.options
      this.reportOutcome("failure", transaction)

      this.options
        .resetContainerHtml()
        .appendChild(new DynamicCheckoutPaymentErrorView(processOutInstance, paymentConfig).element)

      DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
        paymentConfig.invoiceId,
        {
          code: "gateway.declined",
          message: "The payment was not completed.",
          transaction_status: transaction.status,
        },
        this.options.gatewayName,
        undefined,
        paymentConfig.invoiceDetails.return_url || null,
        this.options.customerTokenId,
        this.options.paymentMethodDisplayName,
      )
    }

    private showTimeout() {
      this.reportOutcome("timeout")
      this.options
        .resetContainerHtml()
        .appendChild(
          new DynamicCheckoutPaymentPendingView(
            this.options.processOutInstance,
            this.options.paymentConfig,
          ).element,
        )

      DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
        ...this.getEventBase(),
        customer_token_id: this.options.customerTokenId,
        reason: OPENER_LOSS_PENDING_REASON,
        timeout: true,
      })
    }

    // One report per flow, so the shadow/on verdict telemetry can be followed to how the payment ended.
    private reportOutcome(outcome: OpenerLossOutcome, transaction?: PolledTransaction | null) {
      if (this.outcomeReported) {
        return
      }
      this.outcomeReported = true

      const { processOutInstance, paymentConfig, actionStartedAt } = this.options
      if (!processOutInstance.telemetryClient) {
        return
      }
      processOutInstance.telemetryClient.report(
        {
          host: typeof window !== "undefined" && window.location ? window.location.host : "",
          fileName: "dynamic-checkout/utils/opener-loss-flow.ts",
          lineNumber: 0,
          message: OPENER_LOSS_OUTCOME_TELEMETRY_MESSAGE,
          category: "dynamic-checkout",
          invoiceId: paymentConfig.invoiceId,
          data: {
            outcome: outcome,
            trigger: this.trigger,
            gateway_name: this.options.gatewayName,
            transaction_status: transaction ? transaction.status : null,
            ms_since_action_start: actionStartedAt ? Date.now() - actionStartedAt : null,
          },
        },
        "info",
      )
    }

    private getEventBase() {
      const { paymentConfig } = this.options

      return {
        payment_method_name: this.options.gatewayName,
        payment_method_display_name: this.options.paymentMethodDisplayName,
        invoice_id: paymentConfig.invoiceId,
        return_url: paymentConfig.invoiceDetails.return_url || null,
      }
    }
  }
}
