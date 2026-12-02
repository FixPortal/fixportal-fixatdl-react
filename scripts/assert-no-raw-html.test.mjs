import { resolve } from 'node:path'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'

const message = 'Do not use dangerouslySetInnerHTML. Render untrusted content as React children.'
const hostile =
  "export function HtmlProbe() { return <div dangerouslySetInnerHTML={{ __html: '<img src=x onerror=alert(1)>' }} /> }"
const safe = "export function HtmlProbe() { return <div>{'<img src=x onerror=alert(1)>'}</div> }"

// One ESLint instance lints both probes against the repository's real config, so the cold
// config load is paid once instead of once per spawned CLI process. The single generous
// ceiling below is a hang guard, not a performance assertion.
let hostileReport
let safeReport

async function lint(eslint, source) {
  const reports = await eslint.lintText(source, {
    filePath: resolve('src/controls/LabelControl.tsx'),
  })
  expect(reports).toHaveLength(1)
  expect(reports[0].fatalErrorCount).toBe(0)
  expect(reports[0].messages.every((item) => item.ruleId !== null)).toBe(true)
  return reports[0]
}

describe('actual production JSX lint boundary', () => {
  beforeAll(async () => {
    const eslint = new ESLint({ cwd: resolve('.') })
    hostileReport = await lint(eslint, hostile)
    safeReport = await lint(eslint, safe)
  }, 120_000)

  it('rejects raw HTML through the exact preventative selector diagnostic', () => {
    expect(hostileReport.messages).toContainEqual(
      expect.objectContaining({ ruleId: 'no-restricted-syntax', severity: 2, message }),
    )
    expect(hostileReport.messages.filter((item) => item.message === message)).toHaveLength(1)
    expect(hostileReport.errorCount).toBeGreaterThan(0)
  })

  it('accepts the same hostile string rendered as React children', () => {
    expect(safeReport.messages).not.toContainEqual(expect.objectContaining({ message }))
    expect(safeReport.errorCount).toBe(0)
  })
})
