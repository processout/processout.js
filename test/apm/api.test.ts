import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadApmApi } from "../support/loadNamespace"

type Response = Record<string, any>

function setup(overrides: Record<string, any> = {}, response: Response = { success: true, state: "PENDING" }) {
  const ns = loadApmApi()
  const emit = vi.fn()
  const apiRequest = vi.fn((_method, _endpoint, _data, onSuccess) => onSuccess(response))
  ns.ContextImpl.instance.initialise({
    flow: "authorization",
    invoiceId: "iv_test",
    gatewayConfigurationId: "gway_conf_test",
    poClient: { apiRequest },
    events: { emit },
    logger: { error: vi.fn(), warn: vi.fn() },
    confirmation: { requiresAction: false, timeout: 900 },
    success: { enabled: true, autoDismissDuration: 3, manualDismissDuration: 60, requiresAction: false },
    ...overrides,
  })
  return { ns, emit, apiRequest }
}

const tokenizationFlow = {
  flow: "tokenization",
  invoiceId: undefined,
  customerId: "cust_test",
  customerTokenId: "tok_test",
}

describe("APM API buy and tokenize", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    return () => vi.useRealTimers()
  })

  describe("save_source", () => {
    it("is sent on the first request when saveSource is true", () => {
      const { ns, apiRequest } = setup({ saveSource: true })
      ns.APIImpl.initialise({})
      const body = apiRequest.mock.calls[0][2]
      expect(body.save_source).toBe(true)
      expect(body.gateway_configuration_id).toBe("gway_conf_test")
    })

    it("is omitted when saveSource is not set", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      expect(apiRequest.mock.calls[0][2]).not.toHaveProperty("save_source")
    })

    it("is omitted when saveSource is false", () => {
      const { ns, apiRequest } = setup({ saveSource: false })
      ns.APIImpl.initialise({})
      expect(apiRequest.mock.calls[0][2]).not.toHaveProperty("save_source")
    })

    it("is not sent by getCurrentStep even when saveSource is true", () => {
      const { ns, apiRequest } = setup({ saveSource: true })
      ns.APIImpl.getCurrentStep({})
      expect(apiRequest.mock.calls[0][2]).not.toHaveProperty("save_source")
    })

    it("is not sent by sendFormData even when saveSource is true", () => {
      const { ns, apiRequest } = setup({ saveSource: true })
      ns.APIImpl.sendFormData({ field: "value" })({})
      expect(apiRequest.mock.calls[0][2]).not.toHaveProperty("save_source")
    })

    it("is not sent in the tokenization flow", () => {
      const { ns, apiRequest } = setup({ ...tokenizationFlow, saveSource: true })
      ns.APIImpl.initialise({})
      expect(apiRequest.mock.calls[0][2]).not.toHaveProperty("save_source")
    })

    it("retry after network error keeps save_source and the client secret", () => {
      const { ns, apiRequest } = setup({ saveSource: true, clientSecret: "secret_x" })
      apiRequest
        .mockImplementationOnce((_method, _endpoint, _data, _onSuccess, onError) =>
          onError({ status: 0 }, undefined, "processout-js.network-issue"),
        )
        .mockImplementationOnce((_method, _endpoint, _data, onSuccess) =>
          onSuccess({ success: true, state: "PENDING" }),
        )
      ns.APIImpl.initialise({})
      // Retry fires after TIMEOUT (1s); PENDING then keeps polling, so stop before the next poll
      vi.advanceTimersByTime(1000)

      expect(apiRequest).toHaveBeenCalledTimes(2)
      for (const call of apiRequest.mock.calls) {
        expect(call[2].save_source).toBe(true)
        expect(call[6]).toEqual({ clientSecret: "secret_x" })
      }
    })
  })

  describe("client secret", () => {
    it("is passed to every apiRequest call when set", () => {
      const { ns, apiRequest } = setup({ clientSecret: "secret_x" })
      ns.APIImpl.initialise({})
      ns.APIImpl.getCurrentStep({})
      ns.APIImpl.sendFormData({ field: "value" })({})

      expect(apiRequest).toHaveBeenCalledTimes(3)
      for (const call of apiRequest.mock.calls) {
        expect(call[5]).toBe(0)
        expect(call[6]).toEqual({ clientSecret: "secret_x" })
        expect(call[6]).not.toHaveProperty("isLegacy")
      }
    })

    it("is undefined when not set", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      expect(apiRequest.mock.calls[0][6]).toBeUndefined()
    })

    it("is undefined in the tokenization flow", () => {
      const { ns, apiRequest } = setup(tokenizationFlow)
      ns.APIImpl.initialise({})
      expect(apiRequest.mock.calls[0][6]).toBeUndefined()
    })
  })

  describe("success", () => {
    it("emits customerTokenId on immediate success when a customer token is returned", () => {
      const { ns, emit } = setup(
        { success: { enabled: false } },
        { success: true, state: "SUCCESS", customer_token: { id: "tok_1" } },
      )
      ns.APIImpl.initialise({})
      expect(emit).toHaveBeenCalledWith("success", { trigger: "immediate", customerTokenId: "tok_1" })
    })

    it("emits only the trigger on immediate success without a customer token", () => {
      const { ns, emit } = setup({ success: { enabled: false } }, { success: true, state: "SUCCESS" })
      ns.APIImpl.initialise({})
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "immediate" })
      expect(emit.mock.calls[0][1]).not.toHaveProperty("customerTokenId")
    })

    it("passes customer_token and customer to onSuccess", () => {
      const response = {
        success: true,
        state: "SUCCESS",
        customer_token: { id: "tok_1" },
        customer: { id: "cust_1" },
      }
      const { ns } = setup({}, response)
      const onSuccess = vi.fn()
      ns.APIImpl.initialise({ onSuccess })
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0][0].customer_token).toEqual({ id: "tok_1" })
      expect(onSuccess.mock.calls[0][0].customer).toEqual({ id: "cust_1" })
    })

    it("keeps customer_token when NEXT_STEP_REQUIRED with redirect becomes REDIRECT", () => {
      const { ns } = setup(
        {},
        {
          success: true,
          state: "NEXT_STEP_REQUIRED",
          redirect: { hint: "h", url: "https://psp.test" },
          customer_token: { id: "tok_1" },
        },
      )
      const onSuccess = vi.fn()
      ns.APIImpl.initialise({ onSuccess })
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0][0].state).toBe("REDIRECT")
      expect(onSuccess.mock.calls[0][0].customer_token).toEqual({ id: "tok_1" })
    })
  })

  describe("success view", () => {
    function createView(customerToken?: { id: string }) {
      const { ns, emit } = setup()
      const config = { success: true, state: "SUCCESS", customer_token: customerToken }
      const view = new ns.APMViewSuccess(null, null, { config })
      return { view, emit }
    }

    it("emits customerTokenId when the user clicks done and a token exists", () => {
      const { view, emit } = createView({ id: "tok_1" })
      view.handleDoneClick()
      expect(emit).toHaveBeenCalledWith("success", { trigger: "user", customerTokenId: "tok_1" })
    })

    it("emits only the trigger when the user clicks done without a token", () => {
      const { view, emit } = createView()
      view.handleDoneClick()
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "user" })
      expect(emit.mock.calls[0][1]).not.toHaveProperty("customerTokenId")
    })

    it("emits customerTokenId on timeout when a token exists", () => {
      const { view, emit } = createView({ id: "tok_1" })
      view.render()
      vi.runAllTimers()
      expect(emit).toHaveBeenCalledWith("success", { trigger: "timeout", customerTokenId: "tok_1" })
    })

    it("emits only the trigger on timeout without a token", () => {
      const { view, emit } = createView()
      view.render()
      vi.runAllTimers()
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "timeout" })
      expect(emit.mock.calls[0][1]).not.toHaveProperty("customerTokenId")
    })
  })

  describe("success view once and per context", () => {
    const manual = {
      success: { enabled: true, autoDismissDuration: 3, manualDismissDuration: 60, requiresAction: true },
    }
    const newView = (ns: Record<string, any>) =>
      new ns.APMViewSuccess(null, null, { config: { success: true, state: "SUCCESS" } })
    const replaceContext = (ns: Record<string, any>, apiRequest: any = vi.fn()) => {
      const emit = vi.fn()
      ns.APIImpl.resetForNewInstance()
      ns.ContextImpl.instance.initialise({
        flow: "authorization",
        invoiceId: "iv_other",
        gatewayConfigurationId: "gway_conf_other",
        poClient: { apiRequest },
        events: { emit },
        logger: { error: vi.fn(), warn: vi.fn() },
        confirmation: { requiresAction: false, timeout: 900 },
        success: { enabled: true, autoDismissDuration: 3, manualDismissDuration: 60, requiresAction: false },
      })
      return emit
    }

    it("emits once for a Done click and not again when the manual timeout passes", () => {
      const { ns, emit } = setup(manual)
      const view = newView(ns)
      view.render()
      view.handleDoneClick()
      vi.advanceTimersByTime(61000)
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls[0][1].trigger).toBe("user")
    })

    it("does not emit on a Done click after the timeout already emitted", () => {
      const { ns, emit } = setup()
      const view = newView(ns)
      view.render()
      vi.advanceTimersByTime(3)
      view.handleDoneClick()
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls[0][1].trigger).toBe("timeout")
    })

    it("does not emit after the view is unmounted", () => {
      const { ns, emit } = setup()
      const view = newView(ns)
      view.render()
      view.unmount()
      vi.advanceTimersByTime(10000)
      expect(emit).not.toHaveBeenCalled()
    })

    it("does not emit on the old or the new context when a new widget is initialised", () => {
      const { ns, emit } = setup()
      const view = newView(ns)
      view.render()
      const newEmit = replaceContext(ns)
      vi.advanceTimersByTime(10000)
      expect(emit).not.toHaveBeenCalled()
      expect(newEmit).not.toHaveBeenCalled()
    })

    it("does not emit on a Done click after a new widget is initialised", () => {
      const { ns, emit } = setup(manual)
      const view = newView(ns)
      view.render()
      const newEmit = replaceContext(ns)
      view.handleDoneClick()
      expect(emit).not.toHaveBeenCalled()
      expect(newEmit).not.toHaveBeenCalled()
    })
  })

  describe("page cleanUp", () => {
    it("unmounts the current view before removing the host child", () => {
      const { ns } = setup()
      const unmount = vi.fn()
      const hostElement = { firstChild: {}, removeChild: vi.fn() }
      const page = Object.create(ns.APMPageImpl.prototype)
      page.hostElement = hostElement
      page.currentView = { unmount }

      page.cleanUp()

      expect(unmount).toHaveBeenCalledTimes(1)
      expect(hostElement.removeChild).toHaveBeenCalledTimes(1)
      expect(page.currentView).toBeNull()
    })

    it("does not fail when no view has been rendered", () => {
      const { ns } = setup()
      const page = Object.create(ns.APMPageImpl.prototype)
      page.hostElement = { firstChild: null }
      page.currentView = null
      expect(() => page.cleanUp()).not.toThrow()
    })
  })

  // APMImpl is not loaded by the test loaders, so resetForNewInstance (called from its
  // constructor right before the context is replaced) is tested directly.
  describe("resetForNewInstance", () => {
    const secondContext = (ns: Record<string, any>, apiRequest: any, invoiceId = "iv_other") => {
      const emit = vi.fn()
      ns.ContextImpl.instance.initialise({
        flow: "authorization",
        invoiceId,
        gatewayConfigurationId: "gway_conf_other",
        poClient: { apiRequest },
        events: { emit },
        logger: { error: vi.fn(), warn: vi.fn() },
        confirmation: { requiresAction: false, timeout: 900 },
        success: { enabled: true, autoDismissDuration: 3, manualDismissDuration: 60, requiresAction: false },
      })
      return emit
    }

    it("a scheduled poll does not fire after the reset", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      expect(apiRequest).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()

      ns.APIImpl.resetForNewInstance()
      const otherRequest = vi.fn()
      secondContext(ns, otherRequest)
      vi.advanceTimersByTime(10000)

      expect(apiRequest).not.toHaveBeenCalled()
      expect(otherRequest).not.toHaveBeenCalled()
    })

    it("a scheduled network retry does not fire after the reset", () => {
      const { ns, apiRequest } = setup()
      apiRequest.mockImplementation((_m, _e, _d, _onSuccess, onError) =>
        onError({ status: 0 }, undefined, "processout-js.network-issue"),
      )
      ns.APIImpl.initialise({})
      expect(apiRequest).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()

      ns.APIImpl.resetForNewInstance()
      const otherRequest = vi.fn()
      secondContext(ns, otherRequest)
      vi.advanceTimersByTime(10000)

      expect(apiRequest).not.toHaveBeenCalled()
      expect(otherRequest).not.toHaveBeenCalled()
    })

    it("a fresh initialise after the reset polls normally", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      ns.APIImpl.resetForNewInstance()

      const otherRequest = vi.fn((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
      secondContext(ns, otherRequest)
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      expect(otherRequest).toHaveBeenCalledTimes(1)
      expect(otherRequest.mock.calls[0][1]).toContain("iv_other")

      vi.advanceTimersByTime(5000)
      expect(otherRequest.mock.calls.length).toBeGreaterThan(1)
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("an old request still in flight does not call onSuccess or poll after the reset", () => {
      const { ns, apiRequest } = setup()
      let oldOnSuccess: (response: Response) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        oldOnSuccess = onSuccess
      })
      const onSuccess = vi.fn()
      ns.APIImpl.initialise({ onSuccess })
      expect(apiRequest).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()

      ns.APIImpl.resetForNewInstance()
      const otherRequest = vi.fn()
      const newEmit = secondContext(ns, otherRequest, "iv_test")

      oldOnSuccess({ success: true, state: "PENDING" })
      vi.advanceTimersByTime(10000)
      expect(onSuccess).not.toHaveBeenCalled()
      expect(newEmit).not.toHaveBeenCalled()
      expect(apiRequest).not.toHaveBeenCalled()
      expect(otherRequest).not.toHaveBeenCalled()
    })
  })
})
