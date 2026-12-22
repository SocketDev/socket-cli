import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'

import { optimize, querySelectorAll } from 'svgo/browser'
import { expect, it } from 'vitest'

it('keeps Cheerio selectors working with the DOM utilities used by cdxgen', () => {
  const cdxgenRequire = createRequire(
    realpathSync(
      new URL(
        '../../../node_modules/@cyclonedx/cdxgen/package.json',
        import.meta.url,
      ),
    ),
  )
  const { load } = cdxgenRequire('cheerio') as {
    load: (html: string) => (selector: string) => { text: () => string }
  }
  const select = load('<main><p class="label">Socket</p><p>CLI</p></main>')

  expect(select('main > p.label').text()).toBe('Socket')
})

it('runs SVG selectors and CSS processing against the patched packages', () => {
  // The published browser bundle includes its own old copy of domutils.
  expect(import.meta.resolve('svgo/browser')).toMatch(/\/lib\/svgo\.js$/u)
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><style>#panel{fill:red}</style><rect id="panel" width="2" height="2"/></svg>'
  const result = optimize(source, {
    plugins: [
      'inlineStyles',
      'minifyStyles',
      {
        name: 'remove-test-id',
        fn(root) {
          const [panel] = querySelectorAll(root, 'svg > rect#panel')
          if (panel) {
            delete panel.attributes.id
          }
        },
      },
    ],
  })

  expect(result.data).toContain('<rect width="2" height="2" style="fill:red"/>')
  expect(result.data).not.toContain('panel')
})
