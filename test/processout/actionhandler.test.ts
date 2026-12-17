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

  function startListeningHandler() {
    const { namespace, messageListeners } = loadActionHandler()
    const { ActionHandler, ActionHandlerOptions } = namespace
    const reportWarning = vi.fn()
    const handler = new ActionHandler({ ...fakeInstance, telemetryClient: { reportWarning } }, new ActionHandlerOptions("paypal"))
    const newWindow = { closed: false, close: vi.fn(() => (newWindow.closed = true)) }
    handler.createNewWindow = () => ({ topLayer: null, newWindow })
    handler.createNewTabOrWindow = () => ({ topLayer: null, newWindow })
    const success = vi.fn()
    const error = vi.fn()
    handler.handle("https://pay.example", success, error)
    const send = (action: string, data?: unknown) =>
      messageListeners.forEach((listener) =>
        listener({ data: JSON.stringify({ namespace: "processout.checkout", action, data }) }),
      )
    return { handler, newWindow, success, error, reportWarning, send }
  }

  it("a checkout success message still calls success without cancel", () => {
    const { success, error, send } = startListeningHandler()
    send("success", { token: "tok_1" })
    expect(success).toHaveBeenCalledWith({ token: "tok_1" })
    expect(error).not.toHaveBeenCalled()
  })

  it("a late canceled message after a silent cancel reports nothing", () => {
    const { handler, success, error, reportWarning, send } = startListeningHandler()
    handler.cancel({ silent: true })
    send("canceled")
    expect(error).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
    expect(reportWarning).not.toHaveBeenCalled()
  })

  it("a message between a silent cancel and the next tick still lets the tick close the tab", () => {
    const { handler, newWindow, success, error, reportWarning, send } = startListeningHandler()
    handler.cancel({ silent: true })
    send("canceled")
    send("success", { token: "tok_1" })
    vi.advanceTimersByTime(500)
    expect(newWindow.close).toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
    expect(reportWarning).not.toHaveBeenCalled()
  })

  it("a plain cancel after a silent cancel does not make it loud", () => {
    const { handler, newWindow, success, error, reportWarning } = startHandler()
    handler.cancel({ silent: true })
    handler.cancel()
    vi.advanceTimersByTime(500)
    expect(newWindow.close).toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
    expect(reportWarning).not.toHaveBeenCalled()
  })

  it("a late success message after a silent cancel does not call success", () => {
    const { handler, success, error, send } = startListeningHandler()
    handler.cancel({ silent: true })
    send("success", { token: "tok_1" })
    expect(success).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it("a canceled message after a plain cancel still reports customer.canceled and a warning", () => {
    const { handler, error, reportWarning, send } = startListeningHandler()
    handler.cancel()
    send("canceled")
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0][0].code).toBe("customer.canceled")
    expect(reportWarning).toHaveBeenCalledWith(
      expect.objectContaining({ message: "inside listenEvents function. It means that customer canceled the payment" }),
    )
  })

  it("a success message after a plain cancel still calls success", () => {
    const { handler, success, send } = startListeningHandler()
    handler.cancel()
    send("success", { token: "tok_1" })
    expect(success).toHaveBeenCalledWith({ token: "tok_1" })
  })
})
