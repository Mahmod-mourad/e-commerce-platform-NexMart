import type { Config } from "jest"
import nextJest from "next/jest.js"

const createJestConfig = nextJest({ dir: "./" })

const config: Config = {
  testEnvironment: "node",
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
  },
}

// next/jest always prepends "/node_modules/" to transformIgnorePatterns, so the
// override has to be applied to the resolved config. jose 6 ships ESM only and
// must go through the transformer to be required from a test.
export default async () => {
  const resolved = await createJestConfig(config)()
  return {
    ...resolved,
    transformIgnorePatterns: ["/node_modules/(?!(jose)/)", "^.+\\.module\\.(css|sass|scss)$"],
  }
}
