// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { formatFileCoverage } from './assert-file-coverage.mjs'

const entry = { statements: { pct: 91.8 }, branches: { pct: 81.3, covered: 109, total: 134 } }

describe('per-file coverage report', () => {
  it.each([
    ['posix key', '/work/repo/src/useAtdlFormState.ts'],
    ['windows key', 'D:\\work\\repo\\src\\useAtdlFormState.ts'],
  ])('finds the file under a %s', (_label, key) => {
    expect(formatFileCoverage({ total: {}, [key]: entry }, 'src/useAtdlFormState.ts')).toBe(
      'src/useAtdlFormState.ts: statements 91.8%, branches 81.3% (109/134)',
    )
  })

  it('does not match a file that only shares a suffix', () => {
    expect(() =>
      formatFileCoverage(
        { '/work/repo/src/otheruseAtdlFormState.ts': entry },
        'src/useAtdlFormState.ts',
      ),
    ).toThrow(/missing from the coverage summary/)
  })
})
