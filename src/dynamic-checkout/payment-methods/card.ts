/// <reference path="../../references.ts" />

module ProcessOut {
  export class CardPaymentMethod extends PaymentMethodButton {
    private paymentMethod: PaymentMethod
    private paymentMethodDisplayName: string
    private paymentConfig: DynamicCheckoutPaymentConfig
    private theme: DynamicCheckoutThemeType
    private resetContainerHtml: () => HTMLElement
    private isCardRestricted: boolean = false
    private tokenizedCardId?: string
    private handleCardInteraction: () => void = () => {}

    constructor(
      processOutInstance: ProcessOut,
      paymentMethod: PaymentMethod,
      paymentConfig: DynamicCheckoutPaymentConfig,
      theme: DynamicCheckoutThemeType,
      resetContainerHtml: () => HTMLElement,
    ) {
      const { display } = paymentMethod
      const displayOverride = paymentConfig.getPaymentMethodDisplayOverride("card")

      const rightContent = HTMLElements.createElement({
        tagName: "div",
        classNames: ["dco-card-schemes-wrapper"],
      })

      super(
        processOutInstance,
        displayOverride.displayName || Translations.getText("card-label", paymentConfig.locale),
        displayOverride.logoUrl || display.logo.light_url.vector,
        display.name,
        rightContent,
      )

      this.paymentMethod = paymentMethod
      this.paymentMethodDisplayName = display.name
      this.paymentConfig = paymentConfig
      this.theme = theme
      this.resetContainerHtml = resetContainerHtml

      const cardForm = this.getChildrenElement()

      super.appendChildren(cardForm)
      this.setupCardForm(cardForm)

      this.handleCardInteraction = this.onPaymentMethodInteraction(() => {
        DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent(
          this.paymentConfig,
          {
            payment_method_name: "card",
            payment_method_display_name: this.paymentMethodDisplayName,
            payment_method_type: paymentMethod.type,
          },
          { onlyIfChanged: true },
        )
      })
    }

    private setupCardForm(form: HTMLElement): void {
      this.processOutInstance.setupForm(
        form,
        this.getCardFormOptions(),
        cardForm => {
          this.getCardDetailsSectionEventListeners()

          // The card fields are iframes: their clicks and focus don't reach the payment method
          // wrapper, so the fields report focus themselves
          ;[cardForm.getNumberField(), cardForm.getExpiryField(), cardForm.getCVCField()].forEach(
            field => {
              if (field) {
                field.addEventListener("focus", () => this.handleCardInteraction())
              }
            },
          )

          cardForm.getNumberField().addEventListener("input", e => {
            if (!this.paymentMethod.card.scheme_selection_enabled) {
              // Dynamically change scheme logo based on the card number
              const scheme = e.schemes[0]
              const cardSchemeLogo = document.querySelector(".dco-card-scheme-logo")

              if (scheme && CARD_SCHEMES_ASSETS[scheme]) {
                cardSchemeLogo.removeAttribute("hidden")

                cardSchemeLogo.setAttribute(
                  "src",
                  this.processOutInstance.endpoint("js", CARD_SCHEMES_ASSETS[scheme]),
                )
              } else {
                cardSchemeLogo.setAttribute("hidden", "true")
              }
            }

            this.validateCardRestrictions(e.schemes || [])
          })

          cardForm.addEventListener("submit", e => {
            e.preventDefault()

            const cardholderNameValid = this.isCardHolderInputValid()

            if (!cardholderNameValid) {
              this.handleValidationError({
                code: "card.missing-name",
              })
            }

            cardForm.validate(() => {
              if (!cardholderNameValid) {
                return this.handleValidationError({
                  code: "card.missing-name",
                })
              }

              this.setButtonLoading()
              this.tokenizedCardId = undefined

              DynamicCheckoutEventsUtils.dispatchPaymentSubmittedEvent(
                {
                  payment_method_name: "card",
                  payment_method_display_name: this.paymentMethodDisplayName,
                  invoice_id: this.paymentConfig.invoiceId,
                  return_url: this.paymentConfig.invoiceDetails.return_url || null,
                },
                this.paymentConfig.isTokenizeOnly(),
              )

              this.processOutInstance.tokenize(
                cardForm,
                this.getAdditionalFormValues(form),
                this.handleTokenizeSuccess.bind(this),
                this.handleTokenizeError.bind(this),
              )
            }, this.handleValidationError.bind(this))
          })
        },
        err =>
          DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
            this.paymentConfig.invoiceId,
            err,
            "card",
            undefined,
            this.paymentConfig.invoiceDetails.return_url || null,
            undefined,
            this.paymentMethodDisplayName,
            this.paymentConfig.isTokenizeOnly(),
          ),
      )
    }

    private handleTokenizeSuccess(cardToken: string) {
      this.tokenizedCardId = cardToken
      const canSavePaymentMethod = this.paymentMethod.card.saving_allowed

      const cardPaymentOptions = {
        authorize_only: !this.paymentConfig.capturePayments,
        allow_fallback_to_sale: this.paymentConfig.allowFallbackToSale,
        save_source: canSavePaymentMethod && this.paymentConfig.enforceSavePaymentMethod,
      }

      const saveForFutureCheckbox = document.getElementById(
        "save-card-for-future",
      ) as HTMLInputElement | null

      if (
        canSavePaymentMethod &&
        saveForFutureCheckbox &&
        !this.paymentConfig.enforceSavePaymentMethod
      ) {
        cardPaymentOptions["save_source"] = saveForFutureCheckbox.checked
      }

      if (this.paymentMethod.card.tokenize_only) {
        cardPaymentOptions["save_source"] = true
      }

      this.processOutInstance.makeCardPayment(
        this.paymentConfig.invoiceId,
        cardToken,
        cardPaymentOptions,
        this.handleCardPaymentSuccess.bind(this),
        this.handleCardPaymentError.bind(this),
        {
          clientSecret: this.paymentConfig.clientSecret,
        },
        this.handleCardPaymentPending.bind(this),
      )
    }

    private handleTokenizeError(error) {
      this.resetContainerHtml().appendChild(
        new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig).element,
      )

      DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
        this.paymentConfig.invoiceId,
        error,
        "card",
        this.tokenizedCardId,
        this.paymentConfig.invoiceDetails.return_url || null,
        undefined,
        this.paymentMethodDisplayName,
        this.paymentConfig.isTokenizeOnly(),
      )
    }

    private handleCardPaymentSuccess(invoiceId: string, data?: any) {
      DynamicCheckoutEventsUtils.dispatchPaymentSuccessEvent(
        {
          invoice_id: invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
          payment_method_name: "card",
          payment_method_display_name: this.paymentMethodDisplayName,
          ...(this.tokenizedCardId && { card_id: this.tokenizedCardId }),
          customer_token_id: data?.customer_token_id,
          ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
        },
        this.paymentConfig.isTokenizeOnly(),
      )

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
          new DynamicCheckoutPaymentInfoView(this.processOutInstance, this.paymentConfig).element,
        )
      }
    }

    private handleCardPaymentPending(invoiceId: string, _reason: string | null, data?: any) {
      if (this.paymentConfig.showStatusMessage) {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentPendingView(this.processOutInstance, this.paymentConfig)
            .element,
        )
      }

      DynamicCheckoutEventsUtils.dispatchPaymentPendingEvent(
        {
          payment_method_name: "card",
          payment_method_display_name: this.paymentMethodDisplayName,
          invoice_id: invoiceId,
          return_url: this.paymentConfig.invoiceDetails.return_url || null,
          ...(this.tokenizedCardId && { card_id: this.tokenizedCardId }),
          ...DynamicCheckoutEventsUtils.getPaymentStatusEventDetail(data),
        },
        this.paymentConfig.isTokenizeOnly(),
      )
    }

    private handleCardPaymentError(error) {
      if (error.code === "customer.canceled") {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentCancelledView(this.processOutInstance, this.paymentConfig)
            .element,
        )

        DynamicCheckoutEventsUtils.dispatchPaymentCancelledEvent(
          {
            payment_method_name: "card",
            payment_method_display_name: this.paymentMethodDisplayName,
            invoice_id: this.paymentConfig.invoiceId,
            return_url: this.paymentConfig.invoiceDetails.return_url || null,
            // Card 3DS challenges run in an iframe overlay (no tab/window).
            // The SDK can still report iframe closes as reason "tab_closed", but we treat this as an in-overlay cancel.
            // For event reporting we therefore force `tab_closed: false` below.
            tab_closed: false,
          },
          this.paymentConfig.isTokenizeOnly(),
        )

        return
      }

      if (this.paymentConfig.showStatusMessage) {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentErrorView(this.processOutInstance, this.paymentConfig).element,
        )
      } else if (
        !this.paymentConfig.showStatusMessage &&
        !this.paymentConfig.invoiceDetails.return_url
      ) {
        this.resetContainerHtml().appendChild(
          new DynamicCheckoutPaymentInfoView(this.processOutInstance, this.paymentConfig).element,
        )
      }

      DynamicCheckoutEventsUtils.dispatchPaymentErrorEvent(
        this.paymentConfig.invoiceId,
        error,
        "card",
        this.tokenizedCardId,
        this.paymentConfig.invoiceDetails.return_url || null,
        undefined,
        this.paymentMethodDisplayName,
        this.paymentConfig.isTokenizeOnly(),
      )
    }

    private getCardFormOptions() {
      const options = new CardFieldOptions("")

      // @ts-ignore
      options.style = {
        fontSize: "14px",
      }

      if (Translations.isRtlLocale(this.paymentConfig.locale)) {
        // Hosted field iframes don't inherit the widget's dir="rtl",
        // so the direction has to be passed to them explicitly
        options.style.direction = "rtl"
      }

      options.placeholder = ""
      options.expiryAutoNext = false
      options.cardNumberAutoNext = true
      options.requireCVC = this.paymentMethod.card.cvc_required
      options.enableCardSchemeSelection = this.paymentMethod.card.scheme_selection_enabled
      options.preferredSchemes = this.paymentMethod.card.scheme_selection_default_order

      return options
    }

    private getAdditionalFormValues(form: HTMLElement) {
      const cardholderName = form.querySelector('input[name="cardholder-name"]') as HTMLInputElement
      const country = form.querySelector('select[name="country"]') as HTMLSelectElement
      const state = form.querySelector('select[name="state"]') as HTMLSelectElement
      const city = form.querySelector('input[name="city"]') as HTMLInputElement
      const postcode = form.querySelector('input[name="postcode"]') as HTMLInputElement
      const addressLine1 = form.querySelector('input[name="street1"]') as HTMLInputElement
      const addressLine2 = form.querySelector('input[name="street2"]') as HTMLInputElement

      return {
        name: cardholderName ? cardholderName.value : "",
        contact: {
          country: country ? country.value : "",
          state: state ? state.value : "",
          city: city ? city.value : "",
          zip: postcode ? postcode.value : "",
          address1: addressLine1 ? addressLine1.value : "",
          address2: addressLine2 ? addressLine2.value : "",
        },
      }
    }

    private getChildrenElement() {
      const saveForFutureAttributes: Record<string, string> = {
        id: "save-card-for-future",
        type: "checkbox",
        name: "save-card-for-future",
      }

      if (this.paymentConfig.enforceSavePaymentMethod) {
        saveForFutureAttributes.checked = "checked"
        saveForFutureAttributes.disabled = "disabled"
      }

      const defaultPayButtonText = this.paymentMethod.card.tokenize_only
        ? Translations.getText("tokenize-payment-button-text", this.paymentConfig.locale)
        : `${Translations.getText(
            "pay-button-text",
            this.paymentConfig.locale,
          )} ${this.paymentConfig.invoiceDetails.amount} ${this.paymentConfig.invoiceDetails.currency}`

      const payButtonText = this.paymentConfig.payButtonText || defaultPayButtonText

      const [
        cardFormWrapper,
        cardFormSectionsWrapper,
        saveForFutureWrapper,
        saveForFutureCheckbox,
        saveForFutureLabel,
        payButton,
      ] = HTMLElements.createMultipleElements([
        {
          tagName: "form",
          classNames: ["dco-payment-method-card-form-wrapper"],
          attributes: {
            id: "card-form",
            "aria-label": Translations.getText("card-form-label", this.paymentConfig.locale),
          },
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-sections-wrapper"],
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
            for: "save-card-for-future",
          },
          textContent: Translations.getText("save-for-future-label", this.paymentConfig.locale),
        },
        {
          tagName: "button",
          classNames: ["dco-payment-method-button-pay-button"],
          attributes: {
            id: "dco-card-pay-button",
          },
          textContent: payButtonText,
        },
      ])

      if (this.theme && this.theme.payButtonColor) {
        payButton.style.backgroundColor = this.theme.payButtonColor
      }

      if (this.theme && this.theme.payButtonTextColor) {
        payButton.style.color = this.theme.payButtonTextColor
      }

      HTMLElements.appendChildren(saveForFutureWrapper, [saveForFutureCheckbox, saveForFutureLabel])

      const cardFormSectionsChildren = [
        this.getCardDetailsSection(),
        this.getCardBillingAddressSection(),
      ].filter(Boolean)

      HTMLElements.appendChildren(cardFormSectionsWrapper, cardFormSectionsChildren)

      const canShowSaveForFuture =
        this.paymentMethod.card.saving_allowed && !this.paymentMethod.card.tokenize_only

      const children = [
        cardFormSectionsWrapper,
        canShowSaveForFuture ? saveForFutureWrapper : null,
        payButton,
      ].filter(Boolean)

      HTMLElements.appendChildren(cardFormWrapper, children)

      return cardFormWrapper
    }

    private getCvcLabel() {
      return (
        this.paymentConfig.cvcLabel || Translations.getText("cvc-label", this.paymentConfig.locale)
      )
    }

    private getCvcPlaceholder() {
      return (
        this.paymentConfig.cvcPlaceholder ||
        Translations.getText("cvc-placeholder", this.paymentConfig.locale)
      )
    }

    private getCardDetailsSection() {
      const cvcLabelText = this.getCvcLabel()
      const cvcPlaceholder = this.getCvcPlaceholder()

      const [
        cardDetailsSection,
        cardDetailsSectionTitle,
        cardDetailsSectionInputsWrapper,
        cardNumberInputWrapper,
        cardNumberLabel,
        cardNumberInput,
        cardNumberInputErrorMessage,
        splitCardInputRow,
        expiryDateInputWrapper,
        expiryDateLabel,
        expiryDateInput,
        expiryDateInputErrorMessage,
        cvcInputWrapper,
        cvcLabel,
        cvcInput,
        cvcInputIcon,
        cvcInputErrorMessage,
        cardHolderNameInputWrapper,
        cardHolderNameLabel,
        cardHolderNameInput,
        cardHolderNameInputErrorMessage,
        cardSchemeLogo,
      ] = HTMLElements.createMultipleElements([
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-section"],
        },
        {
          tagName: "span",
          classNames: ["dco-payment-method-card-form-section-title"],
          textContent: Translations.getText(
            "card-details-section-title",
            this.paymentConfig.locale,
          ),
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-section-inputs-wrapper"],
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-input-wrapper"],
        },
        {
          tagName: "label",
          classNames: ["dco-input-label"],
          textContent: Translations.getText("card-number-label", this.paymentConfig.locale),
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-input"],
          attributes: {
            "data-processout-input": "cc-number",
            "data-processout-placeholder": "4242 4242 4242 4242",
          },
        },
        {
          tagName: "span",
          classNames: ["dco-payment-method-card-form-input-error-message"],
          attributes: {
            id: "card-number-error-message",
            role: "alert",
          },
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-split-card-input-row"],
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-input-wrapper"],
        },
        {
          tagName: "label",
          classNames: ["dco-input-label"],
          textContent: Translations.getText("expiry-date-label", this.paymentConfig.locale),
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-input"],
          attributes: {
            "data-processout-input": "cc-exp",
            "data-processout-placeholder": "MM/YY",
          },
        },
        {
          tagName: "span",
          classNames: ["dco-payment-method-card-form-input-error-message"],
          attributes: {
            id: "expiry-date-error-message",
            role: "alert",
          },
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-input-wrapper"],
        },
        {
          tagName: "label",
          classNames: ["dco-input-label"],
          textContent: cvcLabelText,
        },
        {
          tagName: "div",
          classNames: [
            "dco-payment-method-card-form-input",
            "dco-payment-method-card-form-input-card-details",
            "dco-payment-method-card-form-input-cvc",
          ],
          attributes: {
            "data-processout-input": "cc-cvc",
            "data-processout-placeholder": cvcPlaceholder,
          },
        },
        {
          tagName: "img",
          classNames: ["dco-card-cvc-icon"],
          attributes: {
            src: this.processOutInstance.endpoint("js", CARD_CVC_ICON),
            alt: "",
            "aria-hidden": "true",
          },
        },
        {
          tagName: "span",
          classNames: ["dco-payment-method-card-form-input-error-message"],
          attributes: {
            id: "cvc-error-message",
            role: "alert",
          },
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-input-wrapper"],
        },
        {
          tagName: "label",
          classNames: ["dco-input-label"],
          attributes: {
            for: "cardholder-name-input",
          },
          textContent: Translations.getText("cardholder-name-label", this.paymentConfig.locale),
        },
        {
          tagName: "input",
          classNames: [
            "dco-payment-method-card-form-input",
            "dco-payment-method-card-form-input-cardholder-name",
          ],
          attributes: {
            id: "cardholder-name-input",
            name: "cardholder-name",
            placeholder: Translations.getText("cardholder-name-label", this.paymentConfig.locale),
            autocomplete: "cc-name",
          },
        },
        {
          tagName: "span",
          classNames: ["dco-payment-method-card-form-input-error-message"],
          attributes: {
            id: "cardholder-name-error-message",
            role: "alert",
          },
        },
        {
          tagName: "img",
          classNames: ["dco-card-scheme-logo"],
          attributes: {
            src: this.processOutInstance.endpoint("js", CARD_SCHEMES_ASSETS.visa),
            hidden: "true",
          },
        },
      ])

      if (!this.paymentMethod.card.scheme_selection_enabled) {
        HTMLElements.appendChildren(cardNumberInput, [cardSchemeLogo])
      }

      HTMLElements.appendChildren(cardNumberInputWrapper, [
        cardNumberLabel,
        cardNumberInput,
        cardNumberInputErrorMessage,
      ])

      HTMLElements.appendChildren(cardDetailsSectionInputsWrapper, [
        cardNumberInputWrapper,
        splitCardInputRow,
      ])

      HTMLElements.appendChildren(expiryDateInputWrapper, [
        expiryDateLabel,
        expiryDateInput,
        expiryDateInputErrorMessage,
      ])

      HTMLElements.appendChildren(cvcInput, [cvcInputIcon])

      HTMLElements.appendChildren(cvcInputWrapper, [cvcLabel, cvcInput, cvcInputErrorMessage])

      HTMLElements.appendChildren(splitCardInputRow, [expiryDateInputWrapper, cvcInputWrapper])

      HTMLElements.appendChildren(cardHolderNameInputWrapper, [
        cardHolderNameLabel,
        cardHolderNameInput,
        cardHolderNameInputErrorMessage,
      ])

      const children = [
        cardDetailsSectionTitle,
        cardDetailsSectionInputsWrapper,
        this.paymentMethod.card.cardholder_name_required ? cardHolderNameInputWrapper : null,
      ].filter(Boolean)

      HTMLElements.appendChildren(cardDetailsSection, children)

      return cardDetailsSection
    }

    private getCardDetailsSectionEventListeners() {
      const cardholderNameInput = document.querySelector(
        'input[name="cardholder-name"]',
      ) as HTMLInputElement

      cardholderNameInput &&
        cardholderNameInput.addEventListener("input", () => {
          this.cleanErrorMessages()
        })

      // ProcessOut inputs doesn't have onChange event, so we need to listen to messages from the iframe
      window.addEventListener("message", e => {
        if (e.origin === this.processOutInstance.endpoint("js", "")) {
          const eventData = e.data ? JSON.parse(e.data) : {}

          if (eventData.action === "inputEvent") {
            if (eventData.data && eventData.data.card_iin !== undefined) {
              this.handleIinRestrictionFromMessage(eventData.data)
            }

            this.cleanErrorMessages()
          }
        }
      })
    }

    private getCardBillingAddressSection() {
      if (this.paymentMethod.card.billing_address.collection_mode === "never") {
        return null
      }

      const [
        cardBillingAddressSection,
        cardBillingAddressSectionTitle,
        cardBillingAddressSectionInputsWrapper,
        billingAddressFieldsWrapper,
      ] = HTMLElements.createMultipleElements([
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-section"],
        },
        {
          tagName: "span",
          classNames: ["dco-payment-method-card-form-section-title"],
          textContent: Translations.getText(
            "billing-address-section-title",
            this.paymentConfig.locale,
          ),
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-billing-address-fields-wrapper"],
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-card-form-billing-address-fields"],
        },
      ])

      HTMLElements.appendChildren(cardBillingAddressSection, [
        cardBillingAddressSectionTitle,
        cardBillingAddressSectionInputsWrapper,
      ])

      HTMLElements.appendChildren(cardBillingAddressSectionInputsWrapper, [
        this.getCountryInput(billingAddressFieldsWrapper),
        billingAddressFieldsWrapper,
      ])

      return cardBillingAddressSection
    }

    private setButtonLoading() {
      const payButton = document.getElementById("dco-card-pay-button") as HTMLButtonElement

      payButton.disabled = true
      payButton.textContent = ""
      payButton.setAttribute(
        "aria-label",
        getStatusMessage("processing-payment-label", this.paymentConfig),
      )

      const spinner = HTMLElements.createElement({
        tagName: "span",
        classNames: ["dco-payment-method-button-pay-button-spinner"],
        attributes: {
          "aria-hidden": "true",
        },
      })

      HTMLElements.appendChildren(payButton, [spinner])
    }

    private getCountryInput(billingAddressFieldsWrapper: HTMLElement) {
      const countryInput = HTMLElements.createElement({
        tagName: "select",
        classNames: [
          "dco-payment-method-card-form-input",
          "dco-payment-method-card-form-input--placeholder",
        ],
        attributes: {
          id: "country-select",
          name: "country",
          placeholder: Translations.getText("country-label", this.paymentConfig.locale),
          "aria-label": Translations.getText("country-label", this.paymentConfig.locale),
        },
      })

      // Sort countries by name
      const countries = Object.keys(billingAddressConfig).sort((a, b) =>
        billingAddressConfig[a].name.localeCompare(billingAddressConfig[b].name),
      )
      const restrictedCountries =
        this.paymentMethod.card.billing_address.restrict_to_country_codes || []

      HTMLElements.appendChildren(countryInput, [
        this.getDefaultSelectOption(
          Translations.getText("select-country-placeholder", this.paymentConfig.locale),
        ),
      ])

      countries.forEach(country => {
        let shouldShow = restrictedCountries.length === 0 ? true : false

        restrictedCountries.forEach(restrictedCountry => {
          if (restrictedCountry === country) {
            shouldShow = true
          }
        })

        if (shouldShow) {
          const countryOption = HTMLElements.createElement({
            tagName: "option",
            textContent: billingAddressConfig[country].name,
            attributes: {
              value: country,
            },
          })

          HTMLElements.appendChildren(countryInput, [countryOption])
        }
      })

      countryInput.addEventListener("change", e => {
        const selectElement = e.target as HTMLSelectElement
        selectElement.classList.remove("dco-payment-method-card-form-input--placeholder")

        HTMLElements.replaceChildren(
          billingAddressFieldsWrapper,
          this.getBillingAddressField(selectElement.value),
        )
      })

      return countryInput
    }

    private getBillingAddressField(country: string) {
      const countryConfig = billingAddressConfig[country]
      const automaticMode = this.paymentMethod.card.billing_address.collection_mode === "automatic"
      const shouldShowPostcodeForAutomaticMode =
        country === "US" || country === "CA" || country === "GB"

      const noBillingAddressConfig = !countryConfig || !countryConfig.units

      if (noBillingAddressConfig || (automaticMode && !shouldShowPostcodeForAutomaticMode)) {
        return []
      }

      if (automaticMode && shouldShowPostcodeForAutomaticMode) {
        const postcodeLabel = billingAddressUnitsData(this.paymentConfig).postcode.placeholder

        return [
          HTMLElements.createElement({
            tagName: "input",
            classNames: ["dco-payment-method-card-form-input"],
            attributes: {
              name: "postcode",
              placeholder: postcodeLabel,
              "aria-label": postcodeLabel,
            },
          }),
        ]
      }

      let billingAddressFields = []

      countryConfig.units.forEach(unit => {
        let input

        if (unit === "state" && countryConfig.states) {
          input = HTMLElements.createElement({
            tagName: "select",
            classNames: [
              "dco-payment-method-card-form-input",
              "dco-payment-method-card-form-input--placeholder",
            ],
            attributes: {
              name: unit,
              "aria-label": Translations.getText("state-label", this.paymentConfig.locale),
            },
          })

          input.addEventListener("change", (e: Event) => {
            ;(e.target as HTMLSelectElement).classList.remove(
              "dco-payment-method-card-form-input--placeholder",
            )
          })

          HTMLElements.appendChildren(input, [
            this.getDefaultSelectOption(
              Translations.getText("select-state-placeholder", this.paymentConfig.locale),
            ),
          ])

          countryConfig.states.forEach(state => {
            const stateOption = HTMLElements.createElement({
              tagName: "option",
              textContent: state.name,
              attributes: {
                value: state.abbreviation,
              },
            })

            HTMLElements.appendChildren(input, [stateOption])
          })
        } else {
          const unitLabel = billingAddressUnitsData(this.paymentConfig)[unit].placeholder

          input = HTMLElements.createElement({
            tagName: "input",
            classNames: ["dco-payment-method-card-form-input"],
            attributes: {
              name: unit,
              placeholder: unitLabel,
              "aria-label": unitLabel,
            },
          })
        }

        billingAddressFields.push(input)
      })

      const cityPostCodeSplitRow = HTMLElements.createElement({
        tagName: "div",
        classNames: ["dco-payment-method-card-form-split-card-input-row"],
      })

      let mappedBillingAddressFields = []
      billingAddressFields.forEach(field => {
        if (field.getAttribute("name") === "city" || field.getAttribute("name") === "postcode") {
          HTMLElements.appendChildren(cityPostCodeSplitRow, [field])
        } else {
          mappedBillingAddressFields.push(field)
        }
      })

      return [...mappedBillingAddressFields, cityPostCodeSplitRow]
    }

    // Needs to do it here also because cardholder name is not validated by the card form
    private isCardHolderInputValid() {
      let cardholderNameValid = true

      const cardholderName = document.querySelector(
        'input[name="cardholder-name"]',
      ) as HTMLInputElement

      if (cardholderName && !cardholderName.value.length) {
        cardholderNameValid = false
      }

      return cardholderNameValid
    }

    private handleIinRestrictionFromMessage(data: any) {
      const restrictToIins = this.paymentMethod.card.restrict_to_iins

      if (!restrictToIins || restrictToIins.length === 0 || !data) {
        return
      }

      const iin = data.card_iin || ""

      if (iin.length === 0) {
        this.setCardRestrictionState(false)
        return
      }

      // card_iin may carry 6 or 8 digits (8 when the merchant opted into
      // exposeIIN8 and PCI rules allow), while configured entries can be 6 or
      // 8 digits, so match on prefix: an allowed entry matches when the
      // detected IIN starts with it.
      const isAllowedIin = restrictToIins.some(function (allowedIin) {
        return allowedIin.length > 0 && iin.substring(0, allowedIin.length) === allowedIin
      })

      this.setCardRestrictionState(!isAllowedIin)
    }

    private validateCardRestrictions(schemes: string[]) {
      const restrictToSchemes = this.paymentMethod.card.restrict_to_schemes

      if (!restrictToSchemes || restrictToSchemes.length === 0) {
        return
      }

      if (schemes.length === 0) {
        this.setCardRestrictionState(false)
        return
      }

      // The backend matches schemes case-insensitively (EqualFold), so we
      // lowercase the allowlist to mirror that behaviour.
      const allowedSchemes = restrictToSchemes.map(function (scheme) {
        return scheme.toLowerCase()
      })

      var hasAllowedScheme = false

      schemes.forEach(function (scheme) {
        // Compare both the detected (hyphenated) code and its platform alias
        // (space-separated), e.g. "american-express" and "american express".
        const candidates = [scheme, schemeRestrictionAliases[scheme]]

        candidates.forEach(function (candidate) {
          if (candidate && allowedSchemes.indexOf(candidate.toLowerCase()) !== -1) {
            hasAllowedScheme = true
          }
        })
      })

      this.setCardRestrictionState(!hasAllowedScheme)
    }

    private setCardRestrictionState(isRestricted: boolean) {
      this.isCardRestricted = isRestricted

      const payButton = document.getElementById("dco-card-pay-button") as HTMLButtonElement
      const errorMessage = document.getElementById("card-number-error-message")

      if (isRestricted) {
        if (payButton) {
          payButton.disabled = true
        }

        if (errorMessage) {
          errorMessage.textContent = Translations.getText(
            "card-not-supported-error-message",
            this.paymentConfig.locale,
          )
        }
      } else {
        if (payButton) {
          payButton.disabled = false
        }

        if (errorMessage) {
          errorMessage.textContent = ""
        }
      }
    }

    private handleValidationError(error) {
      switch (error.code) {
        case "card.invalid-number":
          const cardNumberErrorMessage = document.getElementById("card-number-error-message")

          if (cardNumberErrorMessage) {
            cardNumberErrorMessage.textContent = Translations.getText(
              "card-number-error-message",
              this.paymentConfig.locale,
            )
          }
          break
        case "card.invalid-month":
        case "card.invalid-year":
        case "card.invalid-date":
          const cardExpiryErrorMessage = document.getElementById("expiry-date-error-message")

          if (cardExpiryErrorMessage) {
            cardExpiryErrorMessage.textContent = Translations.getText(
              "expiry-date-error-message",
              this.paymentConfig.locale,
            )
          }
          break
        case "card.missing-cvc":
        case "card.invalid-cvc":
          const cardCvcErrorMessage = document.getElementById("cvc-error-message")

          if (cardCvcErrorMessage) {
            cardCvcErrorMessage.textContent = Translations.getText(
              "cvc-error-message",
              this.paymentConfig.locale,
            )
          }
          break
        case "card.missing-name":
          const cardNameErrorMessage = document.getElementById("cardholder-name-error-message")

          if (cardNameErrorMessage) {
            cardNameErrorMessage.textContent = Translations.getText(
              "cardholder-name-error-message",
              this.paymentConfig.locale,
            )
          }
          break
        default:
          break
      }
    }

    private cleanErrorMessages() {
      const cardForm = document.getElementById("card-form")

      cardForm
        .querySelectorAll(".dco-payment-method-card-form-input-error-message")
        .forEach(errorMessage => {
          if (this.isCardRestricted && errorMessage.id === "card-number-error-message") {
            return
          }

          errorMessage.textContent = ""
        })

      const payButton = document.getElementById("dco-card-pay-button") as HTMLButtonElement

      if (payButton) {
        payButton.disabled = this.isCardRestricted
      }
    }

    private getDefaultSelectOption(text: string) {
      const defaultStateOption = HTMLElements.createElement({
        tagName: "option",
        textContent: text,
        attributes: {
          value: "",
          selected: "selected",
          disabled: "disabled",
        },
      })

      return defaultStateOption
    }
  }
}
