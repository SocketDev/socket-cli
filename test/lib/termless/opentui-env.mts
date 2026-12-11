// A developer may launch the tests from an agent shell.
export const humanSession = {
  AI_AGENT: '',
  CLAUDECODE: '',
  CLAUDE_CODE: '',
  CODEX_SANDBOX: '',
  CODEX_THREAD_ID: '',
  COPILOT_AGENT: '',
  COPILOT_CLI: '',
  CURSOR_AGENT: '',
  GEMINI_CLI: '',
  OPENCODE: '',
  REPL_ID: '',
  AUGMENT_AGENT: '',
  GOOSE_PROVIDER: '',
  JUNIE_DATA: '',
  JUNIE_SHIM_PATH: '',
  EDITOR: '',
}

// Render the same RGB palette on developer terminals and headless CI runners.
export const openTuiTerminalEnv = {
  ...humanSession,
  COLORTERM: 'truecolor',
  OPENTUI_FORCE_TRUECOLOR: '1',
  TERM: 'xterm-256color',
}
