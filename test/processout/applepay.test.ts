import { describe, expect, it, vi } from "vitest"
import { loadApplePay } from "../support/loadNamespace"

class FakeApplePaySession {
  onvalidatemerchant: (event: { validationURL: string }) => void
  onpaymentmethodselected?: (event: unknown) => void
  completeMerchantValidation = vi.fn()
  abort = vi.fn()
  begin = vi.fn()
}

type Respond = (onSuccess: Function, onError: Function) => void

const merchantValidated: Respond = onSuccess =>
  onSuccess({ success: true, session_payload: { id: "merchant_session" } })
const merchantRejected: Respond = onSuccess =>
  onSuccess({ success: false, error_code: "bad.domain", message: "Bad domain" })
const requestFailed: Respond = (_onSuccess, onError) =>
  onError({}, {}, "processout-js.network-issue")

function setup(respond: Respond, configure: (applePay: any, calls: string[]) => void = () => {}) {
  const ProcessOut = loadApplePay(FakeApplePaySession)
  const instance = {
    endpoint: () => "https://api.test/applepay/sessions",
    apiRequest: (
      _method: string,
      _url: string,
      _body: unknown,
      onSuccess: Function,
      onError: Function,
    ) => respond(onSuccess, onError),
  }
  const calls: string[] = []
  const newSessionOnSuccess = vi.fn()
  const newSessionOnError = vi.fn()
  const onTokenizeError = vi.fn(() => calls.push("tokenize_error"))

  const applePay = new ProcessOut.ApplePayWrapper(instance).newSession(
    { total: { label: "Order", amount: "10.00" } },
    newSessionOnSuccess,
    newSessionOnError,
  )
  configure(applePay, calls)
  applePay.tokenize({}, vi.fn(), onTokenizeError)

  const session: FakeApplePaySession = applePay.getSession()
  const validateMerchant = () =>
    session.onvalidatemerchant({ validationURL: "https://apple.test/validate" })

  return {
    calls,
    session,
    validateMerchant,
    newSessionOnSuccess,
    newSessionOnError,
    onTokenizeError,
  }
}

describe("existing behaviour (no session handlers set)", () => {
  it("completes merchant validation without calling any handler", () => {
    const { calls, session, validateMerchant } = setup(merchantValidated)

    validateMerchant()

    expect(session.completeMerchantValidation).toHaveBeenCalledWith({ id: "merchant_session" })
    expect(session.abort).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it.each([
    ["the API rejects the merchant", merchantRejected, "bad.domain"],
    ["the request fails", requestFailed, "processout-js.network-issue"],
  ])("reports to the tokenize error handler and aborts when %s", (_name, respond, code) => {
    const { session, validateMerchant, onTokenizeError } = setup(respond)

    validateMerchant()

    expect(onTokenizeError).toHaveBeenCalledOnce()
    expect(onTokenizeError.mock.calls[0][0].code).toBe(code)
    expect(session.completeMerchantValidation).not.toHaveBeenCalled()
    expect(session.abort).toHaveBeenCalledOnce()
  })

  it.each([
    ["succeeds", merchantValidated],
    ["fails", merchantRejected],
  ])("never calls the callbacks given to newSession when validation %s", (_name, respond) => {
    const { validateMerchant, newSessionOnSuccess, newSessionOnError } = setup(respond)

    validateMerchant()

    expect(newSessionOnSuccess).not.toHaveBeenCalled()
    expect(newSessionOnError).not.toHaveBeenCalled()
  })
})

describe("session handlers", () => {
  it("calls onmerchantvalidated after the merchant validation is completed", () => {
    const { calls, session, validateMerchant } = setup(merchantValidated, (applePay, calls) => {
      applePay.onmerchantvalidated = () => {
        expect(session.completeMerchantValidation).toHaveBeenCalledOnce()
        calls.push("merchant_validated")
      }
    })

    validateMerchant()

    expect(calls).toEqual(["merchant_validated"])
  })

  it.each([
    ["the API rejects the merchant", merchantRejected, "bad.domain"],
    ["the request fails", requestFailed, "processout-js.network-issue"],
  ])(
    "calls onmerchantvalidationerror before the tokenize error handler when %s",
    (_name, respond, code) => {
      const onMerchantValidationError = vi.fn()
      const { calls, session, validateMerchant } = setup(respond, (applePay, calls) => {
        applePay.onmerchantvalidationerror = (err: unknown) => {
          onMerchantValidationError(err)
          calls.push("merchant_validation_error")
        }
      })

      validateMerchant()

      expect(calls).toEqual(["merchant_validation_error", "tokenize_error"])
      expect(onMerchantValidationError.mock.calls[0][0].code).toBe(code)
      expect(session.abort).toHaveBeenCalledOnce()
    },
  )

  it("calls onpaymentmethodselected when the user changes card on the sheet", () => {
    const onPaymentMethodSelected = vi.fn()
    const { session } = setup(merchantValidated, applePay => {
      applePay.onpaymentmethodselected = onPaymentMethodSelected
    })
    const event = { paymentMethod: { type: "credit" } }

    session.onpaymentmethodselected!(event)

    expect(onPaymentMethodSelected).toHaveBeenCalledWith(event)
  })

  it("leaves the session's onpaymentmethodselected unset when no handler is given", () => {
    const { session } = setup(merchantValidated)

    expect(session.onpaymentmethodselected).toBeUndefined()
  })

  it("still reports the error and aborts when onmerchantvalidationerror throws", () => {
    const { session, validateMerchant, onTokenizeError } = setup(merchantRejected, applePay => {
      applePay.onmerchantvalidationerror = () => {
        throw new Error("listener blew up")
      }
    })

    expect(validateMerchant).toThrow("listener blew up")
    expect(onTokenizeError).toHaveBeenCalledOnce()
    expect(session.abort).toHaveBeenCalledOnce()
  })
})

describe("billing contact as card address", () => {
  const billingContact = {
    addressLines: ["1 Infinite Loop", "Building 2", "Floor 3"],
    locality: "Cupertino",
    administrativeArea: "CA",
    postalCode: "95014",
    countryCode: "US",
  }

  // Creates the card on an authorized payment and returns the body sent to /cards
  function authorize(
    payment: Record<string, unknown>,
    options: { useBillingContact?: boolean; data?: Record<string, unknown> } = {},
  ) {
    const ProcessOut = loadApplePay(FakeApplePaySession)
    const apiRequest = vi.fn()
    const applePay = new ProcessOut.ApplePayWrapper({
      endpoint: (_api: string, path: string) => path,
      apiRequest,
    }).newSession({ total: { label: "Order", amount: "10.00" } })

    applePay.useBillingContactAsCardAddress = !!options.useBillingContact
    applePay.onpaymentauthorizedPostprocess = vi.fn()
    applePay.tokenize(options.data || {}, vi.fn(), vi.fn())
    applePay.getSession().onpaymentauthorized({ payment })

    const [, url, body] = apiRequest.mock.calls[0]
    expect(url).toBe("/cards")

    return body
  }

  it("does not send the billing contact when the option is off", () => {
    const body = authorize({ token: {}, billingContact })

    expect(body.contact).toBeUndefined()
    expect(body.applepay_response).toEqual({ token: {}, billingContact })
  })

  it("sends the billing contact as the card contact when the option is on", () => {
    const body = authorize({ token: {}, billingContact }, { useBillingContact: true })

    expect(body.contact).toEqual({
      address1: "1 Infinite Loop",
      address2: "Building 2, Floor 3",
      city: "Cupertino",
      state: "CA",
      zip: "95014",
      country_code: "US",
    })
  })

  it("keeps an address already given in the tokenize data", () => {
    const contact = { address1: "10 Downing St", country_code: "GB" }

    const body = authorize(
      { token: {}, billingContact },
      { useBillingContact: true, data: { contact } },
    )

    expect(body.contact).toEqual(contact)
  })

  it("leaves the contact untouched when Apple Pay returns no billing contact", () => {
    const body = authorize({ token: {} }, { useBillingContact: true })

    expect(body.contact).toBeUndefined()
  })

  it("handles a partial billing contact and drops a zip the API would reject", () => {
    const body = authorize(
      { token: {}, billingContact: { countryCode: "GB", postalCode: "12345678901234567" } },
      { useBillingContact: true },
    )

    expect(body.contact).toEqual({
      address1: "",
      address2: "",
      city: "",
      state: "",
      zip: "",
      country_code: "GB",
    })
  })
})
