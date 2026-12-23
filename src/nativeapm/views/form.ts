/// <reference path="../references.ts" />

type NativeApmFormData = {
  gateway: any
  parameters: NativeApmInputData[]
  invoice: {
    amount: string
    currency_code: string
  }
  customerInstructions?: NativeApmCustomerInstructionsValues
}

/**
 * ProcessOut module/namespace
 */
module ProcessOut {
  /**
   * ProcessOut Native APM class for handling form view
   */
  export class NativeApmFormView {
    /**
     * Native APM form element
     * @type {HTMLFormElement}
     */
    formElement: HTMLFormElement

    /**
     * Native APM submit button element
     * @type {NativeApmButton}
     */
    submitButton: NativeApmButton

    /**
     * Native APM inputs of the form
     * @type {NativeApmInput[]}
     */
    formInputs: NativeApmInput[]

    /**
     * Theme of the Native APM widget
     * @type {NativeApmThemeConfigType}
     */
    theme: NativeApmThemeConfigType

    /**
     * Handler fuctnion which fires on form submit
     * @type {Function}
     */
    onSubmitHandler: Function

    /**
     * Form data like configuration of inputs etc
     * @type {NativeApmFormData}
     */
    formData: NativeApmFormData

    /**
     * Prefilled data of the user
     * @type {any}
     */
    prefilledData: PrefilledData

    /**
     * ProcessOut instance
     * @type {ProcessOut}
     */
    processOut: ProcessOut

    /**
     * Custom pay button text override
     * @type {string}
     */
    payButtonText?: string

    /**
     * Markdown library instance used to render the customer message
     * @type {any}
     */
    markdownLibraryInstance: any

    /**
     * Container of the customer message and QR code
     * @type {HTMLElement}
     */
    instructionsElement: HTMLElement

    /**
     * Native APM Form constructor
     */
    constructor(
      processOut: ProcessOut,
      formData: NativeApmFormData,
      onSubmitHandler: Function,
      theme: NativeApmThemeConfigType,
      prefilledData: PrefilledData,
      payButtonText?: string,
      markdownLibraryInstance?: any,
    ) {
      if (!formData) {
        throw new Exception(
          "default",
          "Form data is not defined. You must provide valid form data to create the form view.",
        )
      }

      this.theme = theme
      this.processOut = processOut
      this.prefilledData = prefilledData
      this.formData = formData
      this.payButtonText = payButtonText
      this.markdownLibraryInstance = markdownLibraryInstance
      this.onSubmitHandler = onSubmitHandler
      this.formInputs = this.createFormInputs()
      this.submitButton = this.createSubmitButton()
      this.formElement = this.createFormElement()
    }

    /**
     * This function returns the form view element
     */
    public getViewElement() {
      return this.formElement
    }

    /**
     * This function creates the form element
     */
    private createFormElement() {
      const form = document.createElement("form")
      const inputsWrapper = document.createElement("div")
      const paymentProviderImage = this.createPaymentProviderImage()

      form.setAttribute("class", "native-apm-form")
      inputsWrapper.setAttribute("class", "native-apm-form-inputs-wrapper")

      StylesUtils.styleElement(form, this.theme.form)
      this.styleInputsWrapper(inputsWrapper)

      this.formInputs.forEach(input => {
        inputsWrapper.appendChild(input.getInputElement())
      })

      form.appendChild(paymentProviderImage)
      if (this.hasCustomerInstructions()) {
        form.appendChild(this.createInstructionsElement())
      }
      form.appendChild(inputsWrapper)
      form.appendChild(this.submitButton.getButtonElement())

      form.addEventListener("submit", this.submitForm.bind(this))

      return form
    }

    /**
     * This function draws the customer instructions again, once the markdown and QR code libraries are loaded
     */
    public refreshCustomerInstructions(markdownLibraryInstance: any) {
      if (!this.instructionsElement) {
        return
      }

      this.markdownLibraryInstance = markdownLibraryInstance
      this.instructionsElement.innerHTML = ""
      this.renderCustomerInstructions()
    }

    /**
     * This function checks whether the step sent a customer message or a QR code
     */
    private hasCustomerInstructions() {
      return (
        !!NativeApmCustomerInstructions.getMessage(this.formData.customerInstructions) ||
        !!NativeApmCustomerInstructions.getBarcode(this.formData.customerInstructions)
      )
    }

    /**
     * This function creates the container of the customer message and QR code sent with the step
     */
    private createInstructionsElement() {
      this.instructionsElement = document.createElement("div")
      this.instructionsElement.setAttribute("class", "native-apm-instructions")
      this.renderCustomerInstructions()

      return this.instructionsElement
    }

    /**
     * A rendering error must never break the form, so the instructions are skipped instead.
     */
    private renderCustomerInstructions() {
      const message = NativeApmCustomerInstructions.getMessage(this.formData.customerInstructions)
      const barcode = NativeApmCustomerInstructions.getBarcode(this.formData.customerInstructions)

      try {
        if (message) {
          this.instructionsElement.appendChild(
            NativeApmCustomerInstructions.createMessageElement(
              this.markdownLibraryInstance,
              this.theme,
              message,
            ),
          )
        }

        if (barcode) {
          this.instructionsElement.appendChild(
            NativeApmCustomerInstructions.createQrCodeElement(this.theme, barcode),
          )
        }
      } catch (error) {
        console.error("Failed to render native APM customer instructions", error)
      }
    }

    /**
     * This function creates the form inputs
     */
    private createFormInputs() {
      return this.formData.parameters.map((parameter: any) => {
        const prefilledValue = this.prefilledData[parameter.key]
        return new NativeApmInput(this.processOut, parameter, this.theme, prefilledValue)
      })
    }

    /**
     * This function creates the submit button of the form
     */
    private createSubmitButton() {
      const buttonText =
        this.payButtonText ||
        `${TextUtils.getText("submitButtonText")} ${this.formData.invoice.amount} ${this.formData.invoice.currency_code}`

      return new NativeApmButton(buttonText, this.theme)
    }

    /**
     * This function creates the payment provider image element
     */
    private createPaymentProviderImage() {
      const merchantImg = document.createElement("img")

      merchantImg.setAttribute("class", "native-apm-payment-provider-logo")
      merchantImg.setAttribute("src", this.formData.gateway.logo_url)

      StylesUtils.styleElement(merchantImg, this.theme.logo)

      return merchantImg
    }

    /**
     * This function fires when the form is submitted
     */
    private submitForm(event: Event) {
      event.preventDefault()

      const isFormValid = this.formInputs.every(input => input.getInputInstance().validate())

      if (isFormValid) {
        const values = this.getValuesFromInputs()

        this.submitButton.setLoadingState()

        this.onSubmitHandler(
          values,
          () => this.submitButton.resetLoadingState(),
          (invalid_fields: Array<any>) => this.handleApiValidationErrors(invalid_fields),
        )
      }
    }

    /**
     * This function sets error message for invalid inputs after API validation
     */
    private handleApiValidationErrors(invalid_fields) {
      return invalid_fields.forEach(invalidField => this.markInputAsNotValid(invalidField))
    }

    /**
     * This function fires when the form is submitted
     */
    private markInputAsNotValid(invalidInputData: { name: string; message: string }) {
      this.formInputs.forEach(input => {
        if (input.getInputInstance().inputData.key === invalidInputData.name) {
          input.getInputInstance().setErrorMessage()
        }
      })
    }

    /**
     * This function gets object with values of the form inputs
     */
    private getValuesFromInputs() {
      return this.formInputs.reduce((acc, input) => {
        return { ...acc, ...input.getInputValue() }
      }, {})
    }

    /**
     * This function styles inputs wrapper based on input type
     */
    private styleInputsWrapper(inputsWrapper: HTMLElement) {
      if (
        this.formInputs.length === 1 &&
        this.formInputs[0].getInputInstance().inputData.type === "numeric"
      ) {
        StylesUtils.styleElement(inputsWrapper, {
          ...this.theme.form.inputsWrapper,
          width: "auto",
        })
      } else {
        StylesUtils.styleElement(inputsWrapper, this.theme.form.inputsWrapper)
      }
    }
  }
}
