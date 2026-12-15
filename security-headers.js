/**
 * Security headers applied to every response (see headers() in next.config.mjs).
 * CommonJS so both next.config.mjs and the Jest tests can load it.
 *
 * CSP limitation, stated plainly: script-src has to allow 'unsafe-inline' because
 * Next.js emits inline bootstrap/hydration scripts and a nonce-based policy would
 * need per-request nonces (middleware plus fully dynamic rendering). The policy
 * still blocks third-party script origins other than Stripe, framing, plugins,
 * base-tag and form-target hijacking, and mixed content.
 */

const STRIPE_SCRIPT = ["https://js.stripe.com", "https://*.js.stripe.com"]
const STRIPE_FRAME = ["https://js.stripe.com", "https://*.js.stripe.com", "https://hooks.stripe.com"]
const STRIPE_CONNECT = ["https://api.stripe.com"]
const IMAGE_HOSTS = ["https://images.unsplash.com", "https://res.cloudinary.com", "https://*.stripe.com"]

function contentSecurityPolicy({ isDev }) {
  const directives = {
    "default-src": ["'self'"],
    // React Refresh needs eval in development only.
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : []), ...STRIPE_SCRIPT],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...IMAGE_HOSTS],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...STRIPE_CONNECT, ...(isDev ? ["ws:", "wss:"] : [])],
    "frame-src": STRIPE_FRAME,
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    ...(isDev ? {} : { "upgrade-insecure-requests": [] }),
  }

  return Object.entries(directives)
    .map(([name, values]) => [name, ...values].join(" "))
    .join("; ")
}

function securityHeaders({ isDev = false } = {}) {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ isDev }) },
    // Two years; preload is left off on purpose, it is a commitment for the whole domain.
    ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")',
    },
  ]
}

module.exports = { securityHeaders, contentSecurityPolicy }
