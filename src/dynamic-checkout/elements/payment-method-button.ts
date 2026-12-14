/// <reference path="../references.ts" />

module ProcessOut {
  export abstract class PaymentMethodButton {
    public element: HTMLElement
    protected processOutInstance: ProcessOut
    private radioButton?: HTMLInputElement

    constructor(
      processOutInstance: ProcessOut,
      name: string,
      logoUrl: string,
      id: string,
      rightContent?: HTMLElement,
      deleteMode: boolean = false,
      deletingAllowed: boolean = false,
      handleDeletePaymentMethod?: () => void,
      locale: string = "en",
    ) {
      this.processOutInstance = processOutInstance

      this.element = this.createElement(
        name,
        logoUrl,
        id,
        deleteMode,
        deletingAllowed,
        rightContent,
        handleDeletePaymentMethod,
        locale,
      )
    }

    private createElement(
      name: string,
      logoUrl: string,
      id: string,
      deleteMode: boolean,
      deletingAllowed: boolean,
      rightContent?: HTMLElement,
      handleDeletePaymentMethod?: () => void,
      locale: string = "en",
    ) {
      const [
        element,
        paymentMethodButtonWrapper,
        paymentMethodInfo,
        paymentMethodLogo,
        paymentMethodName,
        rightContentWrapper,
        radioButton,
        deleteButton,
        deleteButtonIcon,
      ] = HTMLElements.createMultipleElements([
        {
          tagName: "label",
          classNames: [
            "dco-payment-method-wrapper",
            deleteMode && "dco-payment-method-wrapper--delete-mode",
          ],
          attributes: {
            "data-id": id,
            for: `payment-method-${id}`,
          },
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-button-wrapper"],
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-button-info"],
        },
        {
          tagName: "img",
          classNames: ["dco-payment-method-button-info-logo"],
          attributes: {
            src: logoUrl,
            alt: name,
          },
        },
        {
          tagName: "span",
          textContent: name,
        },
        {
          tagName: "div",
          classNames: ["dco-payment-method-button-right-content-wrapper"],
        },
        {
          tagName: "input",
          classNames: ["dco-payment-method-button-radio-button"],
          attributes: {
            type: "radio",
            name: "payment-method",
            id: `payment-method-${id}`,
            value: id,
          },
        },
        {
          tagName: "button",
          classNames: ["dco-delete-payment-method-button"],
          attributes: {
            "aria-label": Translations.getText("delete-payment-method-label", locale),
          },
        },
        {
          tagName: "img",
          classNames: ["dco-delete-payment-method-icon"],
          attributes: {
            src: this.processOutInstance.endpoint("js", TRASH_ICON),
            alt: "",
          },
        },
      ])

      if (rightContent) {
        HTMLElements.appendChildren(rightContentWrapper, [rightContent])
      }

      HTMLElements.appendChildren(paymentMethodInfo, [paymentMethodLogo, paymentMethodName])
      HTMLElements.appendChildren(element, [paymentMethodButtonWrapper])
      HTMLElements.appendChildren(paymentMethodButtonWrapper, [
        paymentMethodInfo,
        rightContentWrapper,
      ])

      if (deleteMode && deletingAllowed) {
        HTMLElements.appendChildren(deleteButton, [deleteButtonIcon])
        HTMLElements.appendChildren(rightContentWrapper, [deleteButton])

        deleteButton.addEventListener("click", () => {
          deleteButton.setAttribute("disabled", "true")
          handleDeletePaymentMethod()
        })
      }

      if (!deleteMode) {
        HTMLElements.appendChildren(rightContentWrapper, [radioButton])
        this.radioButton = radioButton as HTMLInputElement
      }

      return element
    }

    // Runs the handler on every interaction with this payment method while it is the checked one:
    // selecting it (click or keyboard), but also clicking or focusing its form, which is the only
    // interaction left when coming back from a dismissed wallet sheet (the radio stays checked) or
    // when it is the sole, pre-checked method. Callers dedupe repeated calls.
    // Returns the guarded handler, so interactions the wrapper can't see (card fields live in
    // iframes) can report through it too.
    protected onPaymentMethodInteraction(handler: () => void): () => void {
      if (!this.radioButton) {
        return () => {}
      }

      const handleInteraction = () => {
        // A label click runs before the radio gets checked, the radio's own click follows it
        if (this.radioButton.checked) {
          handler()
        }
      }

      this.radioButton.addEventListener("change", handleInteraction)
      // Capture phase, so the selection is reported before the children's own handlers run
      // (e.g. an APM pay button that submits the payment and opens the redirect)
      this.element.addEventListener("click", handleInteraction, true)
      this.element.addEventListener("focusin", handleInteraction, true)

      return handleInteraction
    }

    public appendChildren(children: HTMLElement) {
      const childrenWrapper = HTMLElements.createElement({
        tagName: "div",
        classNames: ["dco-payment-method-button-general-children-container"],
      })

      HTMLElements.appendChildren(childrenWrapper, [children])
      HTMLElements.appendChildren(this.element, [childrenWrapper])
    }
  }
}
