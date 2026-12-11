import { expect, it } from 'vitest'

import {
  deleteInlineImage,
  directImage,
  localImage,
} from '../../../../../../src/utils/terminal/kitty/commands.mts'

it('sends the parameters once and ends on the last nonempty chunk', () => {
  const start = '\x1b_Ga=t,i=7,'
  const chunk = 'a'.repeat(4096)
  expect(directImage(start, chunk)).toBe(start + 'q=2,m=0;' + chunk + '\x1b\\')
  expect(directImage(start, chunk + 'YQ==')).toBe(
    start + 'q=2,m=1;' + chunk + '\x1b\\\x1b_Gq=2,m=0;YQ==\x1b\\',
  )
})

it('requests a reply and passes only the encoded path', () => {
  const file = '/tmp/a b/♥.png'
  expect(localImage(7, file, 't')).toBe(
    '\x1b_Ga=t,f=100,t=t,i=7,q=0;' +
      Buffer.from(file).toString('base64') +
      '\x1b\\',
  )
})

it('keeps the image on resize and frees it on exit', () => {
  expect(deleteInlineImage(7, false)).toBe('\x1b_Ga=d,d=i,i=7,q=2;\x1b\\')
  expect(deleteInlineImage(7, true)).toBe('\x1b_Ga=d,d=I,i=7,q=2;\x1b\\')
})

it('suppresses replies when the foreground command owns stdin', () => {
  expect(localImage(7, '/socket', 's', true)).toBe(
    '\x1b_Ga=t,f=100,t=s,i=7,q=2;L3NvY2tldA==\x1b\\',
  )
})
