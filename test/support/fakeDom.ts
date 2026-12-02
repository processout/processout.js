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

  addEventListener(type: string, listener: (event: FakeDomEvent) => void) {
    ;(this.listeners[type] = this.listeners[type] || []).push(listener)
  }

  // Bubbles up to the root, like the native events the components listen to
  dispatchEvent(event: FakeDomEvent) {
    event.target = event.target || this
    ;(this.listeners[event.type] || []).forEach(listener => listener(event))

    if (this.parentNode) {
      this.parentNode.dispatchEvent(event)
    }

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
