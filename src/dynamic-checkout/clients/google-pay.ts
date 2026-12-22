/// <reference path="../references.ts" />

module ProcessOut {
  interface IsReadyToPayRequest {
    apiVersion: number
    apiVersionMinor: number
    allowedPaymentMethods: {
      type: string
      parameters: {
        allowedAuthMethods: string[]
        allowedCardNetworks: string[]
      }
      tokenizationSpecification: {
        type: string
        parameters: {
          gateway: string
          gatewayMerchantId: string
        }
      }
    }[]
  }

  interface PaymentRequest {
    apiVersion: number
    apiVersionMinor: number
    allowedPaymentMethods: {
      type: string
      parameters: {
        allowedAuthMethods: string[]
        allowedCardNetworks: string[]
        billingAddressRequired?: boolean
        billingAddressParameters?: { format: "MIN" | "FULL" }
      }
      tokenizationSpecification: {
        type: string
        parameters: {
          gateway: string
          gatewayMerchantId: string
        }
      }
    }[]
    transactionInfo: {
      totalPriceStatus: string
      totalPrice: string
      currencyCode: string
    }
    merchantInfo: {
      merchantName: string
      merchantId: string
    }
  }
  // Address returned by Google Pay with billingAddressParameters format "FULL"
  interface GooglePayBillingAddress {
    address1?: string
    address2?: string
    address3?: string
    locality?: string
    administrativeArea?: string
    postalCode?: string
    countryCode?: string
  }

  export class GooglePayClient {
    googleClient: any
    processOutInstance: ProcessOut
    paymentConfig: DynamicCheckoutPaymentConfig
    isReadyToPayRequest: IsReadyToPayRequest
    paymentRequest: PaymentRequest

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
      const googleClientScript = document.createElement("script")
      googleClientScript.src = googlePaySdkUrl
      googleClientScript.onload = () => {
        const googlePayMethod = this.getGooglePayMethodData(invoiceData)
        const merchantId =
          googlePayMethod && googlePayMethod.googlepay
            ? googlePayMethod.googlepay.gateway_merchant_id
            : ""
        const isSandbox = merchantId && merchantId.indexOf("test-") === 0

        this.googleClient =
          window.globalThis && window.globalThis.google
            ? new window.globalThis.google.payments.api.PaymentsClient({
                environment: DEBUG || isSandbox ? "TEST" : "PRODUCTION",
              })
            : null

        this.initizalizeGooglePay(buttonContainer, getViewContainer, invoiceData, onButtonDisplayed)
      }

      document.head.appendChild(googleClientScript)
    }

    private initizalizeGooglePay(
      buttonContainer: HTMLElement,
      getViewContainer: () => HTMLElement,
      invoiceData: Invoice,
      onButtonDisplayed: () => void,
    ) {
      this.prepareIsReadyToPayRequest(invoiceData)
      this.preparePaymentRequest(invoiceData)

      this.googleClient
        .isReadyToPay(this.isReadyToPayRequest)
        .then(response => {
          if (response.result) {
            const button = this.googleClient.createButton({
              buttonColor: "white",
              buttonType: "plain",
              buttonRadius: 4,
              buttonSizeMode: "fill",
              onClick: () => this.handleButtonClick(invoiceData, getViewContainer),
            })

            buttonContainer.appendChild(button)
            onButtonDisplayed()
          }
        })
        .catch(error =>
          DynamicCheckoutEventsUtils.dispatchGooglePayLoadError(
            error,
            this.paymentConfig.invoiceId,
            this.getGooglePayPaymentMethodName(invoiceData),
            this.paymentConfig.invoiceDetails.return_url || null,
          ),
        )
    }

    private handleButtonClick(invoiceData: Invoice, getViewContainer: () => HTMLElement) {
      // Dispatched before the payment sheet opens so merchants know the selected method upfront
      DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent(this.paymentConfig, {
        payment_method_name: "google_pay",
        payment_method_display_name: this.getGooglePayPaymentMethodName(invoiceData),
        payment_method_type: "googlepay",
      })

      this.makePayment(invoiceData, getViewContainer)
    }

    private makePayment(invoiceData: Invoice, getViewContainer: () => HTMLElement) {
      this.googleClient
        .loadPaymentData(this.paymentRequest)
        .then(paymentData => {
          DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent({
            payment_method_name: "google_pay",
            payment_method_display_name: this.getGooglePayPaymentMethodName(invoiceData),
            invoice_id: this.paymentConfig.invoiceId,
            return_url: this.paymentConfig.invoiceDetails.return_url || null,
          })

          const paymentToken = new PaymentToken(
            TokenType.GooglePay,
            JSON.parse(paymentData.paymentMethodData.tokenizationData.token),
          )

          this.processOutInstance.tokenize(
            paymentToken,
            this.getTokenizeData(paymentData),
            token => {
              const cardPaymentOptions = {
                authorize_only: !this.paymentConfig.capturePayments,
                allow_fallback_to_sale: this.paymentConfig.allowFallbackToSale,
              }

              if (this.paymentConfig.enforceSavePaymentMethod) {
                cardPaymentOptions["save_source"] = true
              }

              this.processOutInstance.makeCardPayment(
                invoiceData.id,
                token,
                cardPaymentOptions,
                (invoiceId, data) => {
                  if (this.paymentConfig.showStatusMessage) {
                    getViewContainer().appendChild(
                      new DynamicCheckoutPaymentSuccessView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  } else if (
                    !this.paymentConfig.showStatusMessage &&
                    !this.paymentConfig.invoiceDetails.return_url
                  ) {
                    getViewContainer().appendChild(
                      new DynamicCheckoutPaymentInfoView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  }

                  DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent({
                    invoice_id: invoiceId,
                    return_url: this.paymentConfig.invoiceDetails.return_url || null,
                    payment_method_name: "google_pay",
                    payment_method_display_name: this.getGooglePayPaymentMethodName(invoiceData),
                    ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
                  })
                },
                error => {
                  if (this.paymentConfig.showStatusMessage) {
                    getViewContainer().appendChild(
                      new DynamicCheckoutPaymentErrorView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  } else if (
                    !this.paymentConfig.showStatusMessage &&
                    !this.paymentConfig.invoiceDetails.return_url
                  ) {
                    getViewContainer().appendChild(
                      new DynamicCheckoutPaymentInfoView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  }

                  DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
                    this.paymentConfig.invoiceId,
                    error,
                    "google_pay",
                    undefined,
                    this.paymentConfig.invoiceDetails.return_url || null,
                    undefined,
                    this.getGooglePayPaymentMethodName(invoiceData),
                  )
                },
                {
                  clientSecret: this.paymentConfig.clientSecret,
                },
                (invoiceId, _reason, data) => {
                  if (this.paymentConfig.showStatusMessage) {
                    getViewContainer().appendChild(
                      new DynamicCheckoutPaymentPendingView(
                        this.processOutInstance,
                        this.paymentConfig,
                      ).element,
                    )
                  }

                  DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent({
                    payment_method_name: "google_pay",
                    payment_method_display_name: this.getGooglePayPaymentMethodName(invoiceData),
                    invoice_id: invoiceId,
                    return_url: this.paymentConfig.invoiceDetails.return_url || null,
                    ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
                  })
                },
              )
            },
            error => {
              getViewContainer().appendChild(
                new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig)
                  .element,
              )

              DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
                this.paymentConfig.invoiceId,
                {
                  message: `Tokenize payment error: ${JSON.stringify(error, undefined, 2)}`,
                },
                "google_pay",
                undefined,
                this.paymentConfig.invoiceDetails.return_url || null,
                undefined,
                this.getGooglePayPaymentMethodName(invoiceData),
              )
            },
          )
        })
        .catch(error =>
          DynamicCheckoutEventsUtils.dispatchGooglePayLoadError(
            error,
            this.paymentConfig.invoiceId,
            this.getGooglePayPaymentMethodName(invoiceData),
            this.paymentConfig.invoiceDetails.return_url || null,
          ),
        )
    }

    private prepareIsReadyToPayRequest(invoiceData: Invoice) {
      const googlePayMethod = this.getGooglePayMethodData(invoiceData)

      if (!googlePayMethod) {
        return
      }

      this.isReadyToPayRequest = {
        apiVersion: 2,
        apiVersionMinor: 0,
        allowedPaymentMethods: [
          {
            type: "CARD",
            parameters: {
              allowedAuthMethods: googlePayMethod.googlepay.allowed_auth_methods,
              allowedCardNetworks: googlePayMethod.googlepay.allowed_card_networks,
            },
            tokenizationSpecification: {
              type: "PAYMENT_GATEWAY",
              parameters: {
                gateway: googlePayMethod.googlepay.gateway,
                gatewayMerchantId: googlePayMethod.googlepay.gateway_merchant_id,
              },
            },
          },
        ],
      }
    }

    private preparePaymentRequest(invoiceData: Invoice) {
      const googlePayMethod = this.getGooglePayMethodData(invoiceData)

      if (!googlePayMethod) {
        return
      }

      this.paymentRequest = {
        apiVersion: 2,
        apiVersionMinor: 0,
        allowedPaymentMethods: [
          {
            type: "CARD",
            parameters: {
              allowedAuthMethods: googlePayMethod.googlepay.allowed_auth_methods,
              allowedCardNetworks: googlePayMethod.googlepay.allowed_card_networks,
              ...(this.paymentConfig.requireBillingAddress
                ? { billingAddressRequired: true, billingAddressParameters: { format: "FULL" } }
                : {}),
            },
            tokenizationSpecification: {
              type: "PAYMENT_GATEWAY",
              parameters: {
                gateway: googlePayMethod.googlepay.gateway,
                gatewayMerchantId: googlePayMethod.googlepay.gateway_merchant_id,
              },
            },
          },
        ],
        transactionInfo: {
          totalPriceStatus: "FINAL",
          totalPrice: invoiceData.amount,
          currencyCode: invoiceData.currency,
        },
        merchantInfo: {
          merchantName: invoiceData.name,
          merchantId: googlePayMethod.googlepay.gateway_merchant_id,
        },
      }
    }

    // The API reads the card's billing address only from `contact`, not from the Google Pay token
    private getTokenizeData(paymentData: any) {
      const info = paymentData.paymentMethodData.info
      const address: GooglePayBillingAddress | undefined = info && info.billingAddress

      if (!this.paymentConfig.requireBillingAddress || !address) {
        return {}
      }

      const zip = address.postalCode || ""

      return {
        contact: {
          address1: address.address1 || "",
          address2: [address.address2, address.address3].filter(Boolean).join(", "),
          city: address.locality || "",
          state: address.administrativeArea || "",
          // The API rejects the whole card when the zip is longer than 16 characters
          zip: zip.length <= 16 ? zip : "",
          country_code: address.countryCode || "",
        },
      }
    }

    private getGooglePayMethodData(invoiceData: Invoice) {
      let googlePayMethod

      invoiceData.payment_methods.forEach(paymentMethod => {
        if (paymentMethod.type === "googlepay") {
          googlePayMethod = paymentMethod
        }
      })

      return googlePayMethod
    }

    private getGooglePayPaymentMethodName(invoiceData: Invoice) {
      const googlePayMethod = this.getGooglePayMethodData(invoiceData)

      return googlePayMethod && googlePayMethod.display
        ? googlePayMethod.display.name
        : "Google Pay"
    }
  }
}
