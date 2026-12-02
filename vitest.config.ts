import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    reporters: ['default', 'junit'],
    outputFile: { junit: './test-results/junit.xml' },
    setupFiles: ['./src/test/setup.ts'],
    // scripts/ holds the CI gate scripts. Their tests run in the normal suite so a
    // broken gate fails the same way a broken source file does; coverage `include`
    // below stays scoped to src/** so they do not move the library's thresholds.
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'scripts/**/*.test.mjs'],
    // NOTE: `globals: true` is deliberately NOT set. Tests import { describe, it,
    // expect } from 'vitest' explicitly, so the suite never depends on ambient
    // test globals leaking into type-checking or other tooling.
    coverage: {
      provider: 'v8',
      // Scope coverage to source. Without an explicit include, v8 counts only
      // the files a test imported, so untested src files sit outside the
      // denominator and the thresholds below pass vacuously. With the include,
      // adding a src file with no test correctly drags coverage down.
      include: ['src/**'],
      reporter: ['text', 'html', 'json-summary'],
      // Vitest skips the coverage reporters when a test fails. CI uploads the summary
      // with `if: always()` to keep measurements from failed runs, so write it anyway.
      reportOnFailure: true,
      // Calibrated below the measured All-files 97.31/93.63/100/98.59 baseline
      // (statements/branches/functions/lines, 2026-12-02), with at least two points of headroom.
      // Keep ALL source in the denominator when reviewing future changes.
      thresholds: {
        statements: 95,
        branches: 91,
        functions: 98,
        lines: 96,
      },
    },
  },
})
