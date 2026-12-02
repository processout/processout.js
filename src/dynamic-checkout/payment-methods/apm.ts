/// <reference path="../../references.ts" />
/// <reference path="../../references.ts" />

module ProcessOut {
  interface CardPaymentOptions {
    authorize_only: boolean
    allow_fallback_to_sale: boolean
    save_source: boolean
  }

  interface RequestOptions {
    clientSecret: string
  }

  export class ApmPaymentMethod extends PaymentMethodButton {
    protected processOutInstance: ProcessOut
    private paymentConfig: DynamicCheckoutPaymentConfig
    private paymentMethod: PaymentMethod
    private paymentMethodDisplayName: string
    private displayOverride: DynamicCheckoutPaymentMethodOverride
    private theme: DynamicCheckoutThemeType
    private resetContainerHtml: () => HTMLElement
    private openerLossFlow: DynamicCheckoutOpenerLossFlow | null = null

    constructor(
      processOutInstance: ProcessOut,
      paymentMethod: PaymentMethod,
      paymentConfig: DynamicCheckoutPaymentConfig,
      theme: DynamicCheckoutThemeType,
      resetContainerHtml: () => HTMLElement,
    ) {
      const displayOverride = paymentConfig.getPaymentMethodDisplayOverride(
        paymentMethod.apm.gateway_name,
      )

      super(
        processOutInstance,
        displayOverride.displayName || paymentMethod.display.name,
        displayOverride.logoUrl || paymentMethod.display.logo.dark_url.vector,
        paymentMethod.display.name,
      )

      this.processOutInstance = processOutInstance
      this.paymentConfig = paymentConfig
      this.paymentMethod = paymentMethod
      this.paymentMethodDisplayName = paymentMethod.display.name
      this.displayOverride = displayOverride
      this.theme = theme
      this.resetContainerHtml = resetContainerHtml

      super.appendChildren(this.getChildrenElement())

      this.onPaymentMethodSelected(() => {
        DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent({
          payment_method_name: paymentMethod.apm.gateway_name,
          payment_method_display_name: this.paymentMethodDisplayName,
          payment_method_type: paymentMethod.type,
          invoice_id: this.paymentConfig.invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
        })
      })
    }

    private proceedToApmPayment() {
      const { apm } = this.paymentMethod
      const { clientSecret } = this.paymentConfig
      const canSavePaymentMethod = apm.saving_allowed

      // gateway_name is the action type that selects the flow, so only the logo can be overridden
      const actionHandlerOptions = new ActionHandlerOptions(
        apm.gateway_name,
        this.displayOverride.logoUrl || apm.gateway_logo.dark_url.raster,
      )

      const cardPaymentOptions = {
        authorize_only: !this.paymentConfig.capturePayments,
        allow_fallback_to_sale: this.paymentConfig.allowFallbackToSale,
        save_source: canSavePaymentMethod && this.paymentConfig.enforceSavePaymentMethod,
      }

      const requestOptions = {
        clientSecret,
      }

      const saveForFutureCheckbox = document.getElementById(
        `save-apm-for-future-${this.paymentMethod.apm.gateway_name}`,
      ) as HTMLInputElement | null

      if (
        canSavePaymentMethod &&
        saveForFutureCheckbox &&
        !this.paymentConfig.enforceSavePaymentMethod
      ) {
        cardPaymentOptions["save_source"] = saveForFutureCheckbox.checked
      }

      if (canSavePaymentMethod && cardPaymentOptions["save_source"]) {
        return this.handleApmPaymentWithSaveForFuture(
          cardPaymentOptions,
          actionHandlerOptions,
          requestOptions,
        )
      }

      this.handleApmPayment(cardPaymentOptions, actionHandlerOptions, requestOptions)
    }

    private handleApmPayment(
      cardPaymentOptions: CardPaymentOptions,
      actionHandlerOptions: ActionHandlerOptions,
      requestOptions: RequestOptions,
    ) {
      const { apm } = this.paymentMethod
      const additionalData = this.paymentConfig.getAdditionalDataForGateway(apm.gateway_name)

      const redirectUrl = DynamicCheckoutOpenerLossUtils.markRedirectUrl(
        Object.keys(additionalData).length > 0
          ? this.processOutInstance.appendAdditionalDataToUrl(apm.redirect_url, additionalData)
          : apm.redirect_url,
        apm.opener_loss_handling,
      )

      DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent({
        payment_method_name: apm.gateway_name,
        payment_method_display_name: this.paymentMethodDisplayName,
        invoice_id: this.paymentConfig.invoiceId,
        return_url: this.paymentConfig.invoiceDetails.return_url || null,
      })

      this.resetOpenerLossFlow()

      const actionStartedAt = Date.now()
      this.processOutInstance.handleAction(
        redirectUrl,
        paymentToken => {
          if (this.isOpenerLossResolved()) {
            return
          }

          this.resetContainerHtml().appendChild(
            new DynamicCheckoutInvoiceLoadingView(this.paymentConfig.locale).element,
          )

          this.processOutInstance.makeCardPayment(
            this.paymentConfig.invoiceId,
            paymentToken,
            cardPaymentOptions,
            (invoiceId, data) => {
              if (this.paymentConfig.showStatusMessage) {
                this.resetContainerHtml().appendChild(
                  new DynamicCheckoutPaymentSuccessView(this.processOutInstance, this.paymentConfig)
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

              DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
                invoice_id: invoiceId,
                return_url: this.paymentConfig.invoiceDetails.return_url || null,
                payment_method_name: apm.gateway_name,
                payment_method_display_name: this.paymentMethodDisplayName,
                ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
              })
            },
            error => {
              this.resetContainerHtml().appendChild(
                new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
                  .element,
              )

              DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
                this.paymentConfig.invoiceId,
                error,
                apm.gateway_name,
                undefined,
                this.paymentConfig.invoiceDetails.return_url || null,
                undefined,
                this.paymentMethodDisplayName,
              )
            },
            requestOptions,
            (invoiceId, _reason, data) => {
              this.resetContainerHtml().appendChild(
                new DynamicCheckoutPaymentPendingView(this.processOutInstance, this.paymentConfig)
                  .element,
              )

              DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
                payment_method_name: apm.gateway_name,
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
              new DynamicCheckoutPaymentCancelledView(this.processOutInstance, this.paymentConfig)
                .element,
            )

            DynamicCheckoutEventsUtils.dispatchPaymentCancelledEvent({
              payment_method_name: apm.gateway_name,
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
              apm.gateway_name,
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

    private handleApmPaymentWithSaveForFuture(
      cardPaymentOptions: any,
      actionHandlerOptions: ActionHandlerOptions,
      requestOptions: any,
    ) {
      const { apm } = this.paymentMethod

      const options = {
        ...cardPaymentOptions,
        source: apm.gateway_configuration_id,
      }

      DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent({
        payment_method_name: apm.gateway_name,
        payment_method_display_name: this.paymentMethodDisplayName,
        invoice_id: this.paymentConfig.invoiceId,
        return_url: this.paymentConfig.invoiceDetails.return_url || null,
      })

      this.processOutInstance.apiRequest(
        "POST",
        `invoices/${this.paymentConfig.invoiceId}/capture`,
        options,
        data => {
          var outcome = resolveOutcome(data)

          if (outcome === OUTCOME.Failed) {
            this.resetContainerHtml().appendChild(
              new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
                .element,
            )

            DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
              this.paymentConfig.invoiceId,
              data,
              apm.gateway_name,
              undefined,
              this.paymentConfig.invoiceDetails.return_url || null,
              data.customer_token_id,
              this.paymentMethodDisplayName,
            )
            return
          }

          if (outcome === OUTCOME.Pending && !data.customer_action) {
            this.resetContainerHtml().appendChild(
              new DynamicCheckoutPaymentPendingView(this.processOutInstance, this.paymentConfig)
                .element,
            )

            DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
              payment_method_name: apm.gateway_name,
              payment_method_display_name: this.paymentMethodDisplayName,
              invoice_id: this.paymentConfig.invoiceId,
              return_url: this.paymentConfig.invoiceDetails.return_url || null,
              customer_token_id: data.customer_token_id,
              ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
            })

            return
          }

          this.resetOpenerLossFlow()

          const actionStartedAt = Date.now()
          this.processOutInstance.handleAction(
            data.customer_action.value,
            paymentToken => {
              if (this.isOpenerLossResolved()) {
                return
              }

              this.resetContainerHtml().appendChild(
                new DynamicCheckoutInvoiceLoadingView(this.paymentConfig.locale).element,
              )

              this.processOutInstance.makeCardPayment(
                this.paymentConfig.invoiceId,
                paymentToken,
                options,
                (invoiceId, paymentData) => {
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
                      new DynamicCheckoutPaymentInfoView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  }

                  DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
                    invoice_id: invoiceId,
                    return_url: this.paymentConfig.invoiceDetails.return_url || null,
                    payment_method_name: apm.gateway_name,
                    payment_method_display_name: this.paymentMethodDisplayName,
                    customer_token_id: data.customer_token_id,
                    ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(paymentData),
                  })
                },
                error => {
                  if (this.paymentConfig.showStatusMessage) {
                    this.resetContainerHtml().appendChild(
                      new DynamicCheckoutPaymentErrorView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  } else if (
                    !this.paymentConfig.showStatusMessage &&
                    !this.paymentConfig.invoiceDetails.return_url
                  ) {
                    this.resetContainerHtml().appendChild(
                      new DynamicCheckoutPaymentInfoView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  }

                  DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
                    this.paymentConfig.invoiceId,
                    error,
                    apm.gateway_name,
                    undefined,
                    this.paymentConfig.invoiceDetails.return_url || null,
                    data.customer_token_id,
                    this.paymentMethodDisplayName,
                  )
                },
                requestOptions,
                (invoiceId, _reason, paymentData) => {
                  this.resetContainerHtml().appendChild(
                    new DynamicCheckoutPaymentPendingView(
                      this.processOutInstance,
                      this.paymentConfig,
                    ).element,
                  )

                  DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
                    payment_method_name: apm.gateway_name,
                    payment_method_display_name: this.paymentMethodDisplayName,
                    invoice_id: invoiceId,
                    return_url: this.paymentConfig.invoiceDetails.return_url || null,
                    customer_token_id: data.customer_token_id,
                    ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(paymentData),
                  })
                },
              )
            },
            error => {
              if (
                this.isOpenerLossResolved() ||
                this.handleOpenerLoss(error, actionStartedAt, data.customer_token_id)
              ) {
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
                  payment_method_name: apm.gateway_name,
                  payment_method_display_name: this.paymentMethodDisplayName,
                  invoice_id: this.paymentConfig.invoiceId,
                  return_url: this.paymentConfig.invoiceDetails.return_url || null,
                  tab_closed: error.metadata?.reason === "tab_closed",
                })
              } else {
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
                  apm.gateway_name,
                  undefined,
                  this.paymentConfig.invoiceDetails.return_url || null,
                  data.customer_token_id,
                  this.paymentMethodDisplayName,
                )
              }
            },
            actionHandlerOptions,
            this.paymentConfig.invoiceId,
          )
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
            apm.gateway_name,
            undefined,
            this.paymentConfig.invoiceDetails.return_url || null,
            undefined,
            this.paymentMethodDisplayName,
          )
        },
        0,
        requestOptions,
      )
    }

    /**
     * Must run first in the handleAction error callback: PO.js refocuses the window right after it.
     * Returns true when the opener-loss flow took over: pending for a lost opener, or a status check before
     * "payment cancelled" for a real close (`on` mode only).
     */
    private handleOpenerLoss(
      error: Exception,
      actionStartedAt: number,
      customerTokenId?: string,
    ): boolean {
      const { apm } = this.paymentMethod
      this.openerLossFlow = DynamicCheckoutOpenerLossFlow.handleTabClosed(
        error,
        apm.opener_loss_handling,
        {
          processOutInstance: this.processOutInstance,
          paymentConfig: this.paymentConfig,
          resetContainerHtml: this.resetContainerHtml,
          gatewayName: apm.gateway_name,
          paymentMethodDisplayName: this.paymentMethodDisplayName,
          customerTokenId,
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

    private getChildrenElement() {
      const saveForFutureAttributes: Record<string, string> = {
        type: "checkbox",
        name: "save-apm-for-future",
        id: `save-apm-for-future-${this.paymentMethod.apm.gateway_name}`,
      }

      if (this.paymentConfig.enforceSavePaymentMethod) {
        saveForFutureAttributes.checked = "checked"
        saveForFutureAttributes.disabled = "disabled"
      }

      const [
        childrenWrapper,
        messageWrapper,
        messageImg,
        messageText,
        saveForFutureWrapper,
        saveForFutureCheckbox,
        saveForFutureLabel,
        payButton,
      ] = HTMLElements.createMultipleElements([
        {
          tagName: "div",
          classNames: ["dco-payment-method-button-children-wrapper"],
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-button-message-wrapper"],
        },
        {
          tagName: "img",
          classNames: ["dco-payment-method-button-message-img"],
          attributes: {
            src: this.processOutInstance.endpoint(
              "js",
              "/images/dynamic-checkout-assets/apm-redirect-arrow.svg",
            ),
            alt: "",
          },
        },
        {
          tagName: "p",
          textContent: Translations.getText("apm-redirect-message", this.paymentConfig.locale),
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-button-save-for-future-wrapper"],
        },
        {
          tagName: "input",
          classNames: ["dco-payment-method-button-save-for-future-checkbox"],
          attributes: saveForFutureAttributes,
        },
        {
          tagName: "label",
          classNames: ["dco-payment-method-button-save-for-future-label"],
          attributes: {
            for: `save-apm-for-future-${this.paymentMethod.apm.gateway_name}`,
          },
          textContent: Translations.getText("save-for-future-label", this.paymentConfig.locale),
        },
        {
          tagName: "button",
          classNames: ["dco-payment-method-button-pay-button"],
          textContent:
            this.paymentConfig.payButtonText ||
            `${Translations.getText(
              "continue-with-apm-button",
              this.paymentConfig.locale,
            )} ${this.displayOverride.displayName || this.paymentMethod.display.name}`,
        },
      ])

      HTMLElements.appendChildren(saveForFutureWrapper, [saveForFutureCheckbox, saveForFutureLabel])
      HTMLElements.appendChildren(messageWrapper, [messageImg, messageText])

      const children = [
        messageWrapper,
        this.paymentMethod.apm.saving_allowed ? saveForFutureWrapper : null,
        payButton,
      ].filter(Boolean)

      HTMLElements.appendChildren(childrenWrapper, children)

      if (this.theme && this.theme.payButtonColor) {
        payButton.style.backgroundColor = this.theme.payButtonColor
      }

      if (this.theme && this.theme.payButtonTextColor) {
        payButton.style.color = this.theme.payButtonTextColor
      }

      payButton.addEventListener("click", () => {
        this.proceedToApmPayment()
      })

      return childrenWrapper
    }
  }
}
