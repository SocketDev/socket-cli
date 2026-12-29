export type StartChoice = {
  label: string
  description?: string | undefined
  commands?: readonly string[]
}

export type StartChoices<Value = unknown> = {
  question: string
  title: string
  action: string
  choices: ReadonlyArray<StartChoice & { value: Value }>
}

export const choiceMarker = '❯'
export const choiceButtonCells = 16

export function moveChoice(
  index: number,
  direction: number,
  count: number,
  hidden?: (index: number) => boolean,
) {
  let next = index < 0 && direction < 0 ? 0 : index
  for (let i = 0; i < count; i++) {
    next = (next + direction + count) % count
    if (!hidden?.(next)) {
      return next
    }
  }
  return index
}
