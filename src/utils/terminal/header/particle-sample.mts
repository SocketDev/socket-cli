// Raster and Unicode particles use one clock and fade envelope.
export function particleAge(elapsed: number) {
  return elapsed - Math.floor(elapsed)
}

export function particleOpacity(age: number, fade: number) {
  const level = Math.min(1, Math.min(age, 1 - age) / fade)
  return level * level * (3 - 2 * level)
}

export function particleRadiusAt(radius: number, age: number) {
  return radius * (1 + 0.1 * age)
}
