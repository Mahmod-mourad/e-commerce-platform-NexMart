import { securityHeaders, contentSecurityPolicy } from "../../security-headers"

const get = (headers: { key: string; value: string }[], key: string) => headers.find((h) => h.key === key)?.value

describe("security headers (production)", () => {
  const headers = securityHeaders({ isDev: false })

  it("sets the standard hardening headers", () => {
    expect(get(headers, "X-Frame-Options")).toBe("DENY")
    expect(get(headers, "X-Content-Type-Options")).toBe("nosniff")
    expect(get(headers, "Referrer-Policy")).toBe("strict-origin-when-cross-origin")
    expect(get(headers, "Strict-Transport-Security")).toMatch(/max-age=\d{8,}/)
    expect(get(headers, "Permissions-Policy")).toMatch(/camera=\(\)/)
  })

  it("has a CSP that forbids framing, plugins and foreign base/form targets", () => {
    const csp = get(headers, "Content-Security-Policy")!

    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("form-action 'self'")
    expect(csp).toContain("upgrade-insecure-requests")
  })

  it("lets Stripe.js load and talk to Stripe, and nothing else third-party for scripts", () => {
    const csp = contentSecurityPolicy({ isDev: false })
    const script = csp.split("; ").find((d) => d.startsWith("script-src"))!

    expect(script).toContain("https://js.stripe.com")
    expect(script).not.toContain("'unsafe-eval'")
    expect(script.split(" ").filter((t) => t.startsWith("https://") && !t.includes("stripe.com"))).toEqual([])
    expect(csp).toContain("connect-src 'self' https://api.stripe.com")
    expect(csp).toContain("frame-src https://js.stripe.com")
  })

  it("allows the image hosts the catalogue uses", () => {
    const csp = contentSecurityPolicy({ isDev: false })

    expect(csp).toContain("https://images.unsplash.com")
    expect(csp).toContain("https://res.cloudinary.com")
  })
})

describe("security headers (development)", () => {
  const headers = securityHeaders({ isDev: true })

  it("permits eval and websockets for hot reload, and omits HSTS", () => {
    expect(get(headers, "Content-Security-Policy")).toContain("'unsafe-eval'")
    expect(get(headers, "Content-Security-Policy")).toContain("ws:")
    expect(get(headers, "Strict-Transport-Security")).toBeUndefined()
  })
})
