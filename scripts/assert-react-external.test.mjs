// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { withGuardFixture } from './guardFixture.test-utils.mjs'

const guard = new URL('./assert-react-external.mjs', import.meta.url)
const externals = ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime']
// Literal consumer contract, deliberately independent of the guard's own lists.
const validBundle = 'import{createContext as e}from"react";import{jsx as t}from"react/jsx-runtime";'

function config(list) {
  const entries = list.map((name) => `'${name}'`).join(', ')
  return `export default { build: { rolldownOptions: { external: [${entries}] } } }\n`
}

function runExternal({ bundle = validBundle, viteConfig = config(externals) } = {}) {
  return withGuardFixture(guard, ({ write, run }) => {
    write('dist/index.js', bundle)
    write('vite.config.ts', viteConfig)
    return run()
  })
}

describe('actual React externalisation guard', () => {
  it('accepts a bundle and config that keep React external', () => {
    const result = runExternal()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('OK dist/index.js keeps React external')
  })

  it.each([
    [
      'react/jsx-runtime is missing',
      'import{createContext as e}from"react";',
      /no import specifier "react\/jsx-runtime"/,
    ],
    ['react is missing', 'import{jsx as t}from"react/jsx-runtime";', /no import specifier "react"/],
    [
      'an unexpected react-dom subpath is imported',
      `${validBundle}import{createRoot as r}from"react-dom/client";`,
      /unexpected React import specifier "react-dom\/client"/,
    ],
  ])('rejects a bundle where %s', (_label, bundle, message) => {
    const result = runExternal({ bundle })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(message)
  })

  it('rejects a config that drops react/jsx-runtime from the external list', () => {
    const result = runExternal({
      viteConfig: config(externals.filter((name) => name !== 'react/jsx-runtime')),
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/no longer lists "react\/jsx-runtime"/)
  })

  it('rejects a config with no external array', () => {
    const result = runExternal({ viteConfig: 'export default {}\n' })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/has no rolldownOptions.external array/)
  })
})
