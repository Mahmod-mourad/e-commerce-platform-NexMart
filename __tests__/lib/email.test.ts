import { readFileSync } from "fs"
import { join } from "path"

// jest.mock is hoisted to the top of the file, above any const declaration, so
// the factory has to create the mock itself rather than close over an outer one.
jest.mock("nodemailer", () => {
  const sendMail = jest.fn().mockResolvedValue({ messageId: "test-id" })

  return {
    __esModule: true,
    sendMail,
    default: {
      createTestAccount: jest.fn().mockResolvedValue({
        user: "test@ethereal.email",
        pass: "test-password",
      }),
      createTransport: jest.fn().mockReturnValue({ sendMail }),
      getTestMessageUrl: jest.fn().mockReturnValue("http://test-preview-url"),
    },
    createTestAccount: jest.fn().mockResolvedValue({
      user: "test@ethereal.email",
      pass: "test-password",
    }),
    createTransport: jest.fn().mockReturnValue({ sendMail }),
    getTestMessageUrl: jest.fn().mockReturnValue("http://test-preview-url"),
  }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { sendMail: mockSendMail } = jest.requireMock("nodemailer")

import { sendOrderConfirmation } from "@/lib/email"

const mockOrder = {
  id: "order-1",
  paymentMethod: "credit_card",
  total: 99.99,
  createdAt: new Date("2024-01-01"),
  user: {
    name: "Test User",
    email: "user@example.com",
  },
  items: [
    {
      product: { name: "Test Product" },
      quantity: 2,
      price: 49.99,
    },
  ],
  shippingDetails: {
    fullName: "Test User",
    address: "123 Test St",
    city: "Test City",
    state: "Test State",
    zipCode: "12345",
    country: "Test Country",
    phone: "123-456-7890",
  },
}

describe("sendOrderConfirmation", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.ADMIN_EMAIL = "admin@test.com"
  })

  it("uses ADMIN_EMAIL from process.env as recipient", async () => {
    await sendOrderConfirmation(mockOrder)

    expect(mockSendMail).toHaveBeenCalledTimes(1)
    const callArgs = mockSendMail.mock.calls[0][0]
    expect(callArgs.to).toBe("admin@test.com")
  })

  it("states the payment method rather than repeating the order id", async () => {
    await sendOrderConfirmation({ ...mockOrder, paymentMethod: "cash_on_delivery" })

    const html: string = mockSendMail.mock.calls[0][0].html
    expect(html).toContain("<strong>Payment Method:</strong> Cash on delivery")
    expect(html).not.toContain("<strong>Payment Method:</strong> order-1")
  })

  it("does not write to console.log", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {})

    await sendOrderConfirmation(mockOrder)

    expect(log).not.toHaveBeenCalled()
    log.mockRestore()
  })

  it("sends a copy to the customer email", async () => {
    await sendOrderConfirmation(mockOrder)

    const callArgs = mockSendMail.mock.calls[0][0]
    expect(callArgs.cc).toBe("user@example.com")
  })
})

describe("lib/email.ts source", () => {
  it("does not contain hardcoded email address", () => {
    const content = readFileSync(join(process.cwd(), "lib/email.ts"), "utf-8")
    expect(content).not.toContain("mm203197@gmail.com")
  })

  it("uses process.env.ADMIN_EMAIL for the recipient", () => {
    const content = readFileSync(join(process.cwd(), "lib/email.ts"), "utf-8")
    expect(content).toContain("process.env.ADMIN_EMAIL")
  })
})
