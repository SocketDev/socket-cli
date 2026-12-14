export const pixelUnit =
  '<svg class="pixel-unit" role="img" aria-label="pixels"><title>px</title><use href="#pixel-unit"/></svg>'

// Use the same 210px reference canvas as the dimension guides, independent of zoom.
export function guidePixels(length, scale = 1) {
  return (length * scale * (210 / 132)).toFixed(2)
}

// Keep the visible readout and the value announced by screen readers in sync.
export function showSliderValue(input, output, text = input.value + '%') {
  output.value = text
  input.setAttribute('aria-valuetext', text)
}

// Keep the SVG in place while dragging the slider.
export function showPixelValue(input, output, pixels) {
  if (!output.firstElementChild) {
    output.innerHTML = '<span></span>' + pixelUnit
  }
  output.firstElementChild.textContent = pixels
  input.setAttribute('aria-valuetext', pixels + ' pixels')
}
