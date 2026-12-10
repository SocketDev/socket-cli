// Render the same RGB palette on developer terminals and headless CI runners.
export const openTuiTerminalEnv = {
  COLORTERM: 'truecolor',
  OPENTUI_FORCE_TRUECOLOR: '1',
  TERM: 'xterm-256color',
}
