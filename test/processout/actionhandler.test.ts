import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { loadActionHandler } from "../support/loadNamespace"

const PASSKEY_PERMISSIONS = "payment *; publickey-credentials-get *; publickey-credentials-create *"

const fakeInstance = { endpoint: (_sub: string, path: string) => `https://js.example${path}` }

function createdIframes(actionType?: string, override?: { width: number; height: number }) {
  const { namespace, createdElements } = loadActionHandler()
  const { ActionHandler, ActionHandlerOptions } = namespace
  new ActionHandler(fakeInstance, new ActionHandlerOptions(actionType, undefined, override))
  return createdElements.filter((el) => el.tagName === "iframe")
}

describe("ActionHandler iframe permissions", () => {
  it("delegates passkey and payment permissions to the 3DS challenge iframe", () => {
    const iframes = createdIframes("three-d-s-challenge-flow")
    expect(iframes).toHaveLength(1)
    expect(iframes[0].attributes.allow).toBe(PASSKEY_PERMISSIONS)
    expect(iframes[0].attributes.frameborder).toBe("0")
  })

  it("keeps the 3DS challenge permissions when an iframe size override is set", () => {
    const [iframe] = createdIframes("three-d-s-challenge-flow", { width: 600, height: 400 })
    expect(iframe.attributes.allow).toBe(PASSKEY_PERMISSIONS)
  })

  it("does not delegate permissions to non-3DS iframe overrides", () => {
    const [iframe] = createdIframes("some-apm-gateway", { width: 600, height: 400 })
    expect(iframe).toBeDefined()
    expect(iframe.attributes.allow).toBeUndefined()
  })

  it("creates no iframe for flows that leave the page", () => {
    expect(createdIframes("three-d-s-challenge-flow-no-iframe")).toHaveLength(0)
    expect(createdIframes("paypal")).toHaveLength(0)
  })
})

describe("ActionHandler cancel", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function startHandler() {
    const { namespace } = loadActionHandler()
    const { ActionHandler, ActionHandlerOptions } = namespace
    const reportWarning = vi.fn()
    const handler = new ActionHandler({ ...fakeInstance, telemetryClient: { reportWarning } }, new ActionHandlerOptions("paypal"))
    const newWindow = { closed: false, close: vi.fn(() => (newWindow.closed = true)) }
    handler.createNewWindow = () => ({ topLayer: null, newWindow })
    handler.createNewTabOrWindow = () => ({ topLayer: null, newWindow })
    handler.listenEvents = () => {}
    const success = vi.fn()
    const error = vi.fn()
    handler.handle("https://pay.example", success, error)
    return { handler, newWindow, success, error, reportWarning }
  }

  it("silent cancel closes the tab without error, success or telemetry", () => {
    const { handler, newWindow, success, error, reportWarning } = startHandler()
    handler.cancel({ silent: true })
    vi.advanceTimersByTime(500)
    expect(newWindow.close).toHaveBeenCalled()
    vi.advanceTimersByTime(5000)
    expect(error).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
    expect(reportWarning).not.toHaveBeenCalled()
  })

  it("plain cancel still reports customer.canceled and a telemetry warning", () => {
    const { handler, newWindow, success, error, reportWarning } = startHandler()
    handler.cancel()
    vi.advanceTimersByTime(500)
    expect(newWindow.close).toHaveBeenCalled()
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0][0].code).toBe("customer.canceled")
    expect(success).not.toHaveBeenCalled()
    expect(reportWarning).toHaveBeenCalledWith(
      expect.objectContaining({ message: "isCanceled = true inside timer function" }),
    )
  })
})
