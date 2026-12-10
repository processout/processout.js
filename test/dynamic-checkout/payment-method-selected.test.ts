import { beforeEach, describe, expect, it, vi } from "vitest"
import { createFakeDocument, FakeDomElement } from "../support/fakeDom"
import { CapturedEvent, loadDynamicCheckoutPaymentMethods } from "../support/loadNamespace"

const PAYMENT_METHOD_SELECTED = "processout_dynamic_checkout_payment_method_selected"
const PAYMENT_SUBMITTED = "processout_dynamic_checkout_payment_submitted"

let ProcessOut: Record<string, any>
let dispatchedEvents: CapturedEvent[]

beforeEach(() => {
  const loaded = loadDynamicCheckoutPaymentMethods(createFakeDocument())
  ProcessOut = loaded.namespace
  dispatchedEvents = loaded.dispatchedEvents
})

function createPaymentConfig() {
  const paymentConfig = new ProcessOut.DynamicCheckoutPaymentConfig({
    projectId: "proj_test",
    invoiceId: "iv_test",
  })

  paymentConfig.setInvoiceDetails({ payment_methods: [], return_url: "https://merchant.test" })

  return paymentConfig
}

function createProcessOutInstance() {
  return {
    endpoint: (_subdomain: string, path: string) => `https://js.processout.test${path}`,
    makeCardPayment: vi.fn(),
    handleAction: vi.fn(),
    setupNativeApm: vi.fn(() => ({ setTheme: vi.fn(), mount: vi.fn() })),
  }
}

function getEventTypes() {
  return dispatchedEvents.map(event => event.type)
}

function getSelectedEvents() {
  return dispatchedEvents.filter(event => event.type === PAYMENT_METHOD_SELECTED)
}

const logo = {
  dark_url: { vector: "dark.svg", raster: "dark.png" },
  light_url: { vector: "light.svg" },
}

const cardPaymentMethod = {
  type: "card",
  display: { name: "Card", logo },
  card: {},
}

const redirectApmPaymentMethod = {
  type: "apm",
  display: { name: "PayPal", logo },
  apm: { gateway_name: "paypal", redirect_url: "https://pay.test/paypal" },
}

const nativeApmPaymentMethod = {
  type: "apm",
  display: { name: "MB WAY", logo },
  apm: { gateway_name: "mbway", gateway_configuration_id: "gway_conf_test" },
}

const savedCardPaymentMethod = {
  type: "card_customer_token",
  display: { name: "Visa •••• 4242", description: "Expires 12/30", logo },
  card_customer_token: { customer_token_id: "tok_card", deleting_allowed: true },
}

const savedApmPaymentMethod = {
  type: "apm_customer_token",
  display: { name: "PayPal", description: "buyer@paypal.test", logo },
  apm_customer_token: {
    customer_token_id: "tok_apm",
    gateway_name: "paypal",
    gateway_logo: logo,
    redirect_url: "https://pay.test/paypal-token",
    deleting_allowed: true,
  },
}

// Picks the radio button the way the browser does when the buyer clicks the label or uses the
// arrow keys: it becomes checked and emits "change"
function selectRadio(element: FakeDomElement, checked = true) {
  const radio = element.querySelector(".dco-payment-method-button-radio-button")!
  radio.checked = checked
  radio.dispatchEvent({ type: "change" })
}

function createRegularPaymentMethods(paymentConfig = createPaymentConfig()) {
  // Their forms rely on the full SDK; the selection wiring lives in the constructor
  const noopElement = () => new FakeDomElement("div")
  ProcessOut.CardPaymentMethod.prototype.getChildrenElement = noopElement
  ProcessOut.CardPaymentMethod.prototype.setupCardForm = () => {}
  ProcessOut.ApmPaymentMethod.prototype.getChildrenElement = noopElement
  ProcessOut.NativeApmPaymentMethod.prototype.getNativeApmWrapper = noopElement

  const processOutInstance = createProcessOutInstance()
  const args = [paymentConfig, {}, () => new FakeDomElement("div")]

  return {
    card: new ProcessOut.CardPaymentMethod(processOutInstance, cardPaymentMethod, ...args),
    redirectApm: new ProcessOut.ApmPaymentMethod(
      processOutInstance,
      redirectApmPaymentMethod,
      ...args,
    ),
    nativeApm: new ProcessOut.NativeApmPaymentMethod(
      processOutInstance,
      nativeApmPaymentMethod,
      ...args,
    ),
  }
}

describe("DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent", () => {
  const savedCard = {
    payment_method_name: "card",
    payment_method_display_name: "Visa •••• 4242",
    payment_method_type: "card_customer_token",
    customer_token_id: "tok_card",
  }

  it("dispatches payment_method_selected with the invoice details of the checkout", () => {
    ProcessOut.DynamicCheckoutEventsUtils.dispatchPaymentMethodSelectedEvent(
      createPaymentConfig(),
      savedCard,
    )

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    expect(dispatchedEvents[0].detail).toEqual({
      ...savedCard,
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("skips a repeated selection only when asked to", () => {
    const { dispatchPaymentMethodSelectedEvent } = ProcessOut.DynamicCheckoutEventsUtils
    const paymentConfig = createPaymentConfig()

    dispatchPaymentMethodSelectedEvent(paymentConfig, savedCard)
    dispatchPaymentMethodSelectedEvent(paymentConfig, savedCard)
    dispatchPaymentMethodSelectedEvent(paymentConfig, savedCard, { onlyIfChanged: true })
    dispatchPaymentMethodSelectedEvent(
      paymentConfig,
      { ...savedCard, customer_token_id: "tok_other" },
      { onlyIfChanged: true },
    )

    expect(getSelectedEvents().map(event => event.detail.customer_token_id)).toEqual([
      "tok_card",
      "tok_card",
      "tok_other",
    ])
  })

  it("keeps the selection state per checkout instance", () => {
    const { dispatchPaymentMethodSelectedEvent } = ProcessOut.DynamicCheckoutEventsUtils

    dispatchPaymentMethodSelectedEvent(createPaymentConfig(), savedCard, { onlyIfChanged: true })
    dispatchPaymentMethodSelectedEvent(createPaymentConfig(), savedCard, { onlyIfChanged: true })

    expect(getSelectedEvents()).toHaveLength(2)
  })
})

describe("regular payment methods", () => {
  it("dispatches payment_method_selected for the card when its radio button gets checked", () => {
    const { card } = createRegularPaymentMethods()

    expect(dispatchedEvents).toHaveLength(0)

    selectRadio(card.element)

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "card",
      payment_method_display_name: "Card",
      payment_method_type: "card",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches payment_method_selected for a redirect APM with its gateway name", () => {
    const { redirectApm } = createRegularPaymentMethods()

    selectRadio(redirectApm.element)

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "paypal",
      payment_method_display_name: "PayPal",
      payment_method_type: "apm",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches payment_method_selected for a native APM with its gateway name", () => {
    const { nativeApm } = createRegularPaymentMethods()

    selectRadio(nativeApm.element)

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "mbway",
      payment_method_display_name: "MB WAY",
      payment_method_type: "apm",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches again every time the buyer switches payment method", () => {
    const { card, redirectApm, nativeApm } = createRegularPaymentMethods()

    selectRadio(card.element)
    selectRadio(redirectApm.element)
    selectRadio(nativeApm.element)
    selectRadio(card.element)

    expect(getSelectedEvents().map(event => event.detail.payment_method_name)).toEqual([
      "card",
      "paypal",
      "mbway",
      "card",
    ])
  })

  it("dispatches once while the buyer keeps interacting with the selected form", () => {
    const { card } = createRegularPaymentMethods()

    selectRadio(card.element)
    card.element.dispatchEvent({ type: "click" })
    card.element.dispatchEvent({ type: "focusin" })
    card.element.dispatchEvent({ type: "click" })

    expect(getSelectedEvents()).toHaveLength(1)
  })

  it("does not dispatch for interactions with a payment method that is not checked", () => {
    const { card } = createRegularPaymentMethods()

    selectRadio(card.element, false)
    // A label click (or tabbing onto an unchecked radio) happens before it gets checked
    card.element.dispatchEvent({ type: "click" })
    card.element.dispatchEvent({ type: "focusin" })

    expect(dispatchedEvents).toHaveLength(0)
  })

  it("dispatches for the sole, pre-checked payment method on the first interaction", () => {
    const { card } = createRegularPaymentMethods()
    // What DynamicCheckoutPaymentMethodsView does when there is a single regular method
    card.element.querySelector(".dco-payment-method-button-radio-button")!.checked = true

    expect(dispatchedEvents).toHaveLength(0)

    card.element.dispatchEvent({ type: "focusin" })
    card.element.dispatchEvent({ type: "click" })

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    expect(dispatchedEvents[0].detail.payment_method_name).toBe("card")
  })

  it("dispatches again when the buyer comes back to the card after dismissing Google Pay", () => {
    const paymentConfig = createPaymentConfig()
    const { card } = createRegularPaymentMethods(paymentConfig)
    const googlePay = new ProcessOut.GooglePayClient(createProcessOutInstance(), paymentConfig)
    // The dismissed payment sheet leaves the payment methods view (and the checked card) as it was
    googlePay.makePayment = vi.fn()

    selectRadio(card.element)
    googlePay.handleButtonClick(
      { id: "iv_test", payment_methods: [{ type: "googlepay", display: { name: "GPay" } }] },
      () => ({}),
    )
    card.element.dispatchEvent({ type: "click" })
    card.element.dispatchEvent({ type: "click" })

    expect(getSelectedEvents().map(event => event.detail.payment_method_name)).toEqual([
      "card",
      "google_pay",
      "card",
    ])
  })
})

describe("saved payment methods", () => {
  function createSavedPaymentMethods(deleteMode = false) {
    const processOutInstance = createProcessOutInstance()
    const args = [createPaymentConfig(), {}, () => new FakeDomElement("div"), deleteMode, () => {}]

    return {
      processOutInstance,
      savedCard: new ProcessOut.SavedCardPaymentMethod(
        processOutInstance,
        savedCardPaymentMethod,
        ...args,
      ),
      savedApm: new ProcessOut.SavedApmPaymentMethod(
        processOutInstance,
        savedApmPaymentMethod,
        ...args,
      ),
    }
  }

  it("dispatches payment_method_selected for a saved card before submitting the payment", () => {
    const { savedCard, processOutInstance } = createSavedPaymentMethods()

    savedCard.element.dispatchEvent({ type: "click" })

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED, PAYMENT_SUBMITTED])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "card",
      payment_method_display_name: "Visa •••• 4242",
      payment_method_type: "card_customer_token",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
      customer_token_id: "tok_card",
    })
    expect(processOutInstance.makeCardPayment).toHaveBeenCalledOnce()
  })

  it("dispatches payment_method_selected for a saved APM before opening its redirect", () => {
    const { savedApm, processOutInstance } = createSavedPaymentMethods()

    savedApm.element.dispatchEvent({ type: "click" })

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED, PAYMENT_SUBMITTED])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "paypal",
      payment_method_display_name: "PayPal",
      payment_method_type: "apm_customer_token",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
      customer_token_id: "tok_apm",
    })
    expect(processOutInstance.handleAction).toHaveBeenCalledOnce()
  })

  it("dispatches on every click, since each one starts a payment", () => {
    const { savedCard } = createSavedPaymentMethods()

    savedCard.element.dispatchEvent({ type: "click" })
    savedCard.element.dispatchEvent({ type: "click" })

    expect(getSelectedEvents()).toHaveLength(2)
  })

  it("does not dispatch from the saved payment methods manager (delete mode)", () => {
    const { savedCard, savedApm } = createSavedPaymentMethods(true)

    savedCard.element.dispatchEvent({ type: "click" })
    savedApm.element.dispatchEvent({ type: "click" })

    expect(dispatchedEvents).toHaveLength(0)
  })
})

describe("express wallets", () => {
  const invoiceData = {
    id: "iv_test",
    payment_methods: [
      { type: "googlepay", display: { name: "GPay" } },
      { type: "applepay", display: { name: "Apple Pay (CAT)" } },
    ],
  }

  it("dispatches payment_method_selected for Google Pay before the payment sheet opens", () => {
    const client = new ProcessOut.GooglePayClient(createProcessOutInstance(), createPaymentConfig())
    client.makePayment = vi.fn(() => {
      expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    })

    client.handleButtonClick(invoiceData, () => ({}))

    expect(client.makePayment).toHaveBeenCalledOnce()
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "google_pay",
      payment_method_display_name: "GPay",
      payment_method_type: "googlepay",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches payment_method_selected for Apple Pay before the session is created", () => {
    const client = new ProcessOut.ApplePayClient(createProcessOutInstance(), createPaymentConfig())
    client.tokenizeApplePay = vi.fn(() => {
      expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    })

    client.handleButtonClick(invoiceData, () => ({}))

    expect(client.tokenizeApplePay).toHaveBeenCalledOnce()
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "apple_pay",
      payment_method_display_name: "Apple Pay (CAT)",
      payment_method_type: "applepay",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })
})

describe("selection timing and card fields", () => {
  const radioSelector = ".dco-payment-method-button-radio-button"

  it("dispatches before the handlers of the payment method's children run", () => {
    const { redirectApm } = createRegularPaymentMethods()
    redirectApm.element.querySelector(radioSelector)!.checked = true

    // Stands in for the APM pay button, which submits the payment and opens the redirect
    const payButton = new FakeDomElement("button")
    redirectApm.element.appendChild(payButton)
    let eventTypesWhenPayClicked: string[] = []
    payButton.addEventListener("click", () => {
      eventTypesWhenPayClicked = getEventTypes()
    })

    payButton.dispatchEvent({ type: "click" })

    expect(eventTypesWhenPayClicked).toEqual([PAYMENT_METHOD_SELECTED])
  })

  it("dispatches when the buyer focuses a card field of the checked card", () => {
    const setupCardForm = ProcessOut.CardPaymentMethod.prototype.setupCardForm
    createRegularPaymentMethods()
    ProcessOut.CardPaymentMethod.prototype.setupCardForm = setupCardForm
    ProcessOut.CardPaymentMethod.prototype.getCardDetailsSectionEventListeners = () => {}
    ProcessOut.CardPaymentMethod.prototype.getCardFormOptions = () => ({})

    // The card fields are iframes: only their own focus notifications reach the checkout
    const createField = () => {
      const handlers: Record<string, () => void> = {}
      return {
        addEventListener: (type: string, handler: () => void) => {
          handlers[type] = handler
        },
        focus: () => handlers.focus && handlers.focus(),
      }
    }
    const fields = { number: createField(), expiry: createField(), cvc: createField() }
    const processOutInstance = {
      ...createProcessOutInstance(),
      setupForm: (_form: unknown, _options: unknown, onReady: (cardForm: unknown) => void) =>
        onReady({
          getNumberField: () => fields.number,
          getExpiryField: () => fields.expiry,
          getCVCField: () => fields.cvc,
          addEventListener: () => {},
        }),
    }

    const card = new ProcessOut.CardPaymentMethod(
      processOutInstance,
      cardPaymentMethod,
      createPaymentConfig(),
      {},
      () => new FakeDomElement("div"),
    )

    fields.number.focus()
    expect(dispatchedEvents).toHaveLength(0)

    card.element.querySelector(radioSelector)!.checked = true
    fields.cvc.focus()
    fields.number.focus()
    fields.expiry.focus()

    expect(getEventTypes()).toEqual([PAYMENT_METHOD_SELECTED])
    expect(dispatchedEvents[0].detail.payment_method_name).toBe("card")
  })
})
