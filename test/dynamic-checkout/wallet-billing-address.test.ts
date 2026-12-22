import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadDynamicCheckout } from "../support/loadNamespace"

let ProcessOut: Record<string, any>

beforeEach(() => {
  ProcessOut = loadDynamicCheckout().namespace
})

function createPaymentConfig(requireBillingAddress?: boolean) {
  const paymentConfig = new ProcessOut.DynamicCheckoutPaymentConfig({
    projectId: "proj_test",
    invoiceId: "iv_test",
    requireBillingAddress,
  })

  paymentConfig.setInvoiceDetails({ payment_methods: [], return_url: "https://merchant.test" })

  return paymentConfig
}

describe("requireBillingAddress option", () => {
  it("is off by default", () => {
    expect(createPaymentConfig().getConfig().requireBillingAddress).toBe(false)
    expect(createPaymentConfig(true).getConfig().requireBillingAddress).toBe(true)
  })
})

describe("Google Pay", () => {
  const invoiceData = {
    id: "iv_test",
    name: "Order",
    amount: "10.00",
    currency: "USD",
    payment_methods: [
      {
        type: "googlepay",
        googlepay: {
          allowed_auth_methods: ["PAN_ONLY"],
          allowed_card_networks: ["VISA"],
          gateway: "processout",
          gateway_merchant_id: "test-merchant",
        },
      },
    ],
  }
  const token = JSON.stringify({ signature: "sig" })

  // Approves the payment sheet and returns the data given to tokenize
  async function approve(requireBillingAddress: boolean, billingAddress?: Record<string, string>) {
    const processOutInstance = { tokenize: vi.fn() }
    const client = new ProcessOut.GooglePayClient(
      processOutInstance,
      createPaymentConfig(requireBillingAddress),
    )
    const paymentData = {
      paymentMethodData: {
        tokenizationData: { token },
        info: billingAddress ? { billingAddress } : {},
      },
    }
    client.googleClient = { loadPaymentData: () => Promise.resolve(paymentData) }

    client.makePayment(invoiceData, () => ({}))
    await vi.waitFor(() => expect(processOutInstance.tokenize).toHaveBeenCalledOnce())

    return processOutInstance.tokenize.mock.calls[0][1]
  }

  function getCardParameters(requireBillingAddress: boolean) {
    const client = new ProcessOut.GooglePayClient({}, createPaymentConfig(requireBillingAddress))
    client.preparePaymentRequest(invoiceData)

    return client.paymentRequest.allowedPaymentMethods[0].parameters
  }

  const billingAddress = {
    name: "Jane Doe",
    address1: "1600 Amphitheatre Pkwy",
    address2: "Building 40",
    address3: "Floor 2",
    locality: "Mountain View",
    administrativeArea: "CA",
    postalCode: "94043",
    countryCode: "US",
  }

  it("does not request or send the billing address when the option is off", async () => {
    expect(getCardParameters(false)).toEqual({
      allowedAuthMethods: ["PAN_ONLY"],
      allowedCardNetworks: ["VISA"],
    })
    expect(await approve(false, billingAddress)).toEqual({})
  })

  it("requests the full billing address when the option is on", () => {
    expect(getCardParameters(true)).toEqual({
      allowedAuthMethods: ["PAN_ONLY"],
      allowedCardNetworks: ["VISA"],
      billingAddressRequired: true,
      billingAddressParameters: { format: "FULL" },
    })
  })

  it("sends the billing address as the card contact when the option is on", async () => {
    expect(await approve(true, billingAddress)).toEqual({
      contact: {
        address1: "1600 Amphitheatre Pkwy",
        address2: "Building 40, Floor 2",
        city: "Mountain View",
        state: "CA",
        zip: "94043",
        country_code: "US",
      },
    })
  })

  it("sends no contact when Google Pay returns no billing address", async () => {
    expect(await approve(true)).toEqual({})
  })

  it("handles a partial billing address and drops a zip the API would reject", async () => {
    expect(await approve(true, { countryCode: "GB", postalCode: "12345678901234567" })).toEqual({
      contact: {
        address1: "",
        address2: "",
        city: "",
        state: "",
        zip: "",
        country_code: "GB",
      },
    })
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
        applepay: { country_code: "US", merchant_capabilities: [], merchant_id: "merchant.test" },
      },
    ],
  }

  function createSession(requireBillingAddress: boolean) {
    const newSession = vi.fn((_request: Record<string, unknown>) => ({}))
    const client = new ProcessOut.ApplePayClient(
      { applePay: { newSession } },
      createPaymentConfig(requireBillingAddress),
    )
    client.getSupportedNetworks = () => []

    const session = client.createApplePaySession(invoiceData)

    return { request: newSession.mock.calls[0][0], session }
  }

  it("does not request the billing address when the option is off", () => {
    const { request, session } = createSession(false)

    expect(request).not.toHaveProperty("requiredBillingContactFields")
    expect(session.useBillingContactAsCardAddress).toBe(false)
  })

  it("requests the billing address and saves it on the card when the option is on", () => {
    const { request, session } = createSession(true)

    expect(request.requiredBillingContactFields).toEqual(["postalAddress"])
    expect(session.useBillingContactAsCardAddress).toBe(true)
  })
})
