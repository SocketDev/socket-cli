import { type Ffi, bindings } from './ffi.mts'

// Run on the dialog process's main thread. Each objc_msgSend signature must
// match its selector, including the return type and the BOOL arguments.
export function macDialog(ffi: Ffi, csv?: string) {
  bindings(ffi, '/System/Library/Frameworks/AppKit.framework/AppKit')
  const bind = bindings(ffi, '/usr/lib/libobjc.A.dylib')
  const cls = bind('objc_getClass', 'pointer', 'string')
  const sel = bind('sel_registerName', 'pointer', 'string')
  const msg = 'objc_msgSend'
  const get = bind(msg, 'pointer', 'pointer', 'pointer')
  const set = bind(msg, 'void', 'pointer', 'pointer', 'pointer')
  const flag = bind(msg, 'void', 'pointer', 'pointer', 'bool')
  const string = bind(msg, 'pointer', 'pointer', 'pointer', 'string')
  const text = (value: string) =>
    string(cls('NSString'), sel('stringWithUTF8String:'), value)
  const pool = bind('objc_autoreleasePoolPush', 'pointer')()
  try {
    const app = get(cls('NSApplication'), sel('sharedApplication'))
    // Accessory apps can open a panel without adding a Dock icon.
    bind(
      msg,
      'bool',
      'pointer',
      'pointer',
      'i64',
    )(app, sel('setActivationPolicy:'), 1n)
    bind(msg, 'void', 'pointer', 'pointer')(app, sel('finishLaunching'))
    flag(app, sel('activateIgnoringOtherApps:'), 1)
    const panel = csv
      ? get(cls('NSSavePanel'), sel('savePanel'))
      : get(cls('NSOpenPanel'), sel('openPanel'))
    if (!panel) {
      throw new Error('Could not open AppKit')
    }
    set(
      panel,
      sel('setTitle:'),
      text(csv ? 'Save CSV' : 'Save optimized images'),
    )
    flag(panel, sel('setCanCreateDirectories:'), 1)
    if (csv) {
      set(panel, sel('setNameFieldStringValue:'), text(csv))
    } else {
      flag(panel, sel('setCanChooseFiles:'), 0)
      flag(panel, sel('setCanChooseDirectories:'), 1)
      set(panel, sel('setPrompt:'), text('Choose'))
    }
    const response = bind(
      msg,
      'i64',
      'pointer',
      'pointer',
    )(panel, sel('runModal'))
    if (response !== 1n) {
      return undefined
    }
    const url = get(panel, sel('URL'))
    const file = get(url, sel('fileSystemRepresentation'))
    if (!file) {
      throw new Error('No local path selected')
    }
    return ffi.toString(file)
  } finally {
    bind('objc_autoreleasePoolPop', 'void', 'pointer')(pool)
  }
}
