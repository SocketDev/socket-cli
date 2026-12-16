export interface BoltBounds {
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

export function boltLightCenterX(
  light: NonNullable<ReturnType<typeof projectBoltLight>>,
) {
  return light.centerX + light.travel * 0.18
}

// Compress the SVG's projected window and volume into the shield's text grid.
export function mapBoltLight(
  shield: BoltBounds,
  light: ReturnType<typeof projectBoltLight>,
) {
  if (!light) {
    return undefined
  }
  const x = (value: number) => ((value - shield.x) * 2) / shield.width - 1
  const y = (value: number) => ((value - shield.y) * 2) / shield.height - 1
  return {
    x: x(boltLightCenterX(light)),
    y: y(light.centerY),
    radiusX: (light.radiusX * 2) / shield.width,
    radiusY: (light.radiusY * 2) / shield.height,
    left: x(light.left),
    right: x(light.right),
    opacity: light.opacity,
  }
}
