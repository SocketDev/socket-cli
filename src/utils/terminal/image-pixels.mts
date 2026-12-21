import { shortcutFeedback } from './help/shortcuts.mts'

export type Pixels = { data: Uint8Array; width: number; height: number }

export function resizePixels(
  image: Pixels,
  width: number,
  height: number,
): Pixels {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const px = Math.floor(((x + 0.5) * image.width) / width)
      const py = Math.floor(((y + 0.5) * image.height) / height)
      const offset = (py * image.width + px) * 4
      data.set(image.data.subarray(offset, offset + 4), (y * width + x) * 4)
    }
  }
  return { data, width, height }
}

export const previewZoom = { min: 25, max: 100, step: 25 } as const

export function changePreviewZoom(zoom: number, direction: number) {
  return Math.max(
    previewZoom.min,
    Math.min(previewZoom.max, zoom + direction * previewZoom.step),
  )
}

// A blocked step briefly outlines the control without redrawing the image.
export function zoomLimitFeedback(show: (key: string) => void) {
  const feedback = shortcutFeedback(show, 200)
  return {
    ...feedback,
    press(direction: number) {
      feedback.press(direction > 0 ? 'plus' : 'minus')
    },
  }
}

export function previewSize(width: number, height: number, zoom: number) {
  return `${width} × ${height} px · ${zoom}% fit`
}
