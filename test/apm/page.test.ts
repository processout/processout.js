import { describe, expect, it } from "vitest"
import { loadApmPage } from "../support/loadNamespace"

function setup() {
  const { namespace: ns, mounted } = loadApmPage()
  const page = new ns.APMPageImpl({ appendChild() {}, firstChild: null })
  ns.ContextImpl.instance.initialise({
    page,
    confirmation: { requiresAction: false, timeout: 900 },
  })
  // Each call answers with the next state, like successive responses of the current step request.
  const answer = (state: string) => {
    page.load(({ onSuccess }: any) => onSuccess({ state, elements: [] }))
  }
  return { ns, page, mounted, answer }
}

describe("APMPageImpl.load pending rendering", () => {
  it("mounts the pending view on first entry from another view", () => {
    const { page, mounted, answer } = setup()
    answer("NEXT_STEP_REQUIRED")
    answer("PENDING")
    expect(mounted).toEqual(["mount:APMViewNextSteps", "unmount:APMViewNextSteps", "mount:APMViewPending"])
  })

  it("mounts the pending view once when entering from a redirect", () => {
    const { mounted, answer } = setup()
    answer("REDIRECT")
    answer("PENDING")
    expect(mounted.filter(entry => entry === "mount:APMViewPending")).toHaveLength(1)
  })

  it("does not re-mount the pending view on a PENDING background poll", () => {
    const { page, mounted, answer } = setup()
    answer("PENDING")
    const view = page.currentView
    answer("PENDING")
    expect(page.currentView).toBe(view)
    expect(mounted).toEqual(["mount:APMViewPending"])
  })

  it("does not re-mount the pending view on PENDING to AUTHORIZATION_PENDING", () => {
    const { page, mounted, answer } = setup()
    answer("PENDING")
    const view = page.currentView
    answer("AUTHORIZATION_PENDING")
    expect(page.currentView).toBe(view)
    expect(mounted).toEqual(["mount:APMViewPending"])
  })

  it("mounts the pending view again after back to payment from the cancel view", () => {
    const { ns, page, mounted, answer } = setup()
    answer("PENDING")
    const first = page.currentView
    page.render(ns.APMViewCancelRequest)
    answer("PENDING")
    expect(mounted).toEqual([
      "mount:APMViewPending",
      "unmount:APMViewPending",
      "mount:APMViewCancelRequest",
      "unmount:APMViewCancelRequest",
      "mount:APMViewPending",
    ])
    expect(page.currentView).toBeInstanceOf(ns.APMViewPending)
    expect(page.currentView).not.toBe(first)
  })
})
