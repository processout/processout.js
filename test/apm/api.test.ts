import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadApmApi, loadApmImpl } from "../support/loadNamespace"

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

// Mirrors the backoff shared with the mobile SDKs: 150ms * 1.45^attempt, clamped to [3s, 90s]
const delayFor = (attempt: number): number => Math.min(90000, Math.max(3000, 150 * Math.pow(1.45, attempt)))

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
      // Retry fires after 1s; PENDING then keeps polling (first poll after 3s), so stop before it
      vi.advanceTimersByTime(1000)

      expect(apiRequest).toHaveBeenCalledTimes(2)
      for (const call of apiRequest.mock.calls) {
        expect(call[2].save_source).toBe(true)
        expect(call[6]).toEqual({ clientSecret: "secret_x" })
      }
    })
  })

  describe("first request transport", () => {
    it("POSTs to invoices/<id>/apm-payment through poClient.apiRequest in the authorization flow", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(apiRequest.mock.calls[0][0]).toBe("POST")
      expect(apiRequest.mock.calls[0][1]).toBe("invoices/iv_test/apm-payment")
    })

    it("POSTs to customers/<id>/apm-tokens/<token>/tokenize through poClient.apiRequest in the tokenization flow", () => {
      const { ns, apiRequest } = setup(tokenizationFlow)
      ns.APIImpl.initialise({})
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(apiRequest.mock.calls[0][0]).toBe("POST")
      expect(apiRequest.mock.calls[0][1]).toBe("customers/cust_test/apm-tokens/tok_test/tokenize")
    })
  })

  describe("redirect result", () => {
    it("getCurrentStepAfterRedirect posts _redirect_result to the tokenize endpoint with the step body", () => {
      const { ns, apiRequest } = setup(tokenizationFlow)
      ns.APIImpl.getCurrentStepAfterRedirect("gway_req_x")({})
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(apiRequest.mock.calls[0][0]).toBe("POST")
      expect(apiRequest.mock.calls[0][1]).toBe("customers/cust_test/apm-tokens/tok_test/tokenize")
      expect(apiRequest.mock.calls[0][2].gateway_configuration_id).toBe("gway_conf_test")
      expect(apiRequest.mock.calls[0][2]._redirect_result).toBe("gway_req_x")
    })

    it("the poll after a PENDING answer does not repeat _redirect_result", () => {
      const { ns, apiRequest } = setup(tokenizationFlow)
      ns.APIImpl.getCurrentStepAfterRedirect("gway_req_x")({})
      expect(apiRequest).toHaveBeenCalledTimes(1)
      // First poll fires after the 3s minimum backoff
      vi.advanceTimersByTime(3000)

      expect(apiRequest).toHaveBeenCalledTimes(2)
      expect(apiRequest.mock.calls[0][2]._redirect_result).toBe("gway_req_x")
      expect(apiRequest.mock.calls[1][2]).not.toHaveProperty("_redirect_result")
      expect(apiRequest.mock.calls[1][2].gateway_configuration_id).toBe("gway_conf_test")
    })

    it("the retry after a network error keeps _redirect_result", () => {
      const { ns, apiRequest } = setup(tokenizationFlow)
      apiRequest
        .mockImplementationOnce((_method, _endpoint, _data, _onSuccess, onError) =>
          onError({ status: 0 }, undefined, "processout-js.network-issue"),
        )
        .mockImplementationOnce((_method, _endpoint, _data, onSuccess) =>
          onSuccess({ success: true, state: "PENDING" }),
        )
      ns.APIImpl.getCurrentStepAfterRedirect("gway_req_x")({})
      // Retry fires after 1s; PENDING then keeps polling (first poll after 3s), so stop before it
      vi.advanceTimersByTime(1000)

      expect(apiRequest).toHaveBeenCalledTimes(2)
      for (const call of apiRequest.mock.calls) {
        expect(call[2]._redirect_result).toBe("gway_req_x")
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

    describe("getRedirectKey", () => {
      const ns0 = () => setup().ns

      it("returns a non-empty string key", () => {
        expect(ns0().getRedirectKey({ hint: "h", url: "u", key: "k1" })).toBe("k1")
      })

      it("returns undefined for an empty string, a missing key, null, a non-string and no redirect", () => {
        const get = ns0().getRedirectKey
        expect(get({ hint: "h", url: "u", key: "" })).toBeUndefined()
        expect(get({ hint: "h", url: "u" })).toBeUndefined()
        expect(get({ hint: "h", url: "u", key: null })).toBeUndefined()
        expect(get({ hint: "h", url: "u", key: 5 })).toBeUndefined()
        expect(get(undefined)).toBeUndefined()
        expect(get(null)).toBeUndefined()
      })
    })

    describe("selectRedirect", () => {
      const ns0 = () => setup().ns
      const deep2 = { hint: "h", url: "psp-app2://pay", type: "deep_link" }

      it("returns entries with and without a key as they are", () => {
        const keyed = { hint: "h", url: "https://psp.test/k", type: "web", key: "k1" }
        expect(ns0().selectRedirect({ redirect: keyed })).toBe(keyed)
        expect(ns0().selectRedirect({ redirect: web })).toBe(web)
      })

      it("returns the first of two deep links that differ only by key, keeping its key", () => {
        const first = { hint: "h", url: "psp-app://pay", type: "deep_link", key: "a" }
        const second = { hint: "h", url: "psp-app://pay", type: "deep_link", key: "b" }
        const picked = ns0().selectRedirect({ redirect: first, alternative_redirects: [second] })
        expect(picked).toBe(first)
        expect(picked.key).toBe("a")
      })

      it("does not let the key influence the choice", () => {
        const keyedDeep = { ...deep, key: "d" }
        expect(ns0().selectRedirect({ redirect: keyedDeep, alternative_redirects: [web] })).toBe(web)
        const keyedWeb = { ...web2, key: "w" }
        expect(ns0().selectRedirect({ redirect: web, alternative_redirects: [keyedWeb] })).toBe(web)
      })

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

      describe("failure report", () => {
        const app = { hint: "h", url: "javascript:x", type: "deep_link", key: "app" }
        const unknownWeb = { hint: "h", url: "https://x", type: "unknown", key: "web" }
        const unkeyed = { hint: "h", url: "data:x", type: "deep_link" }
        const unusable = () => nextStep({ redirect: app, alternative_redirects: [unknownWeb, unkeyed] })
        const goodWeb = { hint: "h", url: "https://psp.test/next", type: "web", key: "next" }

        // Answers the requests in order; the last answer repeats
        const answers = (apiRequest: ReturnType<typeof setup>["apiRequest"], list: Response[]) => {
          let i = 0
          apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(list[Math.min(i++, list.length - 1)]))
        }

        it("reports the keyed candidates as failed, in order, skipping unkeyed ones", () => {
          const { ns, apiRequest } = setup({}, unusable())
          answers(apiRequest, [unusable(), { success: true, state: "PENDING" }])
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onFailure })
          expect(apiRequest).toHaveBeenCalledTimes(2)
          expect(apiRequest.mock.calls[1][2]).toEqual({
            gateway_configuration_id: "gway_conf_test",
            source: undefined,
            redirect: { success: false, failure_reason: "error", failed_link_keys: ["app", "web"] },
          })
          expect(onFailure).not.toHaveBeenCalled()
        })

        it("renders a usable redirect answered to the report", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusable(), nextStep({ redirect: goodWeb })])
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onFailure })
          expect(onFailure).not.toHaveBeenCalled()
          expect(onSuccess).toHaveBeenCalledTimes(1)
          expect(onSuccess.mock.calls[0][0].state).toBe("REDIRECT")
          expect(onSuccess.mock.calls[0][0].redirect.url).toBe(goodWeb.url)
        })

        it("handles a form answered to the report like any answer", () => {
          const { ns, apiRequest } = setup()
          const form = { success: true, state: "PENDING", elements: [{ form: { parameter_definitions: [] } }] }
          answers(apiRequest, [unusable(), form])
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onFailure })
          expect(onFailure).not.toHaveBeenCalled()
          expect(onSuccess).toHaveBeenCalledTimes(1)
          expect(onSuccess.mock.calls[0][0].state).toBe("PENDING")
        })

        it("handles a validation error answered to the report like any answer", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusable(), { success: false, error_type: "request.validation.error", invalid_fields: [] }])
          const onSuccess = vi.fn()
          const onError = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onError, onFailure })
          expect(onSuccess).not.toHaveBeenCalled()
          expect(onFailure).not.toHaveBeenCalled()
          expect(onError).toHaveBeenCalledTimes(1)
          expect(onError.mock.calls[0][0].state).toBe("VALIDATION_ERROR")
        })

        it("handles an api error answered to the report like any answer", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusable(), { success: false, error_type: "gateway.declined", message: "declined" }])
          const onSuccess = vi.fn()
          const onError = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onError, onFailure })
          expect(onSuccess).not.toHaveBeenCalled()
          expect(onError).not.toHaveBeenCalled()
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("gateway.declined")
        })

        it("fails locally when the answer to the report has no usable link either, without a third request", () => {
          const { ns, apiRequest } = setup({}, unusable())
          answers(apiRequest, [unusable()])
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess, onFailure })
          expect(apiRequest).toHaveBeenCalledTimes(2)
          expect(onSuccess).not.toHaveBeenCalled()
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
        })

        // An answer with no usable link whose candidates carry exactly these keys, in order
        const unusableWith = (...keys: string[]) => nextStep({
          redirect: { hint: "h", url: "javascript:x", type: "deep_link", key: keys[0] },
          alternative_redirects: keys.slice(1).map(key => ({ hint: "h", url: "https://x", type: "unknown", key })),
        })
        const reportBody = (...keys: string[]) => ({
          gateway_configuration_id: "gway_conf_test",
          source: undefined,
          redirect: { success: false, failure_reason: "error", failed_link_keys: keys },
        })
        const pending = { success: true, state: "PENDING" }

        it("reports again when a later poll answer has no usable link and new keys", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusableWith("a"), pending, unusableWith("b", "c"), pending])
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess: vi.fn(), onFailure })
          expect(apiRequest).toHaveBeenCalledTimes(2)
          vi.advanceTimersByTime(3000)
          expect(apiRequest).toHaveBeenCalledTimes(4)
          expect(apiRequest.mock.calls[1][2]).toEqual(reportBody("a"))
          expect(apiRequest.mock.calls[3][2]).toEqual(reportBody("b", "c"))
          expect(onFailure).not.toHaveBeenCalled()
        })

        it("fails locally without a request when a later answer only has already reported keys", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusableWith("a", "b"), pending, unusableWith("b", "a")])
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess: vi.fn(), onFailure })
          vi.advanceTimersByTime(3000)
          expect(apiRequest).toHaveBeenCalledTimes(3)
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
          vi.advanceTimersByTime(60000)
          expect(apiRequest).toHaveBeenCalledTimes(3)
        })

        it("sends at most 3 reports when every answer brings new unusable keys", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusableWith("a"), unusableWith("b"), unusableWith("c"), unusableWith("d"), unusableWith("e")])
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess: vi.fn(), onFailure })
          expect(apiRequest).toHaveBeenCalledTimes(4)
          expect(apiRequest.mock.calls[1][2]).toEqual(reportBody("a"))
          expect(apiRequest.mock.calls[2][2]).toEqual(reportBody("b"))
          expect(apiRequest.mock.calls[3][2]).toEqual(reportBody("c"))
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
          vi.advanceTimersByTime(60000)
          expect(apiRequest).toHaveBeenCalledTimes(4)
        })

        it("retries a network failure on the report with the same body, then fails with the network error", () => {
          const { ns, apiRequest } = setup()
          let call = 0
          apiRequest.mockImplementation((_m, _e, _d, onSuccess, onError) => {
            if (call++ === 0) {
              onSuccess(unusable())
            } else {
              onError({ status: 0 }, undefined, "processout-js.network-issue")
            }
          })
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess: vi.fn(), onFailure })
          vi.advanceTimersByTime(100000)
          // 1 first request, 1 report, 5 retries of the report
          expect(apiRequest).toHaveBeenCalledTimes(7)
          for (const c of apiRequest.mock.calls.slice(1)) {
            expect(c[2]).toEqual(reportBody("app", "web"))
          }
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.network-issue")
        })

        it("gives the report the full retry budget even when the first request consumed retries", () => {
          const { ns, apiRequest } = setup()
          let call = 0
          apiRequest.mockImplementation((_m, _e, _d, onSuccess, onError) => {
            const n = call++
            if (n < 2) {
              onError({ status: 0 }, undefined, "processout-js.network-issue")
            } else if (n === 2) {
              onSuccess(unusable())
            } else {
              onError({ status: 0 }, undefined, "processout-js.network-issue")
            }
          })
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess: vi.fn(), onFailure })
          vi.advanceTimersByTime(100000)
          // 3 first request attempts, 1 report, 5 retries of the report
          expect(apiRequest).toHaveBeenCalledTimes(9)
          for (const c of apiRequest.mock.calls.slice(3)) {
            expect(c[2]).toEqual(reportBody("app", "web"))
          }
          expect(onFailure).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.network-issue")
        })

        it("reports an answer to a non-first request to the same endpoint with the original callbacks", () => {
          const { ns, apiRequest } = setup()
          answers(apiRequest, [unusable(), nextStep({ redirect: goodWeb })])
          const onSuccess = vi.fn()
          const onFailure = vi.fn()
          ns.APIImpl.sendFormData({ field: "value" })({ onSuccess, onFailure })
          expect(apiRequest).toHaveBeenCalledTimes(2)
          expect(apiRequest.mock.calls[1][0]).toBe(apiRequest.mock.calls[0][0])
          expect(apiRequest.mock.calls[1][1]).toBe(apiRequest.mock.calls[0][1])
          expect(apiRequest.mock.calls[1][2]).toEqual(reportBody("app", "web"))
          expect(onFailure).not.toHaveBeenCalled()
          expect(onSuccess).toHaveBeenCalledTimes(1)
          expect(onSuccess.mock.calls[0][0].redirect.url).toBe(goodWeb.url)
        })

        it("sends no report and fails locally without a keyed candidate", () => {
          const { ns, apiRequest } = setup({}, nextStep({ redirect: unkeyed, alternative_redirects: [{ ...unkeyed, key: "" }, null] }))
          const onFailure = vi.fn()
          ns.APIImpl.initialise({ onSuccess: vi.fn(), onFailure })
          expect(apiRequest).toHaveBeenCalledTimes(1)
          expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.redirect-not-supported")
        })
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
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)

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
      let page: any
      // Like the real render, track the mounted view: load() skips re-rendering the pending view while it is mounted.
      const render = vi.fn((View: any) => {
        page.currentView = new View()
      })
      const { ns } = setup({ page: { render } })
      // Skip the constructor (it builds DOM); only load() is under test.
      page = Object.create(ns.APMPageImpl.prototype)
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

  describe("polling backoff", () => {
    // Advances through `count` scheduled polls, each after exactly its backoff delay
    const advancePolls = (ns: Record<string, any>, count: number, from = 0) => {
      for (let attempt = from; attempt < from + count; attempt++) {
        vi.advanceTimersByTime(Math.ceil(delayFor(attempt)))
      }
    }

    const fakeDocument = () => {
      const listeners: Array<() => void> = []
      const doc = {
        visibilityState: "hidden",
        addEventListener: vi.fn((_type: string, listener: () => void) => void listeners.push(listener)),
        show() {
          doc.visibilityState = "visible"
          listeners.forEach(listener => listener())
        },
        hide() {
          doc.visibilityState = "hidden"
          listeners.forEach(listener => listener())
        },
      }
      vi.stubGlobal("document", doc)
      return doc
    }

    beforeEach(() => {
      return () => void vi.unstubAllGlobals()
    })

    describe("backoff delays", () => {
      // Advances to each timer exactly (the delay truncated to whole ms), so no error builds up
      const advanceExactly = (count: number) => {
        for (let attempt = 0; attempt < count; attempt++) {
          vi.advanceTimersByTime(Math.floor(delayFor(attempt)))
        }
      }

      it("starts at the 3s floor", () => {
        const { ns, apiRequest } = setup()
        ns.APIImpl.initialise({})
        vi.advanceTimersByTime(2999)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(2)
      })

      it("follows 150ms * 1.45^attempt between the bounds", () => {
        const { ns, apiRequest } = setup()
        ns.APIImpl.initialise({})
        advanceExactly(9)
        expect(apiRequest).toHaveBeenCalledTimes(10)
        // setTimeout fires after the delay truncated to whole ms
        const wait = Math.floor(150 * Math.pow(1.45, 9))
        vi.advanceTimersByTime(wait - 1)
        expect(apiRequest).toHaveBeenCalledTimes(10)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(11)
      })

      it("caps at 90s", () => {
        const { ns, apiRequest } = setup({ confirmation: { requiresAction: false, timeout: 100000 } })
        ns.APIImpl.initialise({})
        advanceExactly(25)
        expect(apiRequest).toHaveBeenCalledTimes(26)
        vi.advanceTimersByTime(89999)
        expect(apiRequest).toHaveBeenCalledTimes(26)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(27)
      })
    })

    it("polls no earlier than 3s after a pending answer", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(2)
    })

    it("waits longer between later polls", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      advancePolls(ns, 9)
      expect(apiRequest).toHaveBeenCalledTimes(10)

      const delay = delayFor(9)
      expect(delay).toBeGreaterThan(3000)
      vi.advanceTimersByTime(Math.floor(delay) - 1)
      expect(apiRequest).toHaveBeenCalledTimes(10)
      vi.advanceTimersByTime(2)
      expect(apiRequest).toHaveBeenCalledTimes(11)
    })

    it("shortens the wait to the time left before confirmation.timeout and then fails", () => {
      const { ns, apiRequest } = setup()
      const onFailure = vi.fn()
      // 2s left of the 900s timeout, less than the 3s floor
      ns.APIImpl.initialise({ onFailure, initialTimestamp: Date.now() - 898 * 1000 })
      expect(apiRequest).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(2000)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(onFailure).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(2)
      expect(onFailure).toHaveBeenCalledTimes(1)
      expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.apm.polling-reached")

      vi.advanceTimersByTime(300000)
      expect(apiRequest).toHaveBeenCalledTimes(2)
    })

    it("restarts at 3s once polling ended", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      advancePolls(ns, 10)
      expect(apiRequest).toHaveBeenCalledTimes(11)

      apiRequest.mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "SUCCESS" }))
      advancePolls(ns, 1, 10)
      expect(apiRequest).toHaveBeenCalledTimes(12)

      ns.APIImpl.initialise({})
      expect(apiRequest).toHaveBeenCalledTimes(13)
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(13)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(14)
    })

    it("restarts at 3s after cancelPolling", () => {
      const { ns, apiRequest } = setup()
      ns.APIImpl.initialise({})
      advancePolls(ns, 10)
      expect(apiRequest).toHaveBeenCalledTimes(11)

      ns.APIImpl.cancelPolling()
      vi.advanceTimersByTime(300000)
      expect(apiRequest).toHaveBeenCalledTimes(11)

      ns.APIImpl.initialise({})
      expect(apiRequest).toHaveBeenCalledTimes(12)
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(12)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(13)
    })

    describe("page visibility", () => {
      it("polls at once when the page becomes visible and restarts at 3s", () => {
        const doc = fakeDocument()
        const { ns, apiRequest } = setup()
        ns.APIImpl.initialise({})
        advancePolls(ns, 10)
        expect(apiRequest).toHaveBeenCalledTimes(11)

        doc.show()
        expect(apiRequest).toHaveBeenCalledTimes(12)
        vi.advanceTimersByTime(2999)
        expect(apiRequest).toHaveBeenCalledTimes(12)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(13)
      })

      it("installs a single listener", () => {
        const doc = fakeDocument()
        const { ns } = setup()
        ns.APIImpl.initialise({})
        advancePolls(ns, 3)
        expect(doc.addEventListener).toHaveBeenCalledTimes(1)
        expect(doc.addEventListener.mock.calls[0][0]).toBe("visibilitychange")
      })

      it("does nothing when the page becomes hidden", () => {
        const doc = fakeDocument()
        const { ns, apiRequest } = setup()
        ns.APIImpl.initialise({})
        doc.hide()
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(2999)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      it("does nothing when no poll is scheduled", () => {
        const doc = fakeDocument()
        const { ns, apiRequest } = setup({}, { success: true, state: "SUCCESS" })
        ns.APIImpl.initialise({})
        expect(apiRequest).toHaveBeenCalledTimes(1)
        doc.show()
        vi.advanceTimersByTime(60000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      it("does nothing after cancelPolling", () => {
        const doc = fakeDocument()
        const { ns, apiRequest } = setup()
        ns.APIImpl.initialise({})
        ns.APIImpl.cancelPolling()
        doc.show()
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })
    })

    describe("network retries", () => {
      it("stop after 5 retries when the options are passed to getCurrentStep", () => {
        const { ns, apiRequest } = setup()
        apiRequest.mockImplementation((_m, _e, _d, _onSuccess, onError) =>
          onError({ status: 0 }, undefined, "processout-js.network-issue"),
        )
        const onFailure = vi.fn()
        // serviceRetries in the options is what the old code restored on every retry
        ns.APIImpl.getCurrentStep({ serviceRetries: 5, onFailure })
        vi.advanceTimersByTime(120000)

        expect(apiRequest).toHaveBeenCalledTimes(6)
        expect(onFailure).toHaveBeenCalledTimes(1)
        expect(onFailure.mock.calls[0][0].error.code).toBe("processout-js.network-issue")
      })

      it("stop after 5 retries when a background poll keeps failing", () => {
        const { ns, apiRequest } = setup()
        apiRequest
          .mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
          .mockImplementation((_m, _e, _d, _onSuccess, onError) =>
            onError({ status: 0 }, undefined, "processout-js.network-issue"),
          )
        const onFailure = vi.fn()
        ns.APIImpl.initialise({ onFailure })
        vi.advanceTimersByTime(120000)

        expect(apiRequest).toHaveBeenCalledTimes(7)
        expect(onFailure).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe("redirect polling", () => {
    beforeEach(() => {
      return () => void vi.unstubAllGlobals()
    })

    const url = "https://pay.test/step"
    const redirectAnswer = (extra: Record<string, any> = {}) => ({
      success: true,
      state: "NEXT_STEP_REQUIRED",
      redirect: { hint: "", url },
      ...extra,
    })

    const reply = (apiRequest: ReturnType<typeof setup>["apiRequest"], answer: Response, req?: Record<string, any>) =>
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(answer, req))

    const failWith = (apiRequest: ReturnType<typeof setup>["apiRequest"], req: Record<string, any>) =>
      apiRequest.mockImplementation((_m, _e, _d, _onSuccess, onError) => onError(req, undefined, "processout-js.x"))

    // Starts a redirect poll chain; every poll is answered with `answer` until the test changes it
    function start(
      baseline: { actionId?: string, redirectUrl: string, redirectKey?: string, redirectType?: string | null } = { actionId: "act_1", redirectUrl: url },
      answer: Response = redirectAnswer({ action_id: "act_1" }),
      overrides: Record<string, any> = {},
    ) {
      const { ns, emit, apiRequest } = setup(overrides, answer)
      apiRequest.mockClear()
      const onLeft = vi.fn()
      const stop = ns.APIImpl.pollRedirect(baseline, onLeft)
      return { ns, emit, apiRequest, onLeft, stop }
    }

    // Advances through `count` polls, each after exactly its backoff delay
    const advancePolls = (ns: Record<string, any>, count: number, from = 0) => {
      for (let attempt = from; attempt < from + count; attempt++) {
        vi.advanceTimersByTime(Math.ceil(delayFor(attempt)))
      }
    }

    it("first poll runs at 3000ms, not before, and posts like getCurrentStep", () => {
      const { apiRequest } = start()
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(0)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      const [method, endpoint, body] = apiRequest.mock.calls[0]
      expect(method).toBe("POST")
      expect(endpoint).toBe("invoices/iv_test/apm-payment")
      expect(body).toEqual({ gateway_configuration_id: "gway_conf_test", source: undefined })
    })

    it("later polls follow the backoff", () => {
      const { ns, apiRequest, onLeft } = start()
      advancePolls(ns, 9)
      expect(apiRequest).toHaveBeenCalledTimes(9)

      const delay = delayFor(9)
      expect(delay).toBeGreaterThan(3000)
      vi.advanceTimersByTime(Math.floor(delay) - 1)
      expect(apiRequest).toHaveBeenCalledTimes(9)
      vi.advanceTimersByTime(2)
      expect(apiRequest).toHaveBeenCalledTimes(10)
      expect(onLeft).not.toHaveBeenCalled()
    })

    describe("baseline with action_id", () => {
      it("keeps polling while the answer has the same action_id", () => {
        const { apiRequest, onLeft } = start()
        vi.advanceTimersByTime(3000 * 3)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("keeps polling when only the action_id matches, whatever the rest says", () => {
        const { apiRequest, onLeft } = start(undefined, { success: true, state: "SUCCESS", action_id: "act_1" })
        vi.advanceTimersByTime(3000 * 2)
        expect(apiRequest).toHaveBeenCalledTimes(2)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("calls onLeftRedirect once and stops on a different action_id", () => {
        const { apiRequest, onLeft } = start()
        reply(apiRequest, redirectAnswer({ action_id: "act_2" }))
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })

      it("treats an answer without action_id as left", () => {
        const { apiRequest, onLeft } = start()
        reply(apiRequest, redirectAnswer())
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })
    })

    describe("baseline without action_id", () => {
      const noId = { redirectUrl: url }

      it("keeps polling on a REDIRECT to the same url", () => {
        const { apiRequest, onLeft } = start(noId, redirectAnswer())
        vi.advanceTimersByTime(3000 * 3)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("keeps polling when only the query or hash of the url changes", () => {
        const { apiRequest, onLeft } = start(noId, redirectAnswer({ redirect: { hint: "", url: `${url}?token=fresh#frag` } }))
        vi.advanceTimersByTime(3000 * 3)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("is left on a different path", () => {
        const { onLeft } = start(noId, redirectAnswer({ redirect: { hint: "", url: "https://pay.test/other" } }))
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })

      it("is left on a different origin", () => {
        const { onLeft } = start(noId, redirectAnswer({ redirect: { hint: "", url: "https://evil.test/step" } }))
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })

      it("compares an unparseable url exactly", () => {
        const app = { redirectUrl: "myapp://pay?x=1" }
        const same = start(app, redirectAnswer({ redirect: { hint: "", type: "deep_link", url: "myapp://pay?x=1" } }))
        vi.advanceTimersByTime(3000)
        expect(same.onLeft).not.toHaveBeenCalled()
        const other = start(app, redirectAnswer({ redirect: { hint: "", type: "deep_link", url: "myapp://pay?x=2" } }))
        vi.advanceTimersByTime(3000)
        expect(other.onLeft).toHaveBeenCalledTimes(1)
      })

      describe("with keys", () => {
        const keyed = { redirectUrl: url, redirectKey: "k1", redirectType: "web" as string | null }
        const link = (extra: Record<string, any>) => redirectAnswer({ redirect: { hint: "", url, ...extra } })

        it("keeps polling on a rebuilt url with the same key and type", () => {
          const { apiRequest, onLeft } = start(keyed, link({ url: "https://other.test/rebuilt", key: "k1", type: "web" }))
          vi.advanceTimersByTime(3000 * 3)
          expect(apiRequest).toHaveBeenCalledTimes(3)
          expect(onLeft).not.toHaveBeenCalled()
        })

        it("counts a missing or null type as web", () => {
          const { onLeft } = start(keyed, link({ key: "k1" }))
          vi.advanceTimersByTime(3000)
          expect(onLeft).not.toHaveBeenCalled()
          const nullType = start({ ...keyed, redirectType: null }, link({ key: "k1", type: "web" }))
          vi.advanceTimersByTime(3000)
          expect(nullType.onLeft).not.toHaveBeenCalled()
        })

        it("is left on a different key with the same url", () => {
          const { onLeft } = start(keyed, link({ key: "k2", type: "web" }))
          vi.advanceTimersByTime(3000)
          expect(onLeft).toHaveBeenCalledTimes(1)
        })

        it("is left on the same key with a different type", () => {
          const { onLeft } = start(keyed, link({ key: "k1", type: "deep_link" }))
          vi.advanceTimersByTime(3000)
          expect(onLeft).toHaveBeenCalledTimes(1)
        })

        it("compares the url when the answer has no key", () => {
          const same = start(keyed, link({}))
          vi.advanceTimersByTime(3000)
          expect(same.onLeft).not.toHaveBeenCalled()
          const other = start(keyed, link({ url: "https://other.test/x" }))
          vi.advanceTimersByTime(3000)
          expect(other.onLeft).toHaveBeenCalledTimes(1)
        })

        it("with an action_id, ignores the key and compares the action_id", () => {
          const same = start(
            { ...keyed, actionId: "act_1" },
            redirectAnswer({ action_id: "act_1", redirect: { hint: "", url: "https://other.test/rebuilt", key: "k1" } }),
          )
          vi.advanceTimersByTime(3000)
          expect(same.onLeft).not.toHaveBeenCalled()
          const other = start({ ...keyed, actionId: "act_1" }, redirectAnswer({ action_id: "act_2", redirect: { hint: "", url, key: "k1" } }))
          vi.advanceTimersByTime(3000)
          expect(other.onLeft).toHaveBeenCalledTimes(1)
        })
      })

      it("is left on a REDIRECT to a different url", () => {
        const { apiRequest, onLeft } = start(noId, redirectAnswer({ redirect: { hint: "", url: "https://other.test" } }))
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      for (const [name, answer] of [
        ["SUCCESS", { success: true, state: "SUCCESS" }],
        ["PENDING", { success: true, state: "PENDING" }],
        ["NEXT_STEP_REQUIRED with a form", { success: true, state: "NEXT_STEP_REQUIRED", elements: [] }],
      ] as Array<[string, Response]>) {
        it(`is left on ${name}`, () => {
          const { apiRequest, onLeft } = start(noId, answer)
          vi.advanceTimersByTime(3000)
          expect(onLeft).toHaveBeenCalledTimes(1)
          vi.advanceTimersByTime(300000)
          expect(apiRequest).toHaveBeenCalledTimes(1)
          expect(onLeft).toHaveBeenCalledTimes(1)
        })
      }
    })

    it("a PENDING answer leaves and starts no pending poll chain", () => {
      const { apiRequest, onLeft } = start(undefined, { success: true, state: "PENDING", action_id: "act_2" })
      vi.advanceTimersByTime(3000)
      expect(onLeft).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(300000)
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("a SUCCESS answer with the success view disabled emits no success and leaves", () => {
      const { apiRequest, emit, onLeft } = start(undefined, { success: true, state: "SUCCESS", action_id: "act_2" }, {
        success: { enabled: false },
      })
      vi.advanceTimersByTime(3000)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(onLeft).toHaveBeenCalledTimes(1)
      expect(emit).not.toHaveBeenCalled()
    })

    it("an api error answer leaves", () => {
      const { apiRequest, onLeft } = start()
      reply(apiRequest, { success: false, error_type: "resource.not-found", message: "nope" })
      vi.advanceTimersByTime(3000)
      expect(onLeft).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(300000)
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("a validation answer leaves", () => {
      const { apiRequest, onLeft } = start()
      reply(apiRequest, { success: false, error_type: "request.validation.error", invalid_fields: [] })
      vi.advanceTimersByTime(3000)
      expect(onLeft).toHaveBeenCalledTimes(1)
    })

    it("a redirect-not-supported answer leaves", () => {
      const { apiRequest, onLeft } = start()
      reply(apiRequest, {
        success: true,
        state: "NEXT_STEP_REQUIRED",
        redirect: { hint: "", url: "app://x", type: "other" },
        action_id: "act_1",
      })
      vi.advanceTimersByTime(3000)
      expect(onLeft).toHaveBeenCalledTimes(1)
    })

    it("a keyed answer with no usable link leaves without sending a failure report", () => {
      const { apiRequest, onLeft } = start()
      reply(apiRequest, {
        success: true,
        state: "NEXT_STEP_REQUIRED",
        redirect: { hint: "", url: "app://x", type: "other", key: "app" },
        action_id: "act_1",
      })
      vi.advanceTimersByTime(3000)
      expect(onLeft).toHaveBeenCalledTimes(1)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      expect(apiRequest.mock.calls[0][2].redirect).toBeUndefined()
    })

    describe("errors", () => {
      const networkErrors: Array<[string, (apiRequest: ReturnType<typeof setup>["apiRequest"]) => void]> = [
        ["status 0", apiRequest => failWith(apiRequest, { status: 0 })],
        ["status 502", apiRequest => failWith(apiRequest, { status: 502 })],
        ["status 409 on the error callback", apiRequest => failWith(apiRequest, { status: 409 })],
        [
          "status 409 with an error body",
          apiRequest => reply(apiRequest, { success: false, error_type: "PaymentSimultaneouslyProcessedError", message: "busy" }, { status: 409 }),
        ],
        ["status 503 with a body", apiRequest => reply(apiRequest, {}, { status: 503 })],
        ["status 500 with a body", apiRequest => reply(apiRequest, {}, { status: 500 })],
        ["status 429 with a body", apiRequest => reply(apiRequest, {}, { status: 429 })],
        ["status 429 on the error callback", apiRequest => failWith(apiRequest, { status: 429 })],
        ["status 200 with an empty object", apiRequest => reply(apiRequest, {}, { status: 200 })],
      ]

      for (const [name, fail] of networkErrors) {
        it(`${name}: no onLeftRedirect, no onFailure, retries at the next backoff step`, () => {
          const { ns, apiRequest, onLeft } = start()
          fail(apiRequest)
          advancePolls(ns, 11)
          expect(apiRequest).toHaveBeenCalledTimes(11)
          expect(onLeft).not.toHaveBeenCalled()
        })

        it(`${name}: polling goes on normally after the api recovers`, () => {
          const { ns, apiRequest, onLeft } = start()
          fail(apiRequest)
          advancePolls(ns, 2)
          reply(apiRequest, redirectAnswer({ action_id: "act_2" }))
          advancePolls(ns, 1, 2)
          expect(apiRequest).toHaveBeenCalledTimes(3)
          expect(onLeft).toHaveBeenCalledTimes(1)
        })
      }

      it("a 409 does not call onFailure of a normal request, which behaves as before", () => {
        const { ns, apiRequest } = setup()
        const onFailure = vi.fn()
        reply(apiRequest, { success: false, error_type: "PaymentSimultaneouslyProcessedError", message: "busy" }, { status: 409 })
        ns.APIImpl.getCurrentStep({ onFailure })
        expect(onFailure).toHaveBeenCalledTimes(1)
        expect(onFailure.mock.calls[0][0].error.code).toBe("PaymentSimultaneouslyProcessedError")

        failWith(apiRequest, { status: 409 })
        ns.APIImpl.getCurrentStep({ onFailure })
        expect(onFailure).toHaveBeenCalledTimes(2)
      })

      it("a 5xx answer of a normal request is not routed to onNetworkFailure unless set", () => {
        const { ns, apiRequest } = setup()
        const onFailure = vi.fn()
        failWith(apiRequest, { status: 502 })
        ns.APIImpl.getCurrentStep({ serviceRetries: 0, onFailure })
        expect(onFailure).toHaveBeenCalledTimes(1)
      })

      it("a 400 error answer leaves", () => {
        const { apiRequest, onLeft } = start()
        reply(apiRequest, { success: false, error_type: "request.bad", message: "no" }, { status: 400 })
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      it("a 410 FAILED answer leaves", () => {
        const { apiRequest, onLeft } = start()
        reply(apiRequest, { success: true, state: "FAILED" }, { status: 410 })
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      // Documented choice: any other api answer (4xx, 404, 401) is an answer, not a retry; the reload shows the outcome
      for (const status of [400, 401]) {
        it(`status ${status} leaves`, () => {
          const { apiRequest, onLeft } = start()
          failWith(apiRequest, { status, response: { error_type: "request.x", message: "no" } })
          vi.advanceTimersByTime(3000)
          expect(onLeft).toHaveBeenCalledTimes(1)
          vi.advanceTimersByTime(300000)
          expect(apiRequest).toHaveBeenCalledTimes(1)
        })
      }
    })

    it("ends silently at confirmation.timeout", () => {
      const { apiRequest, onLeft } = start(undefined, undefined, { confirmation: { requiresAction: false, timeout: 10 } })
      vi.advanceTimersByTime(9000)
      expect(apiRequest).toHaveBeenCalledTimes(3)
      // the last wait is shortened to the time left, then the chain ends without a request
      vi.advanceTimersByTime(1002)
      expect(apiRequest).toHaveBeenCalledTimes(3)
      vi.advanceTimersByTime(300000)
      expect(apiRequest).toHaveBeenCalledTimes(3)
      expect(onLeft).not.toHaveBeenCalled()
    })

    describe("an answer arriving after confirmation.timeout", () => {
      // Holds the callbacks of the poll sent at 3000ms, then lets the timeout (10s) pass before answering
      const startWithHeldPoll = () => {
        const { apiRequest, onLeft } = start(undefined, undefined, { confirmation: { requiresAction: false, timeout: 10 } })
        let held: { onSuccess: (data: any) => void, onError: (...args: any[]) => void } | undefined
        apiRequest.mockImplementation((_m, _e, _d, onSuccess, onError) => {
          held = { onSuccess, onError }
        })
        vi.advanceTimersByTime(3000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(8000)
        return { apiRequest, onLeft, held: held! }
      }

      it("is ignored when it left the step", () => {
        const { apiRequest, onLeft, held } = startWithHeldPoll()
        held.onSuccess(redirectAnswer({ action_id: "act_2" }))
        vi.advanceTimersByTime(300000)
        expect(onLeft).not.toHaveBeenCalled()
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      it("is ignored when it is an api error", () => {
        const { apiRequest, onLeft, held } = startWithHeldPoll()
        held.onError({ status: 400, response: { error_type: "request.x", message: "no" } }, undefined, "processout-js.x")
        vi.advanceTimersByTime(300000)
        expect(onLeft).not.toHaveBeenCalled()
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })
    })

    describe("stop", () => {
      it("cancels the scheduled poll", () => {
        const { apiRequest, onLeft, stop } = start()
        vi.advanceTimersByTime(1000)
        stop()
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(0)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("ignores the answer of an in-flight poll", () => {
        const { apiRequest, onLeft, stop } = start()
        let answer: (data: any) => void = () => {}
        apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
          answer = onSuccess
        })
        vi.advanceTimersByTime(3000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        stop()
        answer(redirectAnswer({ action_id: "act_2" }))
        vi.advanceTimersByTime(300000)
        expect(onLeft).not.toHaveBeenCalled()
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      it("leaves a newer request alone", () => {
        const { ns, apiRequest, onLeft, stop } = start()
        reply(apiRequest, { success: true, state: "PENDING" })
        // e.g. the step reload, which starts its own pending poll chain
        ns.APIImpl.getCurrentStep({})
        expect(apiRequest).toHaveBeenCalledTimes(1)
        stop()
        vi.advanceTimersByTime(3000)
        expect(apiRequest).toHaveBeenCalledTimes(2)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("is safe to call twice", () => {
        const { apiRequest, stop } = start()
        stop()
        expect(() => stop()).not.toThrow()
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(0)
      })

      it("is a no-op after the chain left", () => {
        const { ns, apiRequest, onLeft, stop } = start()
        reply(apiRequest, redirectAnswer({ action_id: "act_2" }))
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
        // a request started by the reload must survive the late stop()
        reply(apiRequest, { success: true, state: "PENDING" })
        ns.APIImpl.getCurrentStep({})
        stop()
        vi.advanceTimersByTime(3000)
        expect(apiRequest).toHaveBeenCalledTimes(3)
      })
    })

    it("a second pollRedirect supersedes the first", () => {
      const { ns, apiRequest, onLeft } = start()
      const onLeft2 = vi.fn()
      ns.APIImpl.pollRedirect({ actionId: "act_1", redirectUrl: url }, onLeft2)
      vi.advanceTimersByTime(3000)
      expect(apiRequest).toHaveBeenCalledTimes(1)

      reply(apiRequest, redirectAnswer({ action_id: "act_2" }))
      vi.advanceTimersByTime(3000)
      expect(onLeft2).toHaveBeenCalledTimes(1)
      expect(onLeft).not.toHaveBeenCalled()
    })

    it("a second pollRedirect drops the answer in flight of the first", () => {
      const { ns, apiRequest, onLeft } = start()
      let answer: (data: any) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      vi.advanceTimersByTime(3000)
      const onLeft2 = vi.fn()
      ns.APIImpl.pollRedirect({ actionId: "act_1", redirectUrl: url }, onLeft2)
      answer(redirectAnswer({ action_id: "act_2" }))
      expect(onLeft).not.toHaveBeenCalled()
      expect(onLeft2).not.toHaveBeenCalled()
    })

    describe("redirect report", () => {
      const keyed = { actionId: "act_1", redirectUrl: url, redirectKey: "app" }
      const report = { success: true, key: "app" }

      describe("handed to the reload", () => {
        const loadAfter = (
          ns: Record<string, any>,
          apiRequest: ReturnType<typeof setup>["apiRequest"],
          result?: string,
          key: string | null = "app",
        ) => {
          apiRequest.mockClear()
          ns.APIImpl.getCurrentStepAfterRedirect(result, key === null ? undefined : key)({})
          return apiRequest.mock.calls[0][2]
        }

        it("the loader carries the report when called before any answer", () => {
          const { ns, apiRequest } = start(keyed)
          expect(loadAfter(ns, apiRequest)).toEqual({ gateway_configuration_id: "gway_conf_test", source: undefined, redirect: report })
        })

        it("the loader carries no report after a poll was answered", () => {
          const { ns, apiRequest } = start(keyed)
          advancePolls(ns, 1)
          expect(loadAfter(ns, apiRequest)).not.toHaveProperty("redirect")
        })

        it("the loader still carries the report after a poll network failure", () => {
          const { ns, apiRequest } = start(keyed)
          failWith(apiRequest, { status: 0 })
          advancePolls(ns, 1)
          expect(loadAfter(ns, apiRequest).redirect).toEqual(report)
        })

        it("the loader sends the redirect result and the report in one body", () => {
          const { ns, apiRequest } = start(keyed)
          const body = loadAfter(ns, apiRequest, "gway_req_x")
          expect(apiRequest).toHaveBeenCalledTimes(1)
          expect(body._redirect_result).toBe("gway_req_x")
          expect(body.redirect).toEqual(report)
        })

        it("the loader without a redirect result has no _redirect_result", () => {
          const { ns, apiRequest } = start(keyed)
          expect(loadAfter(ns, apiRequest)).not.toHaveProperty("_redirect_result")
        })

        it("the report is consumed by the first reload", () => {
          const { ns, apiRequest } = start(keyed)
          expect(loadAfter(ns, apiRequest)).toHaveProperty("redirect")
          expect(loadAfter(ns, apiRequest)).not.toHaveProperty("redirect")
        })

        it("stopping the chain keeps the report for the reload", () => {
          const { ns, apiRequest, stop } = start(keyed)
          stop()
          expect(loadAfter(ns, apiRequest).redirect).toEqual(report)
        })

        it("a chain without a key leaves the body like getCurrentStep", () => {
          const { ns, apiRequest } = start({ actionId: "act_1", redirectUrl: url })
          expect(loadAfter(ns, apiRequest)).toEqual({ gateway_configuration_id: "gway_conf_test", source: undefined })
        })

        it("a chain without a key drops the report of the previous chain", () => {
          const { ns, apiRequest } = start(keyed)
          ns.APIImpl.pollRedirect({ actionId: "act_1", redirectUrl: url }, vi.fn())
          expect(loadAfter(ns, apiRequest)).not.toHaveProperty("redirect")
        })

        it("cancelPolling clears the report", () => {
          const { ns, apiRequest } = start(keyed)
          ns.APIImpl.cancelPolling()
          expect(loadAfter(ns, apiRequest)).not.toHaveProperty("redirect")
        })

        it("a loader for another key sends no report and drops the pending one", () => {
          const { ns, apiRequest } = start(keyed)
          expect(loadAfter(ns, apiRequest, undefined, "other")).not.toHaveProperty("redirect")
          expect(loadAfter(ns, apiRequest)).not.toHaveProperty("redirect")
        })

        it("a loader without a key sends no report", () => {
          const { ns, apiRequest } = start(keyed)
          expect(loadAfter(ns, apiRequest, undefined, null)).not.toHaveProperty("redirect")
        })

        it("a loader for the matching key sends the report", () => {
          const { ns, apiRequest } = start({ ...keyed, redirectKey: "second" })
          expect(loadAfter(ns, apiRequest, undefined, "second").redirect).toEqual({ success: true, key: "second" })
        })
      })

      it("the first poll carries the report, later ones do not", () => {
        const { ns, apiRequest, onLeft } = start(keyed)
        advancePolls(ns, 3)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        expect(apiRequest.mock.calls[0][2]).toEqual({ gateway_configuration_id: "gway_conf_test", source: undefined, redirect: report })
        expect(apiRequest.mock.calls[1][2]).not.toHaveProperty("redirect")
        expect(apiRequest.mock.calls[2][2]).not.toHaveProperty("redirect")
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("no redirect field on any poll without a key", () => {
        const { ns, apiRequest } = start({ actionId: "act_1", redirectUrl: url })
        advancePolls(ns, 3)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        for (const call of apiRequest.mock.calls) {
          expect(call[2]).not.toHaveProperty("redirect")
        }
      })

      for (const status of [0, 409, 429, 500, 502]) {
        it(`a network failure (status ${status}) on the first poll sends the report again, then stops`, () => {
          const { ns, apiRequest } = start(keyed)
          failWith(apiRequest, { status })
          advancePolls(ns, 1)
          expect(apiRequest.mock.calls[0][2].redirect).toEqual(report)
          reply(apiRequest, redirectAnswer({ action_id: "act_1" }))
          advancePolls(ns, 1, 1)
          expect(apiRequest.mock.calls[1][2].redirect).toEqual(report)
          advancePolls(ns, 2, 2)
          expect(apiRequest).toHaveBeenCalledTimes(4)
          expect(apiRequest.mock.calls[2][2]).not.toHaveProperty("redirect")
          expect(apiRequest.mock.calls[3][2]).not.toHaveProperty("redirect")
        })
      }

      it("an uninterpretable answer on the first poll sends the report again, then stops", () => {
        const { ns, apiRequest, onLeft } = start(keyed)
        reply(apiRequest, {} as Response, { status: 200 })
        advancePolls(ns, 1)
        expect(apiRequest.mock.calls[0][2].redirect).toEqual(report)
        expect(onLeft).not.toHaveBeenCalled()
        reply(apiRequest, redirectAnswer({ action_id: "act_1" }))
        advancePolls(ns, 1, 1)
        expect(apiRequest.mock.calls[1][2].redirect).toEqual(report)
        advancePolls(ns, 2, 2)
        expect(apiRequest).toHaveBeenCalledTimes(4)
        expect(apiRequest.mock.calls[2][2]).not.toHaveProperty("redirect")
        expect(apiRequest.mock.calls[3][2]).not.toHaveProperty("redirect")
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("an answer on the same step keeps polling", () => {
        const { apiRequest, onLeft } = start(keyed)
        vi.advanceTimersByTime(3000 * 3)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("a different action_id in the answer to the report calls onLeftRedirect once", () => {
        const { apiRequest, onLeft } = start(keyed)
        reply(apiRequest, redirectAnswer({ action_id: "act_2" }))
        vi.advanceTimersByTime(3000)
        expect(onLeft).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })

      it("an api error answer to the report counts as an answer", () => {
        const { ns, apiRequest, onLeft } = start(keyed)
        reply(apiRequest, { success: false, error_type: "x", message: "bad" }, { status: 400 })
        advancePolls(ns, 1)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })

      it("a validation error answer to the report counts as an answer", () => {
        const { ns, apiRequest, onLeft } = start(keyed)
        reply(apiRequest, { success: false, error_type: "request.validation.error", message: "bad", invalid_fields: [] }, { status: 400 })
        advancePolls(ns, 1)
        expect(onLeft).toHaveBeenCalledTimes(1)
      })

      it("checkRedirectOnce never sends the report", () => {
        const { ns, apiRequest } = setup({}, redirectAnswer({ action_id: "act_1" }))
        apiRequest.mockClear()
        ns.APIImpl.checkRedirectOnce(keyed, { onLeft: vi.fn(), onUnchanged: vi.fn() })
        expect(apiRequest).toHaveBeenCalledTimes(1)
        expect(apiRequest.mock.calls[0][2]).not.toHaveProperty("redirect")
      })

      it("report builders", () => {
        const { ns } = setup()
        expect(ns.buildRedirectSuccessReport("app")).toEqual(report)
        const keys = ["a", "b"]
        const failure = ns.buildRedirectFailureReport(keys)
        expect(failure).toEqual({ success: false, failure_reason: "error", failed_link_keys: ["a", "b"] })
        expect(failure.failed_link_keys).not.toBe(keys)
        keys.push("c")
        expect(failure.failed_link_keys).toEqual(["a", "b"])
      })
    })

    describe("checkRedirectOnce", () => {
      function check(
        baseline: { actionId?: string, redirectUrl: string, redirectKey?: string, redirectType?: string | null } = { actionId: "act_1", redirectUrl: url },
        answer: Response = redirectAnswer({ action_id: "act_1" }),
      ) {
        const { ns, emit, apiRequest } = setup({}, answer)
        apiRequest.mockClear()
        const onLeft = vi.fn()
        const onUnchanged = vi.fn()
        const cancel = ns.APIImpl.checkRedirectOnce(baseline, { onLeft, onUnchanged })
        return { ns, emit, apiRequest, onLeft, onUnchanged, cancel }
      }

      it("polls at once with a POST to apm-payment", () => {
        const { apiRequest } = check()
        expect(apiRequest).toHaveBeenCalledTimes(1)
        expect(apiRequest.mock.calls[0][0]).toBe("POST")
        expect(apiRequest.mock.calls[0][1]).toBe("invoices/iv_test/apm-payment")
      })

      it("a different action_id calls onLeft only", () => {
        const { onLeft, onUnchanged } = check(undefined, redirectAnswer({ action_id: "act_2" }))
        expect(onLeft).toHaveBeenCalledTimes(1)
        expect(onUnchanged).not.toHaveBeenCalled()
      })

      it("the same action_id calls onUnchanged only", () => {
        const { apiRequest, onLeft, onUnchanged } = check()
        expect(onUnchanged).toHaveBeenCalledTimes(1)
        expect(onLeft).not.toHaveBeenCalled()
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      it("without action_id, the same REDIRECT url calls onUnchanged", () => {
        const { onLeft, onUnchanged } = check({ redirectUrl: url }, redirectAnswer())
        expect(onUnchanged).toHaveBeenCalledTimes(1)
        expect(onLeft).not.toHaveBeenCalled()
      })

      describe("with keys", () => {
        const keyed = { redirectUrl: url, redirectKey: "k1", redirectType: "web" as string | null }
        const link = (extra: Record<string, any>) => redirectAnswer({ redirect: { hint: "", url, ...extra } })

        it("a rebuilt url with the same key and type calls onUnchanged", () => {
          const { onLeft, onUnchanged } = check(keyed, link({ url: "https://other.test/rebuilt", key: "k1", type: "web" }))
          expect(onUnchanged).toHaveBeenCalledTimes(1)
          expect(onLeft).not.toHaveBeenCalled()
        })

        it("a different key calls onLeft", () => {
          const { onLeft, onUnchanged } = check(keyed, link({ key: "k2", type: "web" }))
          expect(onLeft).toHaveBeenCalledTimes(1)
          expect(onUnchanged).not.toHaveBeenCalled()
        })

        it("the same key with a different type calls onLeft", () => {
          const { onLeft } = check(keyed, link({ key: "k1", type: "deep_link" }))
          expect(onLeft).toHaveBeenCalledTimes(1)
        })

        it("an answer without key falls back to the url", () => {
          expect(check(keyed, link({})).onUnchanged).toHaveBeenCalledTimes(1)
          expect(check(keyed, link({ url: "https://other.test/x" })).onLeft).toHaveBeenCalledTimes(1)
        })
      })

      it("without action_id, SUCCESS calls onLeft and emits no success", () => {
        const { emit, onLeft, onUnchanged } = check({ redirectUrl: url }, { success: true, state: "SUCCESS" })
        expect(onLeft).toHaveBeenCalledTimes(1)
        expect(onUnchanged).not.toHaveBeenCalled()
        expect(emit).not.toHaveBeenCalled()
      })

      it("a PENDING answer calls onLeft and no pending poll fires afterwards", () => {
        const { apiRequest, onLeft, onUnchanged } = check(undefined, { success: true, state: "PENDING", action_id: "act_2" })
        expect(onLeft).toHaveBeenCalledTimes(1)
        expect(onUnchanged).not.toHaveBeenCalled()
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })

      for (const [name, fail] of [
        ["status 0", (apiRequest: any) => failWith(apiRequest, { status: 0 })],
        ["status 409", (apiRequest: any) => failWith(apiRequest, { status: 409 })],
        ["status 502", (apiRequest: any) => failWith(apiRequest, { status: 502 })],
        ["status 429", (apiRequest: any) => failWith(apiRequest, { status: 429 })],
        ["status 429 with a body", (apiRequest: any) => reply(apiRequest, {}, { status: 429 })],
        ["an empty object answer", (apiRequest: any) => reply(apiRequest, {}, { status: 200 })],
      ] as Array<[string, (apiRequest: any) => void]>) {
        it(`${name} calls onUnchanged with no retry`, () => {
          const { ns, apiRequest } = setup()
          apiRequest.mockClear()
          fail(apiRequest)
          const onLeft = vi.fn()
          const onUnchanged = vi.fn()
          ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft, onUnchanged })
          expect(onUnchanged).toHaveBeenCalledTimes(1)
          expect(onLeft).not.toHaveBeenCalled()
          vi.advanceTimersByTime(300000)
          expect(apiRequest).toHaveBeenCalledTimes(1)
        })
      }

      it("an api error answer calls onLeft", () => {
        const s = setup()
        s.apiRequest.mockClear()
        reply(s.apiRequest, { success: false, error_type: "resource.not-found", message: "nope" })
        const onLeft = vi.fn()
        const onUnchanged = vi.fn()
        s.ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft, onUnchanged })
        expect(onLeft).toHaveBeenCalledTimes(1)
        expect(onUnchanged).not.toHaveBeenCalled()
      })

      it("cancel() drops a late answer", () => {
        const s = setup()
        s.apiRequest.mockClear()
        let answer: (data: any) => void = () => {}
        s.apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
          answer = onSuccess
        })
        const onLeft = vi.fn()
        const onUnchanged = vi.fn()
        const cancel = s.ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft, onUnchanged })
        cancel()
        answer(redirectAnswer({ action_id: "act_2" }))
        expect(onLeft).not.toHaveBeenCalled()
        expect(onUnchanged).not.toHaveBeenCalled()
      })

      it("cancel() leaves a newer request alone", () => {
        const s = setup()
        s.apiRequest.mockClear()
        let answer: (data: any) => void = () => {}
        s.apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
          answer = onSuccess
        })
        const cancel = s.ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft: vi.fn(), onUnchanged: vi.fn() })
        reply(s.apiRequest, { success: true, state: "PENDING" })
        s.ns.APIImpl.getCurrentStep({})
        cancel()
        answer(redirectAnswer({ action_id: "act_2" }))
        vi.advanceTimersByTime(3000)
        expect(s.apiRequest).toHaveBeenCalledTimes(3)
      })

      it("stops a running pollRedirect chain", () => {
        const { ns, apiRequest, onLeft } = start()
        ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft: vi.fn(), onUnchanged: vi.fn() })
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        expect(onLeft).not.toHaveBeenCalled()
      })
    })

    // The visibilitychange listener is registered on the global document the first time a poll is scheduled
    const stubVisibility = () => {
      const listeners: Array<() => void> = []
      const doc = {
        visibilityState: "hidden",
        addEventListener: (_type: string, listener: () => void) => void listeners.push(listener),
        show() {
          doc.visibilityState = "visible"
          listeners.forEach(listener => listener())
        },
      }
      vi.stubGlobal("document", doc)
      return doc
    }

    describe("a PENDING answer with the baseline action_id", () => {
      const pendingSame = { success: true, state: "PENDING", action_id: "act_1" } as Response

      it("is scheduled by the chain alone, one poll per backoff step", () => {
        const { ns, apiRequest, onLeft } = start(undefined, pendingSame)
        advancePolls(ns, 1)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(2999)
        expect(apiRequest).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(2)
        expect(onLeft).not.toHaveBeenCalled()
      })

      it("starts no pending chain and ends silently at confirmation.timeout", () => {
        const { emit, apiRequest, onLeft } = start(undefined, pendingSame, { confirmation: { requiresAction: false, timeout: 10 } })
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(3)
        expect(onLeft).not.toHaveBeenCalled()
        expect(emit).not.toHaveBeenCalled()
      })

      it("checkRedirectOnce gives onUnchanged and schedules nothing", () => {
        const { ns, apiRequest } = start(undefined, pendingSame)
        apiRequest.mockClear()
        const onLeft = vi.fn()
        const onUnchanged = vi.fn()
        ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft, onUnchanged })
        expect(onUnchanged).toHaveBeenCalledTimes(1)
        expect(onLeft).not.toHaveBeenCalled()
        vi.advanceTimersByTime(300000)
        expect(apiRequest).toHaveBeenCalledTimes(1)
      })
    })

    it("stop() after a newer non-chain request started keeps that request's pending continuation", () => {
      const { ns, apiRequest, stop } = start()
      let answer: (data: any) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      vi.advanceTimersByTime(3000)
      // the reload starts while the chain's request is in flight
      ns.APIImpl.getCurrentStep({})
      stop()
      answer({ success: true, state: "PENDING" })
      reply(apiRequest, { success: true, state: "PENDING" })
      vi.advanceTimersByTime(3000)
      expect(apiRequest).toHaveBeenCalledTimes(3)
    })

    it("a chain stopped before its first poll leaves the in-flight request of another flow alone", () => {
      const { ns, apiRequest } = setup()
      apiRequest.mockClear()
      let answer: (data: any) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      // e.g. the step reload, still in flight when the chain starts
      ns.APIImpl.getCurrentStep({})
      const stop = ns.APIImpl.pollRedirect({ actionId: "act_1", redirectUrl: url }, vi.fn())
      stop()
      reply(apiRequest, { success: true, state: "PENDING" })
      answer({ success: true, state: "PENDING" })
      vi.advanceTimersByTime(3000)
      expect(apiRequest).toHaveBeenCalledTimes(2)
    })

    it("a visibility change during the last check does not make the next pollRedirect poll at once", () => {
      const doc = stubVisibility()
      const { ns, apiRequest } = start()
      let answer: (data: any) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      const onUnchanged = vi.fn()
      ns.APIImpl.checkRedirectOnce({ actionId: "act_1", redirectUrl: url }, { onLeft: vi.fn(), onUnchanged })
      doc.show()
      answer(redirectAnswer({ action_id: "act_1" }))
      expect(onUnchanged).toHaveBeenCalledTimes(1)
      apiRequest.mockClear()
      reply(apiRequest, redirectAnswer({ action_id: "act_1" }))
      ns.APIImpl.pollRedirect({ actionId: "act_1", redirectUrl: url }, vi.fn())
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(0)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(1)
    })

    it("a visibility change during an in-flight redirect poll runs the next poll at once, then waits 3000ms", () => {
      const doc = stubVisibility()
      const { apiRequest } = start()
      let answer: (data: any) => void = () => {}
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => {
        answer = onSuccess
      })
      vi.advanceTimersByTime(3000)
      expect(apiRequest).toHaveBeenCalledTimes(1)
      doc.show()
      answer(redirectAnswer({ action_id: "act_1" }))
      reply(apiRequest, redirectAnswer({ action_id: "act_1" }))
      vi.advanceTimersByTime(0)
      expect(apiRequest).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(3)
    })

    it("runs the scheduled poll at once when the page becomes visible and restarts the backoff", () => {
      const doc = stubVisibility()
      const { ns, apiRequest } = start()
      advancePolls(ns, 9)
      expect(apiRequest).toHaveBeenCalledTimes(9)

      doc.show()
      expect(apiRequest).toHaveBeenCalledTimes(10)
      vi.advanceTimersByTime(2999)
      expect(apiRequest).toHaveBeenCalledTimes(10)
      vi.advanceTimersByTime(1)
      expect(apiRequest).toHaveBeenCalledTimes(11)
    })

    it("does not poll when the page becomes visible after stop", () => {
      const doc = stubVisibility()
      const { apiRequest, stop } = start()
      stop()
      doc.show()
      expect(apiRequest).toHaveBeenCalledTimes(0)
    })

    describe("backoff of the next request chain", () => {
      it("initialise starts at 3000ms again", () => {
        const { ns, apiRequest } = start()
        advancePolls(ns, 12)
        expect(apiRequest).toHaveBeenCalledTimes(12)

        apiRequest.mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
        ns.APIImpl.initialise({})
        expect(apiRequest).toHaveBeenCalledTimes(13)
        vi.advanceTimersByTime(2999)
        expect(apiRequest).toHaveBeenCalledTimes(13)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(14)
      })

      it("sendFormData starts at 3000ms again", () => {
        const { ns, apiRequest } = start()
        advancePolls(ns, 12)
        expect(apiRequest).toHaveBeenCalledTimes(12)

        apiRequest.mockImplementationOnce((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))
        ns.APIImpl.sendFormData({ field: "value" })({})
        expect(apiRequest).toHaveBeenCalledTimes(13)
        vi.advanceTimersByTime(2999)
        expect(apiRequest).toHaveBeenCalledTimes(13)
        vi.advanceTimersByTime(1)
        expect(apiRequest).toHaveBeenCalledTimes(14)
      })
    })

    it("keeps action_id on a REDIRECT config", () => {
      const { ns } = setup({}, redirectAnswer({ action_id: "act_1" }))
      const onSuccess = vi.fn()
      ns.APIImpl.initialise({ onSuccess })
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess.mock.calls[0][0].state).toBe("REDIRECT")
      expect(onSuccess.mock.calls[0][0].action_id).toBe("act_1")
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

  describe("page load after the redirect poll", () => {
    const loadRedirect = (ns: Record<string, any>, render: any) => {
      const page = Object.create(ns.APMPageImpl.prototype)
      page.isReady = true
      ns.ContextImpl.context.page = { render }
      page.load(({ onSuccess }: any) => onSuccess({ state: "REDIRECT", redirect: { url: "https://pay.example" } }))
    }

    it("passes reloadedByRedirectPoll to the redirect view only on the load after a mark", () => {
      const { ns } = setup()
      const render = vi.fn()
      ns.APIImpl.markReloadAfterRedirectPoll()
      loadRedirect(ns, render)
      loadRedirect(ns, render)
      expect(render.mock.calls[0][0]).toBe(ns.APMViewRedirect)
      expect(render.mock.calls[0][1].reloadedByRedirectPoll).toBe(true)
      expect(render.mock.calls[1][1].reloadedByRedirectPoll).toBeUndefined()
    })

    it("does not pass reloadedByRedirectPoll to a redirect answer that follows a pending answer", () => {
      const { ns } = setup()
      const render = vi.fn()
      const page = Object.create(ns.APMPageImpl.prototype)
      page.isReady = true
      ns.ContextImpl.context.page = { render }
      ns.APIImpl.markReloadAfterRedirectPoll()
      page.load(({ onSuccess }: any) => {
        onSuccess({ state: "PENDING" })
        onSuccess({ state: "REDIRECT", redirect: { url: "https://pay.example" } })
      })
      expect(render.mock.calls[0][0]).toBe(ns.APMViewPending)
      expect(render.mock.calls[1][0]).toBe(ns.APMViewRedirect)
      expect(render.mock.calls[1][1].reloadedByRedirectPoll).toBeUndefined()
    })

    it("passes reloadedByRedirectPoll to the redirect answered to a failure report", () => {
      const { ns, apiRequest } = setup()
      const unusable = {
        success: true,
        state: "NEXT_STEP_REQUIRED",
        redirect: { hint: "h", url: "javascript:x", type: "deep_link", key: "app" },
      }
      const next = {
        success: true,
        state: "NEXT_STEP_REQUIRED",
        redirect: { hint: "h", url: "https://psp.test/next", type: "web", key: "next" },
      }
      const list = [unusable, next]
      let i = 0
      apiRequest.mockImplementation((_m, _e, _d, onSuccess) => onSuccess(list[Math.min(i++, list.length - 1)]))
      const render = vi.fn()
      const page = Object.create(ns.APMPageImpl.prototype)
      page.isReady = true
      ns.ContextImpl.context.page = { render }
      apiRequest.mockClear()
      i = 0
      ns.APIImpl.markReloadAfterRedirectPoll()
      page.load(ns.APIImpl.getCurrentStep)
      expect(apiRequest).toHaveBeenCalledTimes(2)
      expect(apiRequest.mock.calls[1][2].redirect).toEqual({ success: false, failure_reason: "error", failed_link_keys: ["app"] })
      expect(render).toHaveBeenCalledTimes(1)
      expect(render.mock.calls[0][0]).toBe(ns.APMViewRedirect)
      expect(render.mock.calls[0][1].reloadedByRedirectPoll).toBe(true)
    })

    it("a load queued while the page is not ready takes the mark when it runs", () => {
      const { ns } = setup()
      const render = vi.fn()
      const page = Object.create(ns.APMPageImpl.prototype)
      page.isReady = false
      page.pendingOperations = []
      ns.ContextImpl.context.page = { render }
      ns.APIImpl.markReloadAfterRedirectPoll()
      page.load(({ onSuccess }: any) => onSuccess({ state: "REDIRECT", redirect: { url: "https://pay.example" } }))
      expect(render).not.toHaveBeenCalled()
      page.isReady = true
      page.executePendingOperations()
      expect(render.mock.calls[0][0]).toBe(ns.APMViewRedirect)
      expect(render.mock.calls[0][1].reloadedByRedirectPoll).toBe(true)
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

  // resetForNewInstance (called from the APMImpl constructor right before the context is replaced)
  // is tested directly; APMImpl itself is covered by "APMImpl.cleanUp" below.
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

    it("the reload mark is cleared by the reset", () => {
      const { ns } = setup()
      ns.APIImpl.markReloadAfterRedirectPoll()
      ns.APIImpl.resetForNewInstance()
      expect(ns.APIImpl.takeReloadAfterRedirectPoll()).toBe(false)
    })

    it("taking the reload mark clears it", () => {
      const { ns } = setup()
      ns.APIImpl.markReloadAfterRedirectPoll()
      expect(ns.APIImpl.takeReloadAfterRedirectPoll()).toBe(true)
      expect(ns.APIImpl.takeReloadAfterRedirectPoll()).toBe(false)
    })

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

describe("APMImpl.cleanUp", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    return () => vi.useRealTimers()
  })

  const options = { flow: "authorization", invoiceId: "iv_test", gatewayConfigurationId: "gway_conf_test" } as any

  const createApm = (ns: Record<string, any>, apiRequest: any, invoiceId = "iv_test") =>
    new ns.APMImpl({ apiRequest }, { reportError: vi.fn(), reportWarning: vi.fn() }, {}, { ...options, invoiceId })

  const pending = () => vi.fn((_m, _e, _d, onSuccess) => onSuccess({ success: true, state: "PENDING" }))

  it("a scheduled pending poll does not fire after cleanUp", () => {
    const ns = loadApmImpl()
    const apiRequest = pending()
    const apm = createApm(ns, apiRequest)
    const page = ns.ContextImpl.context.page
    ns.APIImpl.initialise({ onSuccess: vi.fn() })
    expect(apiRequest).toHaveBeenCalledTimes(1)
    apiRequest.mockClear()
    page.calls.length = 0

    apm.cleanUp()
    vi.advanceTimersByTime(300000)

    expect(page.calls).toEqual(["cleanUp"])
    expect(apiRequest).not.toHaveBeenCalled()
  })

  it("cleanUp of an old instance does not cancel the polling of a newer one", () => {
    const ns = loadApmImpl()
    const oldApm = createApm(ns, pending())
    const newRequest = pending()
    createApm(ns, newRequest, "iv_new")
    ns.APIImpl.initialise({ onSuccess: vi.fn() })
    expect(newRequest).toHaveBeenCalledTimes(1)
    newRequest.mockClear()

    oldApm.cleanUp()
    vi.advanceTimersByTime(10000)

    expect(newRequest).toHaveBeenCalled()
  })

  it("cleanUp of an old instance cleans its own page, not the newer widget's", () => {
    const ns = loadApmImpl()
    const oldApm = createApm(ns, pending())
    const oldPage = ns.ContextImpl.context.page
    createApm(ns, pending(), "iv_new")
    const newPage = ns.ContextImpl.context.page
    expect(newPage).not.toBe(oldPage)
    oldPage.calls.length = 0
    newPage.calls.length = 0

    oldApm.cleanUp()

    expect(oldPage.calls).toEqual(["cleanUp"])
    expect(newPage.calls).not.toContain("cleanUp")
  })
})
