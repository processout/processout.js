/// <reference path="../references.ts" />

module ProcessOut {
  export class SavedApmPaymentMethod extends SavedPaymentMethodButton {
    protected processOutInstance: ProcessOut
    private paymentConfig: DynamicCheckoutPaymentConfig
    private paymentMethod: PaymentMethod
    private paymentMethodDisplayName: string
    private displayOverride: DynamicCheckoutPaymentMethodOverride
    private resetContainerHtml: () => HTMLElement
    private openerLossFlow: DynamicCheckoutOpenerLossFlow | null = null

    constructor(
      processOutInstance: ProcessOut,
      paymentMethod: PaymentMethod,
      paymentConfig: DynamicCheckoutPaymentConfig,
      theme: DynamicCheckoutThemeType,
      resetContainerHtml: () => HTMLElement,
      deleteMode?: boolean,
      handleDeletePaymentMethod?: () => void,
    ) {
      const displayOverride = paymentConfig.getPaymentMethodDisplayOverride(
        paymentMethod.apm_customer_token.gateway_name,
      )

      super(
        processOutInstance,
        displayOverride.displayName || paymentMethod.display.name,
        displayOverride.logoUrl || paymentMethod.display.logo.dark_url.vector,
        paymentMethod.apm_customer_token.customer_token_id,
        paymentMethod.display.description,
        deleteMode,
        paymentMethod.apm_customer_token.deleting_allowed,
        handleDeletePaymentMethod,
        paymentConfig.locale,
      )

      this.processOutInstance = processOutInstance
      this.paymentConfig = paymentConfig
      this.paymentMethod = paymentMethod
      this.paymentMethodDisplayName = paymentMethod.display.name
      this.displayOverride = displayOverride
      this.resetContainerHtml = resetContainerHtml

      if (!deleteMode) {
        this.element.addEventListener("click", this.handleApmPayment.bind(this))
      }
    }

    private handleApmPayment() {
      const { apm_customer_token, apm } = this.paymentMethod
      const { clientSecret, invoiceId } = this.paymentConfig

      DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent({
        payment_method_name: apm_customer_token.gateway_name,
        payment_method_display_name: this.paymentMethodDisplayName,
        payment_method_type: this.paymentMethod.type,
        invoice_id: this.paymentConfig.invoiceId,
        return_url: this.paymentConfig.invoiceDetails.return_url || null,
        customer_token_id: apm_customer_token.customer_token_id,
      })

      const cardPaymentOptions = {
        authorize_only: !this.paymentConfig.capturePayments,
        allow_fallback_to_sale: this.paymentConfig.allowFallbackToSale,
      }

      const requestOptions = {
        clientSecret,
      }

      // gateway_name is the action type that selects the flow, so only the logo can be overridden
      const actionHandlerOptions = new ActionHandlerOptions(
        apm_customer_token.gateway_name,
        this.displayOverride.logoUrl || apm_customer_token.gateway_logo.dark_url.raster,
      )

      this.setLoading(this.paymentConfig.locale)

      if (apm_customer_token.redirect_url) {
        const additionalData = this.paymentConfig.getAdditionalDataForGateway(
          apm_customer_token.gateway_name,
        )

        const redirectUrl = DynamicCheckoutOpenerLossUtils.markRedirectUrl(
          Object.keys(additionalData).length > 0
            ? this.processOutInstance.appendAdditionalDataToUrl(
                apm_customer_token.redirect_url,
                additionalData,
              )
            : apm_customer_token.redirect_url,
          apm_customer_token.opener_loss_handling,
        )

        DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent({
          payment_method_name: apm_customer_token.gateway_name,
          payment_method_display_name: this.paymentMethodDisplayName,
          invoice_id: invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
          customer_token_id: apm_customer_token.customer_token_id,
        })

        this.resetOpenerLossFlow()

        const actionStartedAt = Date.now()
        return this.processOutInstance.handleAction(
          redirectUrl,
          paymentToken => {
            if (this.isOpenerLossResolved()) {
              return
            }

            this.processOutInstance.makeCardPayment(
              invoiceId,
              paymentToken,
              cardPaymentOptions,
              (invoiceId, data) => {
                if (this.paymentConfig.showStatusMessage) {
                  this.resetContainerHtml().appendChild(
                    new DynamicCheckoutPaymentSuccessView(
                      this.processOutInstance,
                      this.paymentConfig,
                    ).element,
                  )
                } else if (
                  !this.paymentConfig.showStatusMessage &&
                  !this.paymentConfig.invoiceDetails.return_url
                ) {
                  this.resetContainerHtml().appendChild(
                    new DynamicCheckoutPaymentInfoView(this.processOutInstance, this.paymentConfig)
                      .element,
                  )
                }

                DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
                  invoice_id: invoiceId,
                  return_url: this.paymentConfig.invoiceDetails.return_url || null,
                  payment_method_name: apm_customer_token.gateway_name,
                  payment_method_display_name: this.paymentMethodDisplayName,
                  ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
                })
              },
              error => {
                if (this.paymentConfig.showStatusMessage) {
                  this.resetContainerHtml().appendChild(
                    new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
                      .element,
                  )
                } else if (
                  !this.paymentConfig.showStatusMessage &&
                  !this.paymentConfig.invoiceDetails.return_url
                ) {
                  this.resetContainerHtml().appendChild(
                    new DynamicCheckoutPaymentInfoView(this.processOutInstance, this.paymentConfig)
                      .element,
                  )
                }

                DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
                  this.paymentConfig.invoiceId,
                  error,
                  apm_customer_token.gateway_name,
                  undefined,
                  this.paymentConfig.invoiceDetails.return_url || null,
                  undefined,
                  this.paymentMethodDisplayName,
                )
              },
              requestOptions,
              (invoiceId, _reason, data) => {
                if (this.paymentConfig.showStatusMessage) {
                  this.resetContainerHtml().appendChild(
                    new DynamicCheckoutPaymentPendingView(
                      this.processOutInstance,
                      this.paymentConfig,
                    ).element,
                  )
                }

                DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
                  payment_method_name: apm_customer_token.gateway_name,
                  payment_method_display_name: this.paymentMethodDisplayName,
                  invoice_id: invoiceId,
                  return_url: this.paymentConfig.invoiceDetails.return_url || null,
                  ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
                })
              },
            )
          },
          error => {
            if (this.isOpenerLossResolved() || this.handleOpenerLoss(error, actionStartedAt)) {
              return
            }

            if (error.code === "customer.canceled") {
              this.resetContainerHtml().appendChild(
                new DynamicCheckoutPaymentCancelledView(
                  this.processOutInstance,
                  this.paymentConfig,
                ).element,
              )

              DynamicCheckoutEventsUtils.dispatchPaymentCancelledEvent({
                payment_method_name: apm_customer_token.gateway_name,
                payment_method_display_name: this.paymentMethodDisplayName,
                invoice_id: this.paymentConfig.invoiceId,
                return_url: this.paymentConfig.invoiceDetails.return_url || null,
                tab_closed: error.metadata?.reason === "tab_closed",
              })
            } else {
              this.resetContainerHtml().appendChild(
                new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
                  .element,
              )

              DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
                this.paymentConfig.invoiceId,
                error,
                apm_customer_token.gateway_name,
                undefined,
                this.paymentConfig.invoiceDetails.return_url || null,
                undefined,
                this.paymentMethodDisplayName,
              )
            }
          },
          actionHandlerOptions,
          this.paymentConfig.invoiceId,
        )
      }

      DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent({
        payment_method_name: this.paymentMethod.apm_customer_token
          ? this.paymentMethod.apm_customer_token.gateway_name
          : "apm",
        payment_method_display_name: this.paymentMethodDisplayName,
        invoice_id: invoiceId,
        return_url: this.paymentConfig.invoiceDetails.return_url || null,
        customer_token_id: apm_customer_token.customer_token_id,
      })

      this.processOutInstance.makeCardPayment(
        this.paymentConfig.invoiceId,
        this.paymentMethod.apm_customer_token.customer_token_id,
        cardPaymentOptions,
        this.handlePaymentSuccess.bind(this),
        this.handlePaymentError.bind(this),
        requestOptions,
        this.handlePaymentPending.bind(this),
      )
    }

    /**
     * Must run first in the handleAction error callback: PO.js refocuses the window right after it.
     * Returns true when the opener-loss flow took over: pending for a lost opener, or a status check before
     * "payment cancelled" for a real close (`on` mode only).
     */
    private handleOpenerLoss(error: Exception, actionStartedAt: number): boolean {
      const { apm_customer_token } = this.paymentMethod
      this.openerLossFlow = DynamicCheckoutOpenerLossFlow.handleTabClosed(
        error,
        apm_customer_token.opener_loss_handling,
        {
          processOutInstance: this.processOutInstance,
          paymentConfig: this.paymentConfig,
          resetContainerHtml: this.resetContainerHtml,
          gatewayName: apm_customer_token.gateway_name,
          paymentMethodDisplayName: this.paymentMethodDisplayName,
          customerTokenId: apm_customer_token.customer_token_id,
          actionStartedAt,
        },
      )
      return !!this.openerLossFlow
    }

    private resetOpenerLossFlow() {
      if (this.openerLossFlow) {
        this.openerLossFlow.takeOver()
        this.openerLossFlow = null
      }
    }

    // A late postMessage result (token or error) after a lost opener: the first outcome wins.
    private isOpenerLossResolved(): boolean {
      return !!this.openerLossFlow && this.openerLossFlow.takeOver()
    }

    private handlePaymentSuccess(invoiceId: string, data) {
      this.resetContainerHtml().appendChild(
        new DynamicCheckoutPaymentSuccessView(this.processOutInstance, this.paymentConfig).element,
      )

      DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
        invoice_id: invoiceId,
        return_url: this.paymentConfig.invoiceDetails.return_url || null,
        payment_method_name: this.paymentMethod.apm_customer_token
          ? this.paymentMethod.apm_customer_token.gateway_name
          : "apm",
        payment_method_display_name: this.paymentMethodDisplayName,
        ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
      })
    }

    private handlePaymentPending(invoiceId: string, _reason: string | null, data?: any) {
      if (this.paymentConfig.showStatusMessage) {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentPendingView(this.processOutInstance, this.paymentConfig)
            .element,
        )
      }

      DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
        payment_method_name: this.paymentMethod.apm_customer_token
          ? this.paymentMethod.apm_customer_token.gateway_name
          : "apm",
        payment_method_display_name: this.paymentMethodDisplayName,
        invoice_id: this.paymentConfig.invoiceId,
        return_url: this.paymentConfig.invoiceDetails.return_url || null,
        ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
      })
    }

    private handlePaymentError(error) {
      if (error.code === "customer.canceled") {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentCancelledView(this.processOutInstance, this.paymentConfig)
            .element,
        )

        DynamicCheckoutEventsUtils.dispatchPaymentCancelledEvent({
          payment_method_name: this.paymentMethod.apm_customer_token
            ? this.paymentMethod.apm_customer_token.gateway_name
            : "apm",
          payment_method_display_name: this.paymentMethodDisplayName,
          invoice_id: this.paymentConfig.invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
          tab_closed: error.metadata?.reason === "tab_closed",
        })
      } else {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig).element,
        )

        DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
          this.paymentConfig.invoiceId,
          error,
          this.paymentMethod.apm_customer_token
            ? this.paymentMethod.apm_customer_token.gateway_name
            : "apm",
          undefined,
          this.paymentConfig.invoiceDetails.return_url || null,
          undefined,
          this.paymentMethodDisplayName,
        )
      }
    }
  }
}
