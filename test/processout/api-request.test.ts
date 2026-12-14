import { describe, expect, it, vi } from "vitest"
import { loadProcessOut } from "../support/loadNamespace"

class FakeXHR {
  static instances: FakeXHR[] = []
  method = ""
  url = ""
  headers: Record<string, string> = {}
  sent: unknown
  timeout = 0
  onload: unknown
  onerror: unknown
  ontimeout: unknown
  constructor() {
    FakeXHR.instances.push(this)
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  send(body: unknown) {
    this.sent = body
  }
}

function post(scriptVersion?: string) {
  FakeXHR.instances = []
  const ns = loadProcessOut({}, FakeXHR, scriptVersion)
  // Skip the constructor (it wires the DOM); apiRequest only reads these fields
  const client = Object.create(ns.ProcessOut.prototype)
  Object.assign(client, { projectID: "proj_test", host: "processout.test", apiVersion: "1.4.0.0" })
  client.apiRequest("POST", "invoices/iv_test/apm-payment", { a: 1 }, vi.fn(), vi.fn())
  expect(FakeXHR.instances).toHaveLength(1)
  return FakeXHR.instances[0]
}

describe("ProcessOut.apiRequest version header", () => {
  it("sends the header and the query param when SCRIPT_VERSION is set", () => {
    const xhr = post("1.2.3")
    expect(xhr.method).toBe("post")
    expect(xhr.headers["X-ProcessOut-JS-Version"]).toBe("1.2.3")
    expect(xhr.url).toContain("x-ProcessOut-JS-Version=1.2.3")
  })

  it("sends neither without SCRIPT_VERSION", () => {
    const xhr = post()
    expect(xhr.headers).not.toHaveProperty("X-ProcessOut-JS-Version")
    expect(xhr.url).not.toContain("ProcessOut-JS-Version")
  })
})
