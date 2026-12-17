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

  describe("redirect selection", () => {
    const web = { hint: "h", url: "https://psp.test/a", type: "web", confirmation_required: false }
    const web2 = { hint: "h", url: "https://psp.test/b", type: "web" }
    const deep = {
      hint: "h",
      url: "psp-app://pay?processout_token=foo",
      type: "deep_link",
      confirmation_required: true,
      deep_link: { android: { package_names: ["com.psp-app"] } },
    }

    describe("selectRedirect", () => {
      const ns0 = () => setup().ns
      const deep2 = { hint: "h", url: "psp-app2://pay", type: "deep_link" }

      it("prefers a web redirect over web alternatives", () => {
        expect(ns0().selectRedirect({ redirect: web, alternative_redirects: [web2] })).toBe(web)
      })

      it("prefers a web alternative over a deep-link redirect", () => {
        expect(ns0().selectRedirect({ redirect: deep, alternative_redirects: [deep2, web] })).toBe(web)
      })

      it("works with only a web redirect", () => {
        expect(ns0().selectRedirect({ redirect: web })).toBe(web)
      })

      it("treats an untyped http(s) redirect as web even when alternatives exist", () => {
        const legacy = { hint: "h", url: "https://psp.test/legacy" }
        expect(ns0().selectRedirect({ redirect: legacy, alternative_redirects: [deep, web] })).toBe(legacy)
      })

      it("treats a null-typed http(s) redirect as web", () => {
        const legacy = { hint: "h", url: "https://psp.test/legacy", type: null }
        expect(ns0().selectRedirect({ redirect: legacy })).toBe(legacy)
      })

      it("does not treat an untyped non-http(s) redirect as web or deep link", () => {
        const legacy = { hint: "h", url: "psp-app://pay" }
        expect(ns0().selectRedirect({ redirect: legacy })).toBeUndefined()
      })

      it("accepts an uppercase http scheme", () => {
        const upper = { hint: "h", url: "HTTPS://psp.test/a", type: "web" }
        expect(ns0().selectRedirect({ alternative_redirects: [upper] })).toBe(upper)
      })

      it("rejects a web entry whose url is not http(s)", () => {
        const bad = { hint: "h", url: "javascript:alert(1)", type: "web" }
        expect(ns0().selectRedirect({ redirect: bad, alternative_redirects: [web] })).toBe(web)
        expect(ns0().selectRedirect({ redirect: bad })).toBeUndefined()
      })

      it("skips a malformed web url and picks the next valid link", () => {
        const malformed = { hint: "h", url: "https://[", type: "web" }
        expect(ns0().selectRedirect({ redirect: malformed, alternative_redirects: [web] })).toBe(web)
        expect(ns0().selectRedirect({ redirect: malformed })).toBeUndefined()
      })

      it("skips a malformed deep link and picks the next valid one", () => {
        for (const url of ["revolut://[", "app://a b%"]) {
          const malformed = { hint: "h", url, type: "deep_link" }
          expect(ns0().selectRedirect({ redirect: malformed, alternative_redirects: [deep] })).toBe(deep)
          expect(ns0().selectRedirect({ redirect: malformed })).toBeUndefined()
        }
      })

      it("falls back to the regex checks when the URL constructor is unavailable", () => {
        vi.stubGlobal("URL", undefined)
        try {
          const malformed = { hint: "h", url: "https://[", type: "web" }
          expect(ns0().selectRedirect({ redirect: malformed, alternative_redirects: [web] })).toBe(malformed)
          const deepMalformed = { hint: "h", url: "revolut://[", type: "deep_link" }
          expect(ns0().selectRedirect({ redirect: deepMalformed })).toBe(deepMalformed)
        } finally {
          vi.unstubAllGlobals()
        }
      })

      it("falls back to a deep-link redirect when no web link exists", () => {
        expect(ns0().selectRedirect({ redirect: deep, alternative_redirects: [] })).toBe(deep)
      })

      it("falls back to a deep link found only in the alternatives", () => {
        expect(ns0().selectRedirect({ alternative_redirects: [deep] })).toBe(deep)
      })

      it("picks the first deep link in order", () => {
        expect(ns0().selectRedirect({ redirect: deep, alternative_redirects: [deep2] })).toBe(deep)
        expect(ns0().selectRedirect({ redirect: deep2, alternative_redirects: [deep] })).toBe(deep2)
      })

      it("allows an http(s) url with type deep_link (Universal Links)", () => {
        const universal = { hint: "h", url: "https://psp.test/ul", type: "deep_link" }
        expect(ns0().selectRedirect({ redirect: universal })).toBe(universal)
      })

      for (const url of [
        "javascript:alert(1)",
        " JavaScript:alert(1)",
        "\n\tjavascript:alert(1)",
        "data:text/html,x",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "filesystem:https://x/y",
        "java\tscript:alert(1)",
        "javascript\n:alert(1)",
        "\u00a0psp-app://pay",
        "blob:https://psp.test/id",
        "about:blank",
        "",
        "no-scheme/path",
        "//psp.test/path",
      ]) {
        it(`rejects the deep link url ${JSON.stringify(url)} and picks a later valid one`, () => {
          const blocked = { hint: "h", url, type: "deep_link" }
          expect(ns0().selectRedirect({ redirect: blocked })).toBeUndefined()
          expect(ns0().selectRedirect({ redirect: blocked, alternative_redirects: [deep] })).toBe(deep)
        })
      }

      it("trims leading control characters and spaces before reading the scheme", () => {
        const padded = { hint: "h", url: "\n psp-app://pay", type: "deep_link" }
        expect(ns0().selectRedirect({ redirect: padded })).toBe(padded)
      })

      it("never returns an unknown type", () => {
        const qr = { hint: "h", url: "https://psp.test/qr", type: "qr" }
        expect(ns0().selectRedirect({ redirect: qr, alternative_redirects: [qr] })).toBeUndefined()
        expect(ns0().selectRedirect({ redirect: qr, alternative_redirects: [deep] })).toBe(deep)
      })

      it("skips null entries", () => {
        expect(ns0().selectRedirect({ alternative_redirects: [null, web] } as any)).toBe(web)
        expect(ns0().selectRedirect({ alternative_redirects: [null] } as any)).toBeUndefined()
      })

      it("ignores a non-array alternative_redirects", () => {
        expect(ns0().selectRedirect({ redirect: deep, alternative_redirects: {} } as any)).toBe(deep)
        expect(ns0().selectRedirect({ alternative_redirects: "x" } as any)).toBeUndefined()
      })

      it("returns undefined when nothing is offered", () => {
        expect(ns0().selectRedirect({})).toBeUndefined()
      })
    })

    describe("makeRequest", () => {
      const nextStep = (extra: Record<string, any>) => ({ success: true, state: "NEXT_STEP_REQUIRED", ...extra })
      const qr = { hint: "h", url: "https://psp.test/qr", type: "qr" }

      it("normalises the selected web link into redirect and keeps the alternatives", () => {
        const { ns } = setup({}, nextStep({ redirect: deep, alternative_redirects: [web] }))
        const onSuccess = vi.fn()
        ns.APIImpl.initialise({ onSuccess })
        expect(onSuccess).toHaveBeenCalledTimes(1)
        const result = onSuccess.mock.calls[0][0]
        expect(result.state).toBe("REDIRECT")
        expect(result.redirect.url).toBe("https://psp.test/a")
        expect(result.alternative_redirects).toEqual([web])
      })

      it("treats an answer with only alternative_redirects as a redirect step", () => {
        const { ns } = setup({}, nextStep({ alternative_redirects: [deep, web] }))
        const onSuccess = vi.fn()
        ns.APIImpl.initialise({ onSuccess })
        expect(onSuccess.mock.calls[0][0].state).toBe("REDIRECT")
        expect(onSuccess.mock.calls[0][0].redirect.url).toBe("https://psp.test/a")
      })

      it("succeeds with the deep link when only a deep link is offered", () => {
        const { ns } = setup({}, nextStep({ redirect: deep }))
        const onSuccess = vi.fn()
        const onFailure = vi.fn()
        ns.APIImpl.initialise({ onSuccess, onFailure })
        expect(onFailure).not.toHaveBeenCalled()
        expect(onSuccess).toHaveBeenCalledTimes(1)
        expect(onSuccess.mock.calls[0][0].state).toBe("REDIRECT")
        expect(onSuccess.mock.calls[0][0].redirect.url).toBe(deep.url)
      })

      it("fails without rendering when no supported link is offered", () => {
        const blocked = { hint: "h", url: "javascript:alert(1)?processout_token=foo", type: "deep_link" }
        const { ns, apiRequest } = setup({}, nextStep({ redirect: blocked, alternative_redirects: [qr] }))
        const onSuccess = vi.fn()
        const onFailure = vi.fn()
        ns.APIImpl.initialise({ onSuccess, onFailure })
        expect(onSuccess).not.toHaveBeenCalled()
        expect(onFailure).toHaveBeenCalledTimes(1)
        expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
        expect(onFailure.mock.calls[0][0].error.message).toBe("No supported redirect is available for this payment method")
        const logger = ns.ContextImpl.context.logger
        expect(logger.error).toHaveBeenCalledTimes(1)
        const logged = JSON.stringify(logger.error.mock.calls[0][0])
        expect(logged).not.toContain(blocked.url)
        expect(logged).not.toContain("processout_token")
        expect(logged).not.toContain(qr.url)
        expect(logged).toContain("deep_link")
        expect(logged).toContain("qr")
        const calls = apiRequest.mock.calls.length
        vi.advanceTimersByTime(60000)
        expect(apiRequest.mock.calls.length).toBe(calls)
      })

      for (const bad of [{}, "x"]) {
        it(`treats alternative_redirects ${JSON.stringify(bad)} as absent`, () => {
          const { ns } = setup({}, nextStep({ redirect: deep, alternative_redirects: bad }))
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          expect(() => ns.APIImpl.initialise({ onSuccess, onFailure })).not.toThrow()
          expect(onFailure).not.toHaveBeenCalled()
          expect(onSuccess.mock.calls[0][0].redirect.url).toBe(deep.url)
        })
      }

      for (const extra of [{}, { elements: [] }]) {
        it(`fails when alternative_redirects is empty with no redirect and elements ${JSON.stringify(extra)}`, () => {
          const { ns } = setup({}, nextStep({ alternative_redirects: [], ...extra }))
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onFailure })
          expect(onSuccess).not.toHaveBeenCalled()
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
          expect(ns.ContextImpl.context.logger.error).toHaveBeenCalledTimes(1)
          expect(ns.ContextImpl.context.logger.error.mock.calls[0][0].message).toContain("offered types: none")
        })
      }

      it("renders the form step when alternative_redirects is empty but elements exist", () => {
        const elements = [{ type: "form", parameters: { parameter_definitions: [] } }]
        const { ns } = setup({}, nextStep({ alternative_redirects: [], elements }))
        const onSuccess = vi.fn()
        const onFailure = vi.fn()
        ns.APIImpl.initialise({ onSuccess, onFailure })
        expect(onFailure).not.toHaveBeenCalled()
        expect(onSuccess).toHaveBeenCalledTimes(1)
        expect(onSuccess.mock.calls[0][0].state).toBe("NEXT_STEP_REQUIRED")
      })

      it("keeps legacy answers without alternative_redirects unchanged", () => {
        const { ns } = setup({}, nextStep({}))
        const onSuccess = vi.fn()
        const onFailure = vi.fn()
        ns.APIImpl.initialise({ onSuccess, onFailure })
        expect(onFailure).not.toHaveBeenCalled()
        expect(onSuccess).toHaveBeenCalledTimes(1)
        expect(onSuccess.mock.calls[0][0].state).toBe("NEXT_STEP_REQUIRED")
      })

      it("fails the same way for an answer after sendFormData", () => {
        const { ns } = setup({}, nextStep({ alternative_redirects: [qr] }))
        const onSuccess = vi.fn()
        const onFailure = vi.fn()
        ns.APIImpl.sendFormData({ field: "value" })({ onSuccess, onFailure })
        expect(onSuccess).not.toHaveBeenCalled()
        expect(onFailure).toHaveBeenCalledTimes(1)
        expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
        expect(ns.ContextImpl.context.logger.error).toHaveBeenCalledTimes(1)
      })

      it("fails the same way for a polling answer", () => {
        const { ns, apiRequest } = setup()
        apiRequest
          .mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
          .mockImplementation((_m, _e, _d, onSuccess) => onSuccess(nextStep({ alternative_redirects: [qr] })))
        const onSuccess = vi.fn()
        const onFailure = vi.fn()
        ns.APIImpl.initialise({ onSuccess, onFailure })
        expect(onSuccess).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(60000)
        expect(onSuccess).toHaveBeenCalledTimes(1)
        expect(onFailure).toHaveBeenCalledTimes(1)
        expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
        expect(ns.ContextImpl.context.logger.error).toHaveBeenCalledTimes(1)
        const calls = apiRequest.mock.calls.length
        vi.advanceTimersByTime(60000)
        expect(apiRequest.mock.calls.length).toBe(calls)
      })
    })
  })

  describe("success", () => {
    it("emits customerTokenId on immediate success when a customer token is returned", () => {
      const { ns, emit } = setup(
        { success: { enabled: false } },
        { success: true, state: "SUCCESS", customer_token: { id: "tok_1" } },
      )
      ns.APIImpl.initialise({})
      expect(emit).toHaveBeenCalledWith("success", { trigger: "immediate", paymentState: "SUCCESS", customerTokenId: "tok_1" })
    })

    it("emits only the trigger on immediate success without a customer token", () => {
      const { ns, emit } = setup({ success: { enabled: false } }, { success: true, state: "SUCCESS" })
      ns.APIImpl.initialise({})
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "immediate", paymentState: "SUCCESS" })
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

  describe("manual finalization states", () => {
    const finalStates = [
      { state: "SUCCESS", available_actions: undefined },
      { state: "AUTHORIZED", available_actions: ["CAPTURE"] },
      { state: "CUSTOMER_ACTIONS_COMPLETED", available_actions: ["AUTHORIZE"] },
      { state: "CUSTOMER_ACTIONS_COMPLETED", available_actions: ["CAPTURE"] },
    ]

    it("AUTHORIZATION_PENDING keeps polling like PENDING", () => {
      const { ns, apiRequest } = setup()
      apiRequest
        .mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "AUTHORIZATION_PENDING" }))
        .mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "SUCCESS" }))
      const onSuccess = vi.fn()
      ns.APIImpl.initialise({ onSuccess })
      expect(apiRequest).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1000)

      expect(apiRequest).toHaveBeenCalledTimes(2)
      expect(onSuccess).toHaveBeenCalledTimes(2)
      expect(onSuccess.mock.calls[0][0].state).toBe("AUTHORIZATION_PENDING")
      expect(onSuccess.mock.calls[1][0].state).toBe("SUCCESS")
    })

    it("AUTHORIZATION_PENDING times out like PENDING", () => {
      const { ns } = setup({}, { success: true, state: "AUTHORIZATION_PENDING" })
      const onSuccess = vi.fn()
      const onFailure = vi.fn()
      ns.APIImpl.initialise({ onSuccess, onFailure, initialTimestamp: Date.now() - 901 * 1000 })

      expect(onSuccess).not.toHaveBeenCalled()
      expect(onFailure).toHaveBeenCalledTimes(1)
      expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.polling-reached")
    })

    for (const { state, available_actions } of finalStates.slice(1)) {
      it(`${state} (${available_actions}) stops polling and passes available_actions to onSuccess`, () => {
        const { ns, apiRequest } = setup({}, { success: true, state, available_actions })
        const onSuccess = vi.fn()
        ns.APIImpl.initialise({ onSuccess })
        vi.advanceTimersByTime(5000)

        expect(apiRequest).toHaveBeenCalledTimes(1)
        expect(onSuccess).toHaveBeenCalledTimes(1)
        expect(onSuccess.mock.calls[0][0].state).toBe(state)
        expect(onSuccess.mock.calls[0][0].available_actions).toEqual(available_actions)
      })
    }

    for (const { state, available_actions } of finalStates) {
      it(`emits immediate success for ${state} (${available_actions}) when success is disabled`, () => {
        const { ns, emit } = setup({ success: { enabled: false } }, { success: true, state, available_actions })
        ns.APIImpl.initialise({ onSuccess: vi.fn() })

        const expected: Record<string, unknown> = { trigger: "immediate", paymentState: state }
        if (available_actions) expected.availableActions = available_actions
        expect(emit).toHaveBeenCalledTimes(1)
        expect(emit).toHaveBeenCalledWith("success", expected)
      })
    }

    it("includes customerTokenId alongside availableActions on immediate success", () => {
      const { ns, emit } = setup(
        { success: { enabled: false } },
        { success: true, state: "AUTHORIZED", available_actions: ["CAPTURE"], customer_token: { id: "tok_1" } },
      )
      ns.APIImpl.initialise({})
      expect(emit).toHaveBeenCalledWith("success", {
        trigger: "immediate",
        paymentState: "AUTHORIZED",
        availableActions: ["CAPTURE"],
        customerTokenId: "tok_1",
      })
    })

    it("omits availableActions on immediate success when the list is empty", () => {
      const { ns, emit } = setup(
        { success: { enabled: false } },
        { success: true, state: "SUCCESS", available_actions: [] },
      )
      ns.APIImpl.initialise({})
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "immediate", paymentState: "SUCCESS" })
      expect(emit.mock.calls[0][1]).not.toHaveProperty("availableActions")
    })

    it("does not emit immediate success while success is enabled", () => {
      const { ns, emit } = setup({}, { success: true, state: "AUTHORIZED", available_actions: ["CAPTURE"] })
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      expect(emit).not.toHaveBeenCalled()
    })
  })

  describe("page load", () => {
    function createPage(requests: Array<Record<string, any>>) {
      const render = vi.fn()
      const { ns } = setup({ page: { render } })
      // Skip the constructor (it builds DOM); only load() is under test.
      const page = Object.create(ns.APMPageImpl.prototype)
      page.isReady = true
      const request = (options: any) => options.onSuccess(requests.shift())
      return { ns, page, render, request }
    }

    for (const state of ["AUTHORIZED", "CUSTOMER_ACTIONS_COMPLETED"]) {
      it(`renders the success view for ${state}`, () => {
        const { ns, page, render, request } = createPage([
          { success: true, state, available_actions: ["CAPTURE"] },
        ])
        page.load(request)
        expect(render).toHaveBeenCalledTimes(1)
        expect(render.mock.calls[0][0]).toBe(ns.APMViewSuccess)
        expect(render.mock.calls[0][1].config.state).toBe(state)
        expect(render.mock.calls[0][1].config.available_actions).toEqual(["CAPTURE"])
      })
    }

    it("renders the pending view once across PENDING and AUTHORIZATION_PENDING", () => {
      const { ns, page, render, request } = createPage([
        { success: true, state: "PENDING" },
        { success: true, state: "AUTHORIZATION_PENDING" },
        { success: true, state: "AUTHORIZATION_PENDING" },
        { success: true, state: "PENDING" },
      ])
      for (let i = 0; i < 4; i++) page.load(request)
      expect(render).toHaveBeenCalledTimes(1)
      expect(render.mock.calls[0][0]).toBe(ns.APMViewPending)
    })

    it("renders the pending view when entering AUTHORIZATION_PENDING directly", () => {
      const { ns, page, render, request } = createPage([{ success: true, state: "AUTHORIZATION_PENDING" }])
      page.load(request)
      expect(render).toHaveBeenCalledTimes(1)
      expect(render.mock.calls[0][0]).toBe(ns.APMViewPending)
      expect(render.mock.calls[0][1].config.state).toBe("AUTHORIZATION_PENDING")
    })
  })

  describe("page redirect failure", () => {
    it("emits failure and renders the error view when no supported link is offered", () => {
      const { ns, emit } = setup(
        { page: { render: vi.fn() } },
        {
          success: true,
          state: "NEXT_STEP_REQUIRED",
          alternative_redirects: [{ hint: "h", url: "https://psp.test/qr?processout_token=foo", type: "qr" }],
        },
      )
      const page = Object.create(ns.APMPageImpl.prototype)
      page.isReady = true
      page.render = vi.fn()
      page.load((options: any) => ns.APIImpl.initialise(options))
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls[0][0]).toBe("failure")
      expect(emit.mock.calls[0][1].failure.code).toBe("processout-js.apm.redirect-not-supported")
      expect(page.render).toHaveBeenCalledTimes(1)
      expect(page.render.mock.calls[0][0]).toBe(ns.APMViewError)
      expect(ns.ContextImpl.context.page.render).not.toHaveBeenCalled()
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
      expect(emit).toHaveBeenCalledWith("success", { trigger: "user", paymentState: "SUCCESS", customerTokenId: "tok_1" })
    })

    it("emits only the trigger when the user clicks done without a token", () => {
      const { view, emit } = createView()
      view.handleDoneClick()
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "user", paymentState: "SUCCESS" })
      expect(emit.mock.calls[0][1]).not.toHaveProperty("customerTokenId")
    })

    it("includes paymentState and availableActions for user and timeout payloads", () => {
      const { ns, emit } = setup()
      const config = { success: true, state: "AUTHORIZED", available_actions: ["CAPTURE"], customer_token: { id: "tok_1" } }
      new ns.APMViewSuccess(null, null, { config }).handleDoneClick()
      new ns.APMViewSuccess(null, null, { config }).render()
      vi.runAllTimers()
      const expected = { paymentState: "AUTHORIZED", availableActions: ["CAPTURE"], customerTokenId: "tok_1" }
      expect(emit).toHaveBeenNthCalledWith(1, "success", { trigger: "user", ...expected })
      expect(emit).toHaveBeenNthCalledWith(2, "success", { trigger: "timeout", ...expected })
    })

    it("omits availableActions when none are provided", () => {
      const { ns, emit } = setup()
      const config = { success: true, state: "CUSTOMER_ACTIONS_COMPLETED", available_actions: [] }
      new ns.APMViewSuccess(null, null, { config }).handleDoneClick()
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "user", paymentState: "CUSTOMER_ACTIONS_COMPLETED" })
    })

    it("emits customerTokenId on timeout when a token exists", () => {
      const { view, emit } = createView({ id: "tok_1" })
      view.render()
      vi.runAllTimers()
      expect(emit).toHaveBeenCalledWith("success", { trigger: "timeout", paymentState: "SUCCESS", customerTokenId: "tok_1" })
    })

    it("emits only the trigger on timeout without a token", () => {
      const { view, emit } = createView()
      view.render()
      vi.runAllTimers()
      expect(emit.mock.calls[0][1]).toEqual({ trigger: "timeout", paymentState: "SUCCESS" })
      expect(emit.mock.calls[0][1]).not.toHaveProperty("customerTokenId")
    })
  })

  describe("finalization", () => {
    const finalizable = { success: true, state: "AUTHORIZED", available_actions: ["CAPTURE"] }

    /** Runs a first api answer through makeRequest, then switches the api mock to `next`. */
    function setupFinalizable(overrides: Record<string, any> = {}, first: Response = finalizable, next?: Response | ((...args: any[]) => void)) {
      const ctx = setup(overrides, first)
      ctx.ns.APIImpl.initialise({ onSuccess: vi.fn() })
      ctx.apiRequest.mockClear()
      if (typeof next === "function") {
        ctx.apiRequest.mockImplementation(next)
      } else if (next) {
        ctx.apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(next))
      }
      return ctx
    }

    function run(ns: Record<string, any>, action: "AUTHORIZE" | "CAPTURE" = "CAPTURE") {
      const onDone = vi.fn()
      const onError = vi.fn()
      ns.APIImpl.finalize(action, onDone, onError, ns.ContextImpl.context)
      return { onDone, onError }
    }

    const apmSuccess = (apm: Record<string, any> | undefined, extra: Record<string, any> = {}) => ({
      success: true,
      ...(apm ? { apm } : {}),
      ...extra,
    })

    it("keeps the cached actions when a merchant mutates the success event availableActions", () => {
      const { ns, emit, apiRequest } = setup({ success: { enabled: false } }, { ...finalizable, available_actions: ["CAPTURE"] })
      ns.APIImpl.initialise({})
      emit.mock.calls[0][1].availableActions.shift()
      apiRequest.mockClear()
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(apmSuccess({ state: "SUCCESS" })))
      const { onError } = run(ns, "CAPTURE")
      expect(onError).not.toHaveBeenCalled()
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("keeps the cached actions when a merchant mutates the finalize availableActions", () => {
      const { ns, apiRequest } = setupFinalizable(
        {},
        { success: true, state: "CUSTOMER_ACTIONS_COMPLETED", available_actions: ["AUTHORIZE"] },
        apmSuccess({ state: "AUTHORIZED", available_actions: ["CAPTURE"] }),
      )
      const first = run(ns, "AUTHORIZE")
      first.onDone.mock.calls[0][0].availableActions.length = 0
      const second = run(ns, "CAPTURE")
      expect(second.onError).not.toHaveBeenCalled()
      expect(apiRequest).toHaveBeenCalledTimes(2)
    })

    it("initialise resets available actions from a previous session", () => {
      const { ns, apiRequest } = setupFinalizable()
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      apiRequest.mockClear()
      const { onDone, onError } = run(ns, "CAPTURE")
      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "processout-js.apm.action-not-available" }))
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("capture posts to invoices/{id}/capture with an empty body and no client secret", () => {
      const { ns, apiRequest } = setupFinalizable({}, finalizable, apmSuccess({ state: "SUCCESS" }))
      run(ns, "CAPTURE")
      expect(apiRequest).toHaveBeenCalledTimes(1)
      const call = apiRequest.mock.calls[0]
      expect(call[0]).toBe("POST")
      expect(call[1]).toBe("invoices/iv_test/capture")
      expect(call[2]).toEqual({})
      expect(call[5]).toBe(0)
      expect(call[6]).toBeUndefined()
    })

    it("authorize posts to invoices/{id}/authorize with the client secret", () => {
      const { ns, apiRequest } = setupFinalizable(
        { clientSecret: "secret_x" },
        { success: true, state: "CUSTOMER_ACTIONS_COMPLETED", available_actions: ["AUTHORIZE"] },
        apmSuccess({ state: "AUTHORIZED" }),
      )
      run(ns, "AUTHORIZE")
      const call = apiRequest.mock.calls[0]
      expect(call[1]).toBe("invoices/iv_test/authorize")
      expect(call[2]).toEqual({})
      expect(call[5]).toBe(0)
      expect(call[6]).toEqual({ clientSecret: "secret_x" })
      expect(call[6]).not.toHaveProperty("isLegacy")
    })

    it("maps a full apm answer to the result", () => {
      const { ns } = setupFinalizable({}, finalizable, apmSuccess({
        state: "AUTHORIZED",
        available_actions: ["CAPTURE"],
        customer_token: { id: "tok_1" },
        invoice: {},
      }))
      const { onDone, onError } = run(ns)
      expect(onError).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledTimes(1)
      expect(onDone).toHaveBeenCalledWith({ paymentState: "AUTHORIZED", availableActions: ["CAPTURE"], customerTokenId: "tok_1" })
    })

    it("omits optional keys when absent or empty", () => {
      const { ns } = setupFinalizable({}, finalizable, apmSuccess({ state: "SUCCESS", available_actions: [] }))
      const { onDone } = run(ns)
      expect(onDone.mock.calls[0][0]).toEqual({ paymentState: "SUCCESS" })
      expect(onDone.mock.calls[0][0]).not.toHaveProperty("availableActions")
      expect(onDone.mock.calls[0][0]).not.toHaveProperty("customerTokenId")
    })

    it("maps a 202 style answer the same way", () => {
      const { ns } = setupFinalizable({}, finalizable, apmSuccess({ state: "PENDING", customer_token: { id: "tok_2" } }))
      const { onDone } = run(ns)
      expect(onDone).toHaveBeenCalledWith({ paymentState: "PENDING", customerTokenId: "tok_2" })
    })

    it("answers UNKNOWN when success has no apm key", () => {
      const { ns } = setupFinalizable({}, finalizable, apmSuccess(undefined))
      const { onDone } = run(ns)
      expect(onDone).toHaveBeenCalledWith({ paymentState: "UNKNOWN" })
    })

    it("maps success false with error_type to onError", () => {
      const { ns } = setupFinalizable({}, finalizable, { success: false, error_type: "invoice.gone", message: "Payment failed" })
      const { onDone, onError } = run(ns)
      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith({ code: "invoice.gone", message: "Payment failed" })
    })

    it("uses the default code when success false has no error_type", () => {
      const { ns } = setupFinalizable({}, finalizable, { success: false, message: "Nope" })
      const { onError } = run(ns)
      expect(onError).toHaveBeenCalledWith({ code: "processout-js.apm.finalization-failed", message: "Nope" })
    })

    it("maps a network error to onError with the error code", () => {
      const { ns } = setupFinalizable({}, finalizable, (_m, _e, _d, _s, onError) =>
        onError({ status: 0 }, undefined, "processout-js.network-issue"),
      )
      const { onDone, onError } = run(ns)
      expect(onDone).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith({
        code: "processout-js.network-issue",
        message: "Internal server error. Please contact support.",
      })
    })

    it("falls back to internal-server-error on a network error without a code", () => {
      const { ns } = setupFinalizable({}, finalizable, (_m, _e, _d, _s, onError) => onError({ status: 500 }, undefined, undefined))
      const { onError } = run(ns)
      expect(onError).toHaveBeenCalledWith({
        code: "processout-js.internal-server-error",
        message: "Internal server error. Please contact support.",
      })
    })

    it("rejects in the tokenization flow without a request", () => {
      const { ns, apiRequest } = setup(tokenizationFlow)
      const { onDone, onError } = run(ns)
      expect(onDone).not.toHaveBeenCalled()
      expect(onError.mock.calls[0][0].code).toBe("processout-js.apm.finalization-not-supported")
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("rejects an action missing from the last available_actions without a request", () => {
      const { ns, apiRequest } = setupFinalizable()
      const { onDone, onError } = run(ns, "AUTHORIZE")
      expect(onDone).not.toHaveBeenCalled()
      expect(onError.mock.calls[0][0].code).toBe("processout-js.apm.action-not-available")
      expect(onError.mock.calls[0][0].message).toContain("AUTHORIZE")
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("allows the listed action", () => {
      const { ns, apiRequest } = setupFinalizable({}, finalizable, apmSuccess({ state: "SUCCESS" }))
      const { onError } = run(ns, "CAPTURE")
      expect(onError).not.toHaveBeenCalled()
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("rejects when no api answer was seen yet", () => {
      const { ns, apiRequest } = setup()
      const { onError } = run(ns, "CAPTURE")
      expect(onError.mock.calls[0][0].code).toBe("processout-js.apm.action-not-available")
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("rejects when the last answer had no available_actions", () => {
      const { ns, apiRequest } = setupFinalizable({}, { success: true, state: "SUCCESS" })
      const { onError } = run(ns, "CAPTURE")
      expect(onError.mock.calls[0][0].code).toBe("processout-js.apm.action-not-available")
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("updates the available actions from a finalize response", () => {
      const { ns, apiRequest } = setupFinalizable(
        {},
        { success: true, state: "CUSTOMER_ACTIONS_COMPLETED", available_actions: ["AUTHORIZE"] },
        apmSuccess({ state: "AUTHORIZED", available_actions: ["CAPTURE"] }),
      )
      expect(run(ns, "CAPTURE").onError).toHaveBeenCalledTimes(1)
      expect(apiRequest).not.toHaveBeenCalled()

      const first = run(ns, "AUTHORIZE")
      expect(first.onDone).toHaveBeenCalledWith({ paymentState: "AUTHORIZED", availableActions: ["CAPTURE"] })
      expect(apiRequest).toHaveBeenCalledTimes(1)

      expect(run(ns, "AUTHORIZE").onError.mock.calls[0][0].code).toBe("processout-js.apm.action-not-available")
      const second = run(ns, "CAPTURE")
      expect(second.onError).not.toHaveBeenCalled()
      expect(apiRequest).toHaveBeenCalledTimes(2)
    })

    it("emits no events and does not poll, even when the result is PENDING", () => {
      const { ns, emit, apiRequest } = setupFinalizable({}, finalizable, apmSuccess({ state: "PENDING" }))
      const { onDone } = run(ns)
      vi.advanceTimersByTime(60000)
      expect(onDone).toHaveBeenCalledWith({ paymentState: "PENDING" })
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(emit).not.toHaveBeenCalled()
    })

    it("works after the page was cleaned up", () => {
      const { ns, apiRequest } = setupFinalizable({}, finalizable, apmSuccess({ state: "SUCCESS" }))
      const page = Object.create(ns.APMPageImpl.prototype)
      const removeChild = vi.fn()
      page.hostElement = { firstChild: {}, removeChild }
      page.cleanUp()
      expect(removeChild).toHaveBeenCalledTimes(1)
      const { onDone } = run(ns, "CAPTURE")
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(onDone).toHaveBeenCalledWith({ paymentState: "SUCCESS" })
    })

    it("rejects a concurrent finalize and allows a new one after the answer", () => {
      let answer: (r: Response) => void = () => {}
      const { ns, apiRequest } = setupFinalizable({}, finalizable, (_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      const first = run(ns, "CAPTURE")
      const second = run(ns, "CAPTURE")
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(second.onError).toHaveBeenCalledWith(expect.objectContaining({ code: "processout-js.apm.finalization-in-progress" }))
      answer(apmSuccess({ state: "AUTHORIZED", available_actions: ["CAPTURE"] }))
      expect(first.onDone).toHaveBeenCalledTimes(1)
      run(ns, "CAPTURE")
      expect(apiRequest).toHaveBeenCalledTimes(2)
    })

    it("binds available actions to the invoice", () => {
      const { ns, apiRequest } = setupFinalizable({ invoiceId: "iv_A" })
      ns.ContextImpl.instance.initialise({ ...ns.ContextImpl.context, invoiceId: "iv_B" })
      const { onError } = run(ns, "CAPTURE")
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "processout-js.apm.action-not-available" }))
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("a stale finalize answer after initialise does not overwrite the actions", () => {
      let answer: (r: Response) => void = () => {}
      const { ns, apiRequest } = setupFinalizable({}, finalizable, (_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      const { onDone } = run(ns, "CAPTURE")
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "AUTHORIZED", available_actions: ["AUTHORIZE"] }))
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      answer(apmSuccess({ state: "SUCCESS", available_actions: ["CAPTURE"] }))
      expect(onDone).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()
      const { onError } = run(ns, "CAPTURE")
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "processout-js.apm.action-not-available" }))
      expect(apiRequest).not.toHaveBeenCalled()
    })

    it("rejects finalize from an instance whose context was replaced", () => {
      const { ns, apiRequest } = setupFinalizable()
      const oldContext = ns.ContextImpl.context
      ns.ContextImpl.instance.initialise({ ...oldContext })
      const newContext = ns.ContextImpl.context
      expect(newContext).not.toBe(oldContext)
      for (const action of ["CAPTURE", "AUTHORIZE"]) {
        const onDone = vi.fn()
        const onError = vi.fn()
        ns.APIImpl.finalize(action, onDone, onError, oldContext)
        expect(onDone).not.toHaveBeenCalled()
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "processout-js.apm.stale-instance" }))
      }
      expect(apiRequest).not.toHaveBeenCalled()

      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(apmSuccess({ state: "SUCCESS" })))
      const onDone = vi.fn()
      const onError = vi.fn()
      ns.APIImpl.finalize("CAPTURE", onDone, onError, newContext)
      expect(onError).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledWith({ paymentState: "SUCCESS" })
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("a late makeRequest answer from a replaced context does not set the actions", () => {
      for (const invoiceId of ["iv_test", "iv_other"]) {
        const { ns, apiRequest } = setup()
        let answer: (r: Response) => void = () => {}
        apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
          answer = onSuccess
        })
        ns.APIImpl.initialise({ onSuccess: vi.fn() })
        ns.ContextImpl.instance.initialise({ ...ns.ContextImpl.context, invoiceId })
        answer(finalizable)
        apiRequest.mockClear()
        apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(apmSuccess({ state: "SUCCESS" })))
        const { onError } = run(ns, "CAPTURE")
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "processout-js.apm.action-not-available" }))
        expect(apiRequest).not.toHaveBeenCalled()
      }
    })

    it("a makeRequest answer for the current context sets the actions", () => {
      const { ns, apiRequest } = setup()
      let answer: (r: Response) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      answer(finalizable)
      apiRequest.mockClear()
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(apmSuccess({ state: "SUCCESS" })))
      const { onDone, onError } = run(ns, "CAPTURE")
      expect(onError).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it("a late finalize answer after a context switch does not overwrite the actions", () => {
      let answer: (r: Response) => void = () => {}
      const { ns, apiRequest } = setupFinalizable({}, finalizable, (_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      const first = run(ns, "CAPTURE")
      ns.ContextImpl.instance.initialise({ ...ns.ContextImpl.context })
      answer(apmSuccess({ state: "AUTHORIZED", available_actions: ["AUTHORIZE"] }))
      expect(first.onDone).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(apmSuccess({ state: "SUCCESS" })))
      const { onDone, onError } = run(ns, "CAPTURE")
      expect(onError).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it("error and validation answers leave the stored actions unchanged", () => {
      const { ns, apiRequest } = setupFinalizable()
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) =>
        onSuccess({ success: false, error_type: "request.validation.error", invalid_fields: [] }),
      )
      ns.APIImpl.sendFormData({ field: "value" })({})
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess({ success: false, error_type: "gateway.error" }))
      ns.APIImpl.getCurrentStep({})
      apiRequest.mockClear()
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(apmSuccess({ state: "SUCCESS" })))
      const { onDone, onError } = run(ns, "CAPTURE")
      expect(onError).not.toHaveBeenCalled()
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it("network error uses error_type and message from req.response", () => {
      const { ns } = setupFinalizable({}, finalizable, (_m, _e, _d, _s, onError) =>
        onError({ response: { error_type: "invoice.not-capturable", message: "nope" } }, undefined, "processout-js.network-issue"),
      )
      const { onError } = run(ns, "CAPTURE")
      expect(onError).toHaveBeenCalledWith({ code: "invoice.not-capturable", message: "nope" })
    })

    it("network error without a response falls back to defaults", () => {
      const { ns } = setupFinalizable({}, finalizable, (_m, _e, _d, _s, onError) => onError({}, undefined, "processout-js.network-issue"))
      const { onError } = run(ns, "CAPTURE")
      expect(onError).toHaveBeenCalledWith({
        code: "processout-js.network-issue",
        message: "Internal server error. Please contact support.",
      })
    })
  })

  describe("success view timeout", () => {
    it("fires after autoDismissDuration seconds, not milliseconds", () => {
      const { ns, emit } = setup()
      const view = new ns.APMViewSuccess(null, null, { config: { success: true, state: "SUCCESS" } })
      view.render()
      vi.advanceTimersByTime(2999)
      expect(emit).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit.mock.calls[0][1].trigger).toBe("timeout")
    })

    it("uses manualDismissDuration seconds when requiresAction is set", () => {
      const { ns, emit } = setup({
        success: { enabled: true, autoDismissDuration: 3, manualDismissDuration: 60, requiresAction: true },
      })
      const view = new ns.APMViewSuccess(null, null, { config: { success: true, state: "SUCCESS" } })
      view.render()
      vi.advanceTimersByTime(59999)
      expect(emit).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(emit).toHaveBeenCalledTimes(1)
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
      vi.advanceTimersByTime(3000)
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

    it("finalize on the new context is rejected until an answer reports actions", () => {
      const { ns } = setup({}, { success: true, state: "AUTHORIZED", available_actions: ["CAPTURE"] })
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      ns.APIImpl.resetForNewInstance()

      const otherRequest = vi.fn((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
      // Same invoice id, so only the reset (not the invoice binding) can reject the action
      secondContext(ns, otherRequest, "iv_test")
      const onDone = vi.fn()
      const onError = vi.fn()
      ns.APIImpl.finalize("CAPTURE", onDone, onError, ns.ContextImpl.context)

      expect(onDone).not.toHaveBeenCalled()
      expect(onError.mock.calls[0][0].code).toBe("processout-js.apm.action-not-available")
      expect(otherRequest).not.toHaveBeenCalled()

      otherRequest.mockImplementation((_m, _e, _d, onSuccess) =>
        onSuccess({ success: true, state: "AUTHORIZED", available_actions: ["CAPTURE"] }),
      )
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      otherRequest.mockClear()
      const next = vi.fn()
      ns.APIImpl.finalize("CAPTURE", vi.fn(), next, ns.ContextImpl.context)
      expect(next).not.toHaveBeenCalled()
      expect(otherRequest).toHaveBeenCalledTimes(1)
    })

    it("an old request still in flight does not poll or record actions after the reset", () => {
      const { ns, apiRequest } = setup()
      let oldOnSuccess: (response: Response) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        oldOnSuccess = onSuccess
      })
      ns.APIImpl.initialise({ onSuccess: vi.fn() })
      expect(apiRequest).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()

      ns.APIImpl.resetForNewInstance()
      const otherRequest = vi.fn()
      secondContext(ns, otherRequest, "iv_test")

      oldOnSuccess({ success: true, state: "PENDING", available_actions: ["CAPTURE"] })
      vi.advanceTimersByTime(10000)
      expect(apiRequest).not.toHaveBeenCalled()
      expect(otherRequest).not.toHaveBeenCalled()

      const onDone = vi.fn()
      const onError = vi.fn()
      ns.APIImpl.finalize("CAPTURE", onDone, onError, ns.ContextImpl.context)
      expect(onDone).not.toHaveBeenCalled()
      expect(onError.mock.calls[0][0].code).toBe("processout-js.apm.action-not-available")
      expect(otherRequest).not.toHaveBeenCalled()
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
