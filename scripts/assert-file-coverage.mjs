// Prints one file's statement and branch coverage from coverage/coverage-summary.json and, in CI,
// appends it to the job summary. Reporting only: the thresholds in vitest.config.ts stay the gate.
import { appendFileSync, readFileSync } from 'node:fs'

export function formatFileCoverage(summary, file) {
  const wanted = file.replaceAll('\\', '/')
  const entry = Object.entries(summary).find(([key]) =>
    key.replaceAll('\\', '/').endsWith(`/${wanted}`),
  )
  if (!entry) throw new Error(`${file} is missing from the coverage summary`)
  const { statements, branches } = entry[1]
  return `${file}: statements ${statements.pct}%, branches ${branches.pct}% (${branches.covered}/${branches.total})`
}

if (process.argv[1]?.endsWith('assert-file-coverage.mjs')) {
  const file = process.argv[2]
  if (!file) throw new Error('Usage: node scripts/assert-file-coverage.mjs <src/file.ts>')
  const summary = JSON.parse(readFileSync('coverage/coverage-summary.json', 'utf8'))
  const line = formatFileCoverage(summary, file)
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`)
}
