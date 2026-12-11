// Kitty limits each chunk to 4096 Base64 characters. Only the first
// carries the image parameters. More chunks follow until m=0.
const imageChunkLength = 4096

export function directImage(command: string, data: string) {
  let result = ''
  for (let offset = 0; offset < data.length; offset += imageChunkLength) {
    const end = offset + imageChunkLength
    result += `${offset ? '\x1b_G' : command}q=2,m=${end < data.length ? 1 : 0};${data.slice(offset, end)}\x1b\\`
  }
  return result
}

// t=s and t=t pass a shared memory name or file path instead of pixels.
// Inline headers must stay silent (q=2) because the command owns stdin.
export function localImage(
  id: number,
  name: string,
  medium: 's' | 't',
  quiet = false,
) {
  const encoded = Buffer.from(name).toString('base64')
  return `\x1b_Ga=t,f=100,t=${medium},i=${id},q=${quiet ? 2 : 0};${encoded}\x1b\\`
}

// Lowercase i removes placements. Uppercase I also frees the image.
export function deleteInlineImage(id: number, free: boolean): string {
  return `\x1b_Ga=d,d=${free ? 'I' : 'i'},i=${id},q=2;\x1b\\`
}
