import { beforeEach, describe, expect, it, vi } from "vitest"
import { CapturedEvent, loadDynamicCheckout } from "../support/loadNamespace"

const PAYMENT_SUBMITTED = "processout_dynamic_checkout_payment_submitted"
const PAYMENT_CANCELLED = "processout_dynamic_checkout_payment_cancelled"
const GOOGLE_PAY_LOAD_ERROR = "processout_dynamic_checkout_google_pay_load_error"

let ProcessOut: Record<string, any>
let dispatchedEvents: CapturedEvent[]

beforeEach(() => {
  const loaded = loadDynamicCheckout()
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

function getEventTypes() {
  return dispatchedEvents.map(event => event.type)
}

describe("Google Pay", () => {
  const invoiceData = {
    id: "iv_test",
    payment_methods: [{ type: "googlepay", display: { name: "GPay" } }],
  }
  const paymentData = {
    paymentMethodData: { tokenizationData: { token: JSON.stringify({ signature: "sig" }) } },
  }

  function createClient(loadPaymentData: () => Promise<unknown>) {
    const processOutInstance = { tokenize: vi.fn() }
    const client = new ProcessOut.GooglePayClient(processOutInstance, createPaymentConfig())
    client.googleClient = { loadPaymentData }

    return { client, processOutInstance }
  }

  it("dispatches payment_submitted before tokenizing once the user approves", async () => {
    const { client, processOutInstance } = createClient(() => Promise.resolve(paymentData))
    processOutInstance.tokenize.mockImplementation(() => {
      expect(getEventTypes()).toEqual([PAYMENT_SUBMITTED])
    })

    client.makePayment(invoiceData, () => ({}))
    await vi.waitFor(() => expect(processOutInstance.tokenize).toHaveBeenCalledOnce())

    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "google_pay",
      payment_method_display_name: "GPay",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches payment_cancelled, and not payment_submitted, when the payment sheet is dismissed", async () => {
    const { client, processOutInstance } = createClient(() =>
      Promise.reject({ statusCode: "CANCELED" }),
    )

    client.makePayment(invoiceData, () => ({}))
    await vi.waitFor(() => expect(dispatchedEvents).toHaveLength(2))

    // google_pay_load_error is still sent for one release, for backward compatibility
    expect(getEventTypes()).toEqual([PAYMENT_CANCELLED, GOOGLE_PAY_LOAD_ERROR])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "google_pay",
      payment_method_display_name: "GPay",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
    expect(dispatchedEvents[1].detail).toMatchObject({ statusCode: "CANCELED" })
    expect(processOutInstance.tokenize).not.toHaveBeenCalled()
  })

  it("dispatches only google_pay_load_error when Google Pay fails", async () => {
    const { client } = createClient(() => Promise.reject({ statusCode: "DEVELOPER_ERROR" }))

    client.makePayment(invoiceData, () => ({}))
    await vi.waitFor(() => expect(dispatchedEvents).toHaveLength(1))

    expect(getEventTypes()).toEqual([GOOGLE_PAY_LOAD_ERROR])
    expect(dispatchedEvents[0].detail).toMatchObject({ statusCode: "DEVELOPER_ERROR" })
  })
})

describe("Apple Pay", () => {
  const invoiceData = {
    id: "iv_test",
    name: "Order",
    amount: "10.00",
    currency: "USD",
    payment_methods: [
      {
        type: "applepay",
        display: { name: "Apple Pay (CAT)" },
        applepay: { country_code: "US", merchant_capabilities: [], merchant_id: "merchant.test" },
      },
    ],
  }

  function createSession() {
    const processOutInstance = { applePay: { newSession: () => ({}) } }
    const client = new ProcessOut.ApplePayClient(processOutInstance, createPaymentConfig())
    client.getSupportedNetworks = () => []

    return client.createApplePaySession(invoiceData)
  }

  it("dispatches payment_submitted when the user authorizes the payment", () => {
    const session = createSession()

    expect(dispatchedEvents).toHaveLength(0)

    session.onpaymentauthorizedPostprocess()

    expect(getEventTypes()).toEqual([
      PAYMENT_SUBMITTED,
      "processout_dynamic_checkout_apple_pay_authorized_post_process",
    ])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "apple_pay",
      payment_method_display_name: "Apple Pay (CAT)",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches payment_cancelled when the user dismisses the payment sheet", () => {
    const session = createSession()

    session.oncancel({})

    expect(getEventTypes()).toEqual([PAYMENT_CANCELLED])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "apple_pay",
      payment_method_display_name: "Apple Pay (CAT)",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  function createClient(newSession: () => unknown) {
    const client = new ProcessOut.ApplePayClient(
      { applePay: { newSession } },
      createPaymentConfig(),
    )
    client.getSupportedNetworks = () => []

    return client
  }

  function createSessionCallbacks() {
    const session = createClient(() => ({})).createApplePaySession(invoiceData)

    return { onSuccess: session.onmerchantvalidated, onError: session.onmerchantvalidationerror }
  }

  it("does not pass callbacks to the public newSession API", () => {
    const newSession = vi.fn((..._args: unknown[]) => ({}))

    createClient(newSession).createApplePaySession(invoiceData)

    expect(newSession.mock.calls[0]).toHaveLength(1)
    expect(dispatchedEvents).toHaveLength(0)
  })

  it("dispatches apple_pay_session_error and rethrows when the session cannot be constructed", () => {
    const sdkError = new TypeError("Invalid version")
    const client = createClient(() => {
      throw sdkError
    })

    expect(() => client.createApplePaySession(invoiceData)).toThrow(sdkError)
    expect(getEventTypes()).toEqual(["processout_dynamic_checkout_apple_pay_session_error"])
    expect(dispatchedEvents[0].detail).toMatchObject({
      error_type: "TypeError",
      error_message: "Invalid version",
    })
  })

  it("dispatches apple_pay_new_session when the session is created", () => {
    createSessionCallbacks().onSuccess()

    expect(getEventTypes()).toEqual(["processout_dynamic_checkout_apple_pay_new_session"])
    expect(dispatchedEvents[0].detail).toEqual({
      payment_method_name: "apple_pay",
      payment_method_display_name: "Apple Pay (CAT)",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })

  it("dispatches apple_pay_session_error with the error code and message", () => {
    createSessionCallbacks().onError({ code: "request.validation.error", message: "Bad domain" })

    expect(getEventTypes()).toEqual(["processout_dynamic_checkout_apple_pay_session_error"])
    expect(dispatchedEvents[0].detail).toEqual({
      error_type: "request.validation.error",
      error_message: "Bad domain",
      payment_method_name: "apple_pay",
      payment_method_display_name: "Apple Pay (CAT)",
      invoice_id: "iv_test",
      return_url: "https://merchant.test",
    })
  })
})
