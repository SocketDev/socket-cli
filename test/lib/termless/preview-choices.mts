/// <reference lib="dom" />
/* global DOMParser, getComputedStyle */
import { readFile } from 'node:fs/promises'

import { expect } from 'vitest'

import type { Locator, Page } from 'playwright'

async function box(element: Locator) {
  return (await element.boundingBox())!
}

export async function checkMintFocus(target: Locator) {
  const outline = await target.evaluate(element => {
    const style = getComputedStyle(element)
    return [
      style.outlineColor,
      style.outlineStyle,
      style.outlineWidth,
      style.outlineOffset,
    ]
  })
  expect(outline).toEqual(['rgb(146, 219, 210)', 'solid', '1px', '-1px'])
}

// Compare rendered bounds in line heights so both terminal sizes and both
// themes keep room around the action, even when the hint wraps.
export async function checkStartChoice(choice: Locator, name: string) {
  const pane = choice.locator('..')
  const group = pane.locator('..')
  const button = pane.getByRole('button', { name, exact: true })
  const other = group.getByRole('radio', { checked: false }).locator('..')
  const [card, idle, label, detail, action, bounds] = await Promise.all([
    box(pane),
    box(other),
    box(choice.locator('.preview-choice-label')),
    box(choice.locator('.preview-choice-detail')),
    box(button),
    box(group),
  ])
  expect(await choice.getAttribute('aria-checked')).toBe('true')
  expect(await other.getByRole('button').count()).toBe(0)
  expect(card.width).toBeCloseTo(bounds.width, 0)
  expect(idle.width).toBeCloseTo(card.width, 0)
  expect(card.height).toBeGreaterThan(idle.height + action.height)
  expect(idle.height).toBeGreaterThan(3 * label.height)
  expect(action.height).toBeGreaterThan(1.75 * label.height)
  expect(label.x).toBeLessThan(card.x + card.width / 4)
  expect(detail.x).toBeCloseTo(label.x, 0)
  expect(action.x + action.width / 2).toBeCloseTo(label.x + label.width / 2, 0)
  expect(action.y - detail.y - detail.height).toBeGreaterThan(label.height / 2)
  const above = label.y - card.y
  const below = card.y + card.height - action.y - action.height
  expect(above).toBeGreaterThan(label.height / 2)
  expect(Math.abs(above - below)).toBeLessThan(3)
  return card.height
}

export async function capturedRows(page: Page, name: string) {
  const svg = await readFile(
    new URL('../../snapshots/termless/' + name + '.svg', import.meta.url),
    'utf8',
  )
  return await page.evaluate(source => {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
    return [...doc.querySelectorAll('text')].map(row =>
      [...row.querySelectorAll('tspan')]
        .map(span => span.textContent)
        .join('')
        .trimEnd(),
    )
  }, svg)
}
