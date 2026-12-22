/// <reference path="../references.ts" />

module ProcessOut {
  export class ApplePayClient {
    processOutInstance: ProcessOut
    paymentConfig: DynamicCheckoutPaymentConfig

    constructor(processOutInstance: ProcessOut, paymentConfig: DynamicCheckoutPaymentConfig) {
      this.processOutInstance = processOutInstance
      this.paymentConfig = paymentConfig
    }

    public loadButton(
      buttonContainer: HTMLElement,
      invoiceData: Invoice,
      getViewContainer: () => HTMLElement,
      onButtonDisplayed: () => void,
    ) {
      const applePayScript = document.createElement("script")
      applePayScript.src = applePaySdkUrl
      applePayScript.onload = () => {
        buttonContainer.innerHTML = `<apple-pay-button buttonstyle="white-outline" type="plain" locale="en-US"></apple-pay-button>`
        this.initializeApplePay(invoiceData, buttonContainer, getViewContainer, onButtonDisplayed)
      }

      document.head.appendChild(applePayScript)
    }

    private initializeApplePay(
      invoiceData: Invoice,
      buttonContainer: HTMLElement,
      getViewContainer: () => HTMLElement,
      onButtonDisplayed: () => void,
    ) {
      const applePayPaymentMethodData = this.getApplePayPaymentMethodData(invoiceData)

      this.processOutInstance.applePay.checkAvailability(
        err => {
          if (err) {
            console.log(err)
          } else {
            buttonContainer.classList.add("visible")
            onButtonDisplayed()

            document.querySelector("apple-pay-button").addEventListener("click", () => {
              this.handleButtonClick(invoiceData, getViewContainer)
            })
          }
        },
        { merchantApplePayCertificateId: applePayPaymentMethodData.merchant_id },
      )
    }

    private getSupportedNetworks(invoiceData: Invoice) {
      const applePayPaymentMethodData = this.getApplePayPaymentMethodData(invoiceData)

      let supportedNetworks = []
      applePayPaymentMethodData.supported_networks.forEach(network => {
        if (networksMap[network]) {
          supportedNetworks.push(networksMap[network])
        }
      })

      return supportedNetworks
    }

    private createApplePaySession(invoiceData: Invoice) {
      const applePayPaymentMethodData = this.getApplePayPaymentMethodData(invoiceData)
      const supportedNetworks = this.getSupportedNetworks(invoiceData)

      const dispatchSessionError = (err: any) =>
        DynamicCheckoutEventsUtils.dispatchApplePaySessionError(
          this.paymentConfig.invoiceId,
          err,
          this.getApplePayPaymentMethodName(invoiceData),
          this.paymentConfig.invoiceDetails.return_url || null,
        )

      let session: ApplePay

      try {
        session = this.processOutInstance.applePay.newSession({
          total: {
            label: invoiceData.name,
            amount: invoiceData.amount,
          },
          currencyCode: invoiceData.currency,
          countryCode: applePayPaymentMethodData.country_code,
          supportedNetworks: supportedNetworks,
          merchantCapabilities: applePayPaymentMethodData.merchant_capabilities,
          merchantApplePayCertificateId: applePayPaymentMethodData.merchant_id,
          applePaySessionVersion: 14,
        })
      } catch (err) {
        dispatchSessionError(err)

        throw err
      }

      session.onmerchantvalidated = () =>
        DynamicCheckoutEventsUtils.dispatchApplePayNewSessionEvent(
          this.paymentConfig.invoiceId,
          this.getApplePayPaymentMethodName(invoiceData),
          this.paymentConfig.invoiceDetails.return_url || null,
        )

      session.onmerchantvalidationerror = dispatchSessionError

      // Fired when the shopper dismisses the Apple Pay sheet. The checkout stays usable,
      // so no cancelled view is rendered
      session.oncancel = () =>
        DynamicCheckoutEventsUtils.dispatchPaymentCancelledEvent({
          payment_method_name: "apple_pay",
          payment_method_display_name: this.getApplePayPaymentMethodName(invoiceData),
          invoice_id: this.paymentConfig.invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
        })

      session.onpaymentauthorizedPostprocess = () => {
        DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent({
          payment_method_name: "apple_pay",
          payment_method_display_name: this.getApplePayPaymentMethodName(invoiceData),
          invoice_id: this.paymentConfig.invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
        })

        DynamicCheckoutEventsUtils.dispatchApplePayAuthorizedPostProcessEvent(
          this.paymentConfig.invoiceId,
          this.getApplePayPaymentMethodName(invoiceData),
          this.paymentConfig.invoiceDetails.return_url || null,
        )
      }

      return session
    }

    private handleButtonClick(invoiceData: Invoice, getViewContainer: () => HTMLElement) {
      // Dispatched synchronously before the session is created, so the Apple Pay sheet still opens
      // within the user gesture and merchants know the selected method upfront
      DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent(this.paymentConfig, {
        payment_method_name: "apple_pay",
        payment_method_display_name: this.getApplePayPaymentMethodName(invoiceData),
        payment_method_type: "applepay",
      })

      this.tokenizeApplePay(invoiceData, getViewContainer)
    }

    private tokenizeApplePay(invoiceData: Invoice, getViewContainer: () => HTMLElement) {
      const session = this.createApplePaySession(invoiceData)

      this.processOutInstance.tokenize(
        session,
        {},
        card => {
          session.completePayment(0)

          // The casting is needed since Apple Pay returns card object instead of card token for some reason
          // You can check the implementation of tokenize function
          const cardToken = (card as unknown as Record<string, any>).id

          this.makeApplePayPayment(cardToken, invoiceData, getViewContainer)
        },
        () => {
          session.completePayment(1)

          getViewContainer().appendChild(
            new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
              .element,
          )

          DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
            this.paymentConfig.invoiceId,
            { message: "Apple Pay tokenization failed" },
            "apple_pay",
            undefined,
            this.paymentConfig.invoiceDetails.return_url || null,
            undefined,
            this.getApplePayPaymentMethodName(invoiceData),
          )
        },
      )
    }

    private makeApplePayPayment(
      cardToken: string,
      invoiceData: Invoice,
      getViewContainer: () => HTMLElement,
    ) {
      const cardPaymentOptions = {
        authorize_only: !this.paymentConfig.capturePayments,
        allow_fallback_to_sale: this.paymentConfig.allowFallbackToSale,
      }

      if (this.paymentConfig.enforceSavePaymentMethod) {
        cardPaymentOptions["save_source"] = true
      }

      this.processOutInstance.makeCardPayment(
        invoiceData.id,
        cardToken,
        cardPaymentOptions,
        (invoiceId, data) => {
          if (this.paymentConfig.showStatusMessage) {
            getViewContainer().appendChild(
              new DynamicCheckoutPaymentSuccessView(this.processOutInstance, this.paymentConfig)
                .element,
            )
          } else if (
            !this.paymentConfig.showStatusMessage &&
            !this.paymentConfig.invoiceDetails.return_url
          ) {
            getViewContainer().appendChild(
              new DynamicCheckoutPaymentInfoView(this.processOutInstance, this.paymentConfig)
                .element,
            )
          }

          DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
            invoice_id: invoiceId,
            return_url: this.paymentConfig.invoiceDetails.return_url || null,
            payment_method_name: "apple_pay",
            payment_method_display_name: this.getApplePayPaymentMethodName(invoiceData),
            ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
          })
        },
        error => {
          if (this.paymentConfig.showStatusMessage) {
            getViewContainer().appendChild(
              new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
                .element,
            )
          } else if (
            !this.paymentConfig.showStatusMessage &&
            !this.paymentConfig.invoiceDetails.return_url
          ) {
            getViewContainer().appendChild(
              new DynamicCheckoutPaymentInfoView(this.processOutInstance, this.paymentConfig)
                .element,
            )
          }

          DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
            this.paymentConfig.invoiceId,
            error,
            "apple_pay",
            undefined,
            this.paymentConfig.invoiceDetails.return_url || null,
            undefined,
            this.getApplePayPaymentMethodName(invoiceData),
          )
        },
        {
          clientSecret: this.paymentConfig.clientSecret,
        },
        (invoiceId, _reason, data) => {
          if (this.paymentConfig.showStatusMessage) {
            getViewContainer().appendChild(
              new DynamicCheckoutPaymentPendingView(this.processOutInstance, this.paymentConfig)
                .element,
            )
          }

          DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
            payment_method_name: "apple_pay",
            payment_method_display_name: this.getApplePayPaymentMethodName(invoiceData),
            invoice_id: invoiceId,
            return_url: this.paymentConfig.invoiceDetails.return_url || null,
            ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
          })
        },
      )
    }

    private getApplePayPaymentMethodData(invoiceData: Invoice) {
      let applePayPaymentMethodData

      invoiceData.payment_methods.forEach(method => {
        if (method.type === "applepay") {
          applePayPaymentMethodData = method.applepay
        }
      })

      return applePayPaymentMethodData
    }

    private getApplePayPaymentMethodName(invoiceData: Invoice) {
      let applePayPaymentMethodName = "Apple Pay"

      invoiceData.payment_methods.forEach(method => {
        if (method.type === "applepay" && method.display) {
          applePayPaymentMethodName = method.display.name
        }
      })

      return applePayPaymentMethodName
    }
  }
}
