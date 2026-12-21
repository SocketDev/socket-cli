// The repo's Node types predate node:ffi. All supported SEA targets are 64-bit.
type Type =
  | 'i32'
  | 'u32'
  | 'i64'
  | 'bool'
  | 'pointer'
  | 'string'
  | 'buffer'
  | 'void'
type Value<T> = T extends 'pointer' | 'i64'
  ? bigint
  : T extends 'string'
    ? string
    : T extends 'buffer'
      ? Buffer
      : T extends 'void'
        ? void
        : number
type Signature = { arguments: readonly Type[]; return: Type }

type Library = {
  getSymbol(name: string): bigint
  toFunction(pointer: bigint, signature: Signature): unknown
}
export type Ffi = {
  dlopen(path: string): { lib: Library }
  getUint64(address: bigint, offset: number): bigint
  toString(address: bigint): string
  toBuffer(address: bigint, length: number): Buffer
}

// Keep libraries loaded until the dialog process exits. AppKit and GTK
// may still call into them during shutdown.
const libraries = new Set<Library>()
export function bindings(ffi: Ffi, file: string) {
  const { lib } = ffi.dlopen(file)
  libraries.add(lib)
  return function bind<R extends Type, A extends Type[]>(
    name: string | bigint,
    result: R,
    ...args: A
  ) {
    const pointer = typeof name === 'string' ? lib.getSymbol(name) : name
    if (!pointer) {
      throw new Error('Missing system dialog function')
    }
    return lib.toFunction(pointer, { arguments: args, return: result }) as (
      ...args: { [K in keyof A]: Value<A[K]> }
    ) => Value<R>
  }
}
