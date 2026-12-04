import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadOpenerLoss } from "../support/loadNamespace"

let OpenerLoss: Record<string, any>

beforeEach(() => {
  OpenerLoss = loadOpenerLoss().DynamicCheckoutOpenerLossUtils
})

const tabClosed = { code: "customer.canceled", metadata: { reason: "tab_closed" } }
const overlayCancel = { code: "customer.canceled" }

function fakeDocument(hasFocus: boolean, visibilityState: string) {
  return { hasFocus: () => hasFocus, visibilityState }
}

function fakeProcessOut() {
  return { telemetryClient: { report: vi.fn() } }
}

describe("DynamicCheckoutOpenerLossUtils.getMode", () => {
  it.each([
    ["off", "off"],
    ["shadow", "shadow"],
    ["on", "on"],
    [undefined, "off"],
    ["", "off"],
    ["ON", "off"],
    ["unexpected", "off"],
  ])("maps %s to %s", (input, expected) => {
    expect(OpenerLoss.getMode(input)).toBe(expected)
  })
})

describe("DynamicCheckoutOpenerLossUtils.getVerdict", () => {
  it.each([
    [true, "visible", "real_close"],
    [false, "visible", "severed_link"],
    [true, "hidden", "severed_link"],
    [false, "hidden", "severed_link"],
  ])("hasFocus=%s visibility=%s is %s", (hasFocus, visibilityState, expected) => {
    expect(OpenerLoss.getVerdict({ hasFocus, visibilityState })).toBe(expected)
  })
})

describe("DynamicCheckoutOpenerLossUtils.isOpenerLoss", () => {
  const context = { gatewayName: "mercadopagomxcashinaccount", invoiceId: "iv_test" }

  it.each([
    // mode, hasFocus, visibility, expected pending, expected telemetry
    ["off", false, "hidden", false, false],
    [undefined, false, "hidden", false, false],
    ["shadow", false, "hidden", false, true],
    ["shadow", true, "visible", false, true],
    ["on", false, "hidden", true, true],
    ["on", true, "visible", false, true],
  ])(
    "mode=%s hasFocus=%s visibility=%s -> pending=%s, telemetry=%s",
    (mode, hasFocus, visibilityState, expectedPending, expectedTelemetry) => {
      const processOut = fakeProcessOut()

      const pending = OpenerLoss.isOpenerLoss(
        processOut,
        tabClosed,
        { ...context, mode },
        fakeDocument(hasFocus, visibilityState),
      )

      expect(pending).toBe(expectedPending)
      expect(processOut.telemetryClient.report).toHaveBeenCalledTimes(expectedTelemetry ? 1 : 0)
    },
  )

  it("ignores a cancel that isn't a closed tab, even in on mode", () => {
    const processOut = fakeProcessOut()
    const doc = fakeDocument(false, "hidden")

    expect(
      OpenerLoss.isOpenerLoss(processOut, overlayCancel, { ...context, mode: "on" }, doc),
    ).toBe(false)
    expect(
      OpenerLoss.isOpenerLoss(
        processOut,
        { code: "card.declined" },
        { ...context, mode: "on" },
        doc,
      ),
    ).toBe(false)
    expect(processOut.telemetryClient.report).not.toHaveBeenCalled()
  })

  it("reads the page state once, when it is called", () => {
    const processOut = fakeProcessOut()
    const hasFocus = vi.fn(() => false)

    OpenerLoss.isOpenerLoss(
      processOut,
      tabClosed,
      { ...context, mode: "on" },
      {
        hasFocus,
        visibilityState: "hidden",
      },
    )

    expect(hasFocus).toHaveBeenCalledOnce()
  })

  it("reports the verdict, page state and gateway at info level", () => {
    const processOut = fakeProcessOut()
    vi.spyOn(Date, "now").mockReturnValue(10_000)

    OpenerLoss.isOpenerLoss(
      processOut,
      tabClosed,
      { ...context, mode: "shadow", actionStartedAt: 7_500 },
      fakeDocument(false, "hidden"),
    )

    expect(processOut.telemetryClient.report).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "merchant.test",
        message: "dynamic checkout opener loss verdict",
        invoiceId: "iv_test",
        data: {
          mode: "shadow",
          verdict: "severed_link",
          gateway_name: "mercadopagomxcashinaccount",
          has_focus: false,
          visibility_state: "hidden",
          ms_since_action_start: 2_500,
          user_agent: "test-agent",
          in_app_browser: "none",
        },
      }),
      "info",
    )
    vi.restoreAllMocks()
  })
})

describe("DynamicCheckoutOpenerLossUtils.getTabClosedHandling", () => {
  const context = { gatewayName: "mercadopagomxcashinaccount", invoiceId: "iv_test" }

  it.each([
    // mode, hasFocus, visibility, expected handling
    ["off", true, "visible", "cancel"],
    ["off", false, "hidden", "cancel"],
    ["shadow", true, "visible", "cancel"],
    ["shadow", false, "hidden", "cancel"],
    ["on", false, "hidden", "opener_loss"],
    ["on", true, "visible", "confirm_close"],
  ])("mode=%s hasFocus=%s visibility=%s -> %s", (mode, hasFocus, visibilityState, expected) => {
    const handling = OpenerLoss.getTabClosedHandling(
      fakeProcessOut(),
      tabClosed,
      { ...context, mode },
      fakeDocument(hasFocus, visibilityState),
    )

    expect(handling).toBe(expected)
  })

  it("cancels a cancel that isn't a closed tab, even in on mode", () => {
    const handling = OpenerLoss.getTabClosedHandling(
      fakeProcessOut(),
      overlayCancel,
      { ...context, mode: "on" },
      fakeDocument(true, "visible"),
    )

    expect(handling).toBe("cancel")
  })
})

describe("DynamicCheckoutOpenerLossUtils.getInAppBrowser", () => {
  it.each([
    [
      "tiktok",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_34.8.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US",
    ],
    [
      "tiktok",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 trill_350504 BytedanceWebview/d8a21c6",
    ],
    [
      "instagram",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 339.0.3.12.91 (iPhone15,2; iOS 17_5; en_US)",
    ],
    [
      "facebook",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.40.108;FBBV/600000000]",
    ],
    [
      "webview",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36",
    ],
    [
      "webview",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    ],
    [
      "none",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    ],
    [
      "none",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1",
    ],
    [
      "none",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
    ],
    [
      "none",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
    ],
    ["none", ""],
  ])("detects %s", (expected, userAgent) => {
    expect(OpenerLoss.getInAppBrowser(userAgent)).toBe(expected)
  })
})

describe("DynamicCheckoutOpenerLossUtils.markRedirectUrl", () => {
  it.each([
    [
      "https://checkout.processout.com/proj_1/iv_1/redirect/gway_conf_1",
      "https://checkout.processout.com/proj_1/iv_1/redirect/gway_conf_1?po_flow=dynamic-checkout",
    ],
    [
      "https://checkout.processout.com/proj_1/iv_1/redirect/gway_conf_1?additional_data[a]=b",
      "https://checkout.processout.com/proj_1/iv_1/redirect/gway_conf_1?additional_data[a]=b&po_flow=dynamic-checkout",
    ],
    ["", ""],
  ])("marks %s in on mode", (input, expected) => {
    expect(OpenerLoss.markRedirectUrl(input, "on")).toBe(expected)
  })

  // checkout shows the close-this-tab landing and applies the token for marked redirects, so off and shadow must not mark them
  it.each([["off"], ["shadow"], [undefined], ["unexpected"]])(
    "doesn't mark the URL in %s mode",
    mode => {
      const url = "https://checkout.processout.com/proj_1/iv_1/redirect/gway_conf_1"

      expect(OpenerLoss.markRedirectUrl(url, mode)).toBe(url)
    },
  )
})

describe("DynamicCheckoutOpenerLossUtils.handleTabClosed", () => {
  const context = { gatewayName: "mercadopagomxcashinaccount", invoiceId: "iv_test" }

  it.each([
    // mode, hasFocus, visibility, expected pending
    ["on", false, "hidden", true],
    ["on", true, "visible", false],
    ["shadow", false, "hidden", false],
    ["off", false, "hidden", false],
  ])(
    "mode=%s hasFocus=%s visibility=%s -> pending=%s",
    (mode, hasFocus, visibilityState, expectedPending) => {
      const showPending = vi.fn()

      const handled = OpenerLoss.handleTabClosed(
        fakeProcessOut(),
        tabClosed,
        { ...context, mode },
        showPending,
        fakeDocument(hasFocus, visibilityState),
      )

      expect(handled).toBe(expectedPending)
      expect(showPending).toHaveBeenCalledTimes(expectedPending ? 1 : 0)
    },
  )
})
