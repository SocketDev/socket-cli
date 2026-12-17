import { randomBytes } from 'node:crypto'
import { closeSync, constants, ftruncateSync } from 'node:fs'

import { isMac } from '../session.mts'

type Address = bigint
type Ffi = {
  dlopen(
    path: string,
    symbols: object,
  ): {
    lib: object
    functions: {
      __shm_open(name: string, flags: number, mode: number): number
      shm_unlink(name: string): number
      mmap(
        base: Address,
        size: bigint,
        protection: number,
        flags: number,
        fd: number,
        offset: bigint,
      ): Address
      munmap(base: Address, size: bigint): number
      memcpy(base: Address, data: Uint8Array, size: bigint): Address
    }
  }
  dlclose(lib: object): void
}

function openLibrary(ffi: Ffi) {
  // Darwin's public shm_open is variadic. Use its fixed-argument entry
  // point so the mode travels in the right register on Apple silicon.
  return ffi.dlopen('/usr/lib/libSystem.B.dylib', {
    __shm_open: { arguments: ['string', 'i32', 'u32'], return: 'i32' },
    shm_unlink: { arguments: ['string'], return: 'i32' },
    mmap: {
      arguments: ['pointer', 'u64', 'i32', 'i32', 'i32', 'i64'],
      return: 'pointer',
    },
    munmap: { arguments: ['pointer', 'u64'], return: 'i32' },
    memcpy: { arguments: ['pointer', 'buffer', 'u64'], return: 'pointer' },
  })
}

// Overlapping transfers share the same native bindings until the last
// mapping is released. A still frame leaves no handles open.
let library: ReturnType<typeof openLibrary> | undefined
let references = 0

function releaseLibrary(ffi: Ffi) {
  if (--references === 0 && library) {
    const { lib } = library
    library = undefined
    ffi.dlclose(lib)
  }
}

// Eighteen ASCII bytes become 24 unpadded characters on the wire.
// Base64url keeps all 96 random bits without introducing path separators.
export function sharedImageName() {
  return '/s' + randomBytes(12).toString('base64url')
}

// Publish one immutable image. Only its name survives until iTerm opens it.
// If a runtime lacks FFI or a Darwin symbol, use the file transport.
export function shareImage(data: Uint8Array) {
  if (!isMac || !data.length || !process.getBuiltinModule) {
    return undefined
  }
  try {
    const ffi = process.getBuiltinModule('node:ffi') as Ffi | undefined
    if (!ffi) {
      return undefined
    }
    const name = sharedImageName()
    const { functions } = (library ??= openLibrary(ffi))
    references++
    let fd: number
    try {
      fd = functions.__shm_open(
        name,
        constants.O_CREAT | constants.O_EXCL | constants.O_RDWR,
        0o600,
      )
    } catch {
      releaseLibrary(ffi)
      return undefined
    }
    if (fd < 0) {
      releaseLibrary(ffi)
      return undefined
    }
    let released = false
    function release() {
      if (released) {
        return false
      }
      released = true
      process.off('exit', release)
      // Kitty unlinks the name when it opens the mapping. If we can
      // still unlink it ourselves, the terminal never picked it up.
      const consumed = functions.shm_unlink(name) !== 0
      releaseLibrary(ffi!)
      return consumed
    }
    try {
      ftruncateSync(fd, data.length)
      const size = BigInt(data.length)
      // PROT_READ | PROT_WRITE, MAP_SHARED. Never keep a JS view of
      // the mapped bytes beyond munmap.
      const address = functions.mmap(0n, size, 3, 1, fd, 0n)
      if (!address || BigInt.asIntN(64, address) === -1n) {
        release()
        return undefined
      }
      try {
        functions.memcpy(address, data, size)
      } finally {
        functions.munmap(address, size)
      }
      process.once('exit', release)
      return { name, release }
    } catch {
      release()
      return undefined
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}
