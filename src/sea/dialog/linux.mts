import { type Ffi, bindings } from './ffi.mts'

export function linuxDialog(ffi: Ffi, csv?: string) {
  const gtk = bindings(ffi, 'libgtk-3.so.0')
  if (!gtk('gtk_init_check', 'i32', 'pointer', 'pointer')(0n, 0n)) {
    throw new Error('No GTK display')
  }
  // GtkFileChooserAction SAVE (1) or SELECT_FOLDER (2).
  const dialog = gtk(
    'gtk_file_chooser_native_new',
    'pointer',
    'string',
    'pointer',
    'i32',
    'string',
    'string',
  )(
    csv ? 'Save CSV' : 'Save optimized images',
    0n,
    csv ? 1 : 2,
    csv ? 'Save' : 'Choose',
    'Cancel',
  )
  if (!dialog) {
    throw new Error('Could not open GTK')
  }
  try {
    if (csv) {
      gtk(
        'gtk_file_chooser_set_current_name',
        'void',
        'pointer',
        'string',
      )(dialog, csv)
    }
    const response = gtk('gtk_native_dialog_run', 'i32', 'pointer')(dialog)
    if (response !== -3) {
      // GTK_RESPONSE_ACCEPT
      return undefined
    }
    const file = gtk(
      'gtk_file_chooser_get_filename',
      'pointer',
      'pointer',
    )(dialog)
    if (!file) {
      throw new Error('No local path selected')
    }
    try {
      return ffi.toString(file)
    } finally {
      gtk('g_free', 'void', 'pointer')(file)
    }
  } finally {
    gtk('g_object_unref', 'void', 'pointer')(dialog)
  }
}
