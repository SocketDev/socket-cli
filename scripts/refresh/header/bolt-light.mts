// The projected copies overlap inside one mask. They model a single sheet of
// light spreading as it leaves the whole aperture.
export const boltProjectionDepths = Array.from({ length: 11 }, (_, i) => i / 10)

interface BoltBounds {
  height: number
  width: number
  x: number
  y: number
}

export function projectBoltLight(
  { height, width, x: left, y: top }: BoltBounds,
  x: number,
) {
  const fringe = width * 0.46
  const progress = (x - left + fringe) / (width + 2 * fringe)
  if (!(progress > 0 && progress < 1)) {
    return undefined
  }
  const intensity = Math.sin(Math.PI * progress) ** 0.75
  const travel = Math.sin(Math.PI * (progress - 0.5)) * width * 1.48
  return {
    centerX: left + width / 2,
    centerY: top + height / 2,
    expansion: 0.42 + 0.32 * intensity,
    travel,
    radiusX: width * 1.08 + Math.abs(travel),
    radiusY: height * 0.91,
    opacity: 0.94 * intensity,
    left: x - width * 0.68,
    right: x + width * 0.68,
  }
}

export function boltProjectionTransform(
  {
    centerX,
    centerY,
    expansion,
    travel,
  }: NonNullable<ReturnType<typeof projectBoltLight>>,
  depth: number,
) {
  const growth = expansion * depth
  const x = travel * depth - centerX * growth
  const y = -centerY * growth
  return `translate(${x.toFixed(3)} ${y.toFixed(3)}) scale(${(1 + growth).toFixed(3)})`
}

export function boltLightGradientTransform(
  light: NonNullable<ReturnType<typeof projectBoltLight>>,
) {
  return `translate(${(light.centerX + light.travel * 0.18).toFixed(3)} ${light.centerY}) scale(${light.radiusX.toFixed(3)} ${light.radiusY})`
}

export function renderBoltLightDefinitions(
  light?: ReturnType<typeof projectBoltLight>,
) {
  const planes = boltProjectionDepths
    .map(depth => {
      const transform = light
        ? ` transform="${boltProjectionTransform(light, depth)}"`
        : ''
      return `<use href="#ref-bolt" data-depth="${depth}"${transform}/>`
    })
    .join('')
  const colorTransform = light
    ? ` gradientTransform="${boltLightGradientTransform(light)}"`
    : ''
  return `
        <radialGradient id="bolt-light-color" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1"${colorTransform}>
          <stop stop-color="#fff9e4" stop-opacity=".97"/>
          <stop offset=".36" stop-color="#ffedc6" stop-opacity=".78"/>
          <stop offset=".67" stop-color="#ffdfba" stop-opacity=".46"/>
          <stop offset=".88" stop-color="#d8c4ff" stop-opacity=".15"/>
          <stop offset="1" stop-color="#beadff" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="bolt-window-color" gradientUnits="userSpaceOnUse" x1="${light?.left ?? 0}" x2="${light?.right ?? 1}">
          <stop stop-color="#f1d2ff" stop-opacity=".43"/>
          <stop offset=".26" stop-color="#ffdfb0" stop-opacity=".70"/>
          <stop offset=".54" stop-color="#fffdf5"/>
          <stop offset=".83" stop-color="#fff2d5" stop-opacity=".66"/>
          <stop offset="1" stop-color="#e1c7ff" stop-opacity=".43"/>
        </linearGradient>
        <filter id="bolt-light-soft-edge" x="-20%" y="-25%" width="140%" height="150%">
          <feGaussianBlur stdDeviation=".77"/>
        </filter>
        <mask id="bolt-light-volume" maskUnits="userSpaceOnUse" x="-14" y="-12" width="50" height="60">
          <g id="bolt-light-sheet" fill="white" filter="url(#bolt-light-soft-edge)">${planes}</g>
        </mask>
        <mask id="bolt-light-cutout" maskUnits="userSpaceOnUse" x="-2" y="0" width="24" height="36">
          <use href="#shield-contour" fill="#a6a6a6"/>
          <use href="#ref-bolt" fill="black"/>
        </mask>
        <g id="bolt-light" opacity="${light?.opacity ?? 0}">
          <g mask="url(#bolt-light-cutout)">
            <rect x="-14" y="-12" width="50" height="60" fill="url(#bolt-light-color)" mask="url(#bolt-light-volume)"/>
          </g>
          <use href="#ref-bolt" fill="url(#bolt-window-color)"/>
        </g>
`
}
