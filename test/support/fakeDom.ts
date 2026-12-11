/**
 * A minimal DOM, just enough for the Dynamic Checkout payment method buttons to build their
 * elements and for tests to dispatch events on them. Selectors are limited to a single class name.
 */

export interface FakeDomEvent {
  type: string
  target?: FakeDomElement
}

export class FakeDomElement {
  tagName: string
  attributes: Record<string, string> = {}
  style: Record<string, unknown> = {}
  children: FakeDomElement[] = []
  parentNode: FakeDomElement | null = null
  textContent = ""
  innerHTML = ""
  checked = false
  disabled = false
  offsetHeight = 0
  private listeners: Record<string, ((event: FakeDomEvent) => void)[]> = {}
  private classes = new Set<string>()

  classList = {
    add: (className: string) => this.classes.add(className),
    remove: (className: string) => this.classes.delete(className),
    contains: (className: string) => this.classes.has(className),
  }

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  get firstChild() {
    return this.children[0] || null
  }

  setAttribute(name: string, value: string) {
    this.attributes[name] = value
  }

  getAttribute(name: string) {
    return name in this.attributes ? this.attributes[name] : null
  }

  append(...nodes: FakeDomElement[]) {
    nodes.forEach(node => this.appendChild(node))
  }

  appendChild(node: FakeDomElement) {
    node.parentNode = this
    this.children.push(node)
    return node
  }

  removeChild(node: FakeDomElement) {
    this.children = this.children.filter(child => child !== node)
    node.parentNode = null
    return node
  }

  addEventListener(type: string, listener: (event: FakeDomEvent) => void, capture = false) {
    const key = capture ? `${type}:capture` : type
    ;(this.listeners[key] = this.listeners[key] || []).push(listener)
  }

  // Like the native events the components listen to: capture listeners from the root down to the
  // target, then the target's own listeners, then bubbling back up to the root
  dispatchEvent(event: FakeDomEvent) {
    event.target = event.target || this

    const ancestors: FakeDomElement[] = []
    for (let node = this.parentNode; node; node = node.parentNode) {
      ancestors.push(node)
    }

    const run = (node: FakeDomElement, key: string) =>
      (node.listeners[key] || []).forEach(listener => listener(event))

    ancestors
      .slice()
      .reverse()
      .forEach(node => run(node, `${event.type}:capture`))
    run(this, `${event.type}:capture`)
    run(this, event.type)
    ancestors.forEach(node => run(node, event.type))

    return true
  }

  querySelector(selector: string): FakeDomElement | null {
    const className = selector.replace(/^\./, "")

    for (const child of this.children) {
      if (child.classList.contains(className)) {
        return child
      }

      const match = child.querySelector(selector)

      if (match) {
        return match
      }
    }

    return null
  }
}

export function createFakeDocument() {
  return {
    createElement: (tagName: string) => new FakeDomElement(tagName),
    getElementById: () => null,
    querySelector: () => null,
  }
}
