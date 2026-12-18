declare const AsyncIteratorPrototype: {
  [Symbol.asyncIterator]<T>(this: T): T
  [Symbol.iterator]<T>(this: T): T
}
export = AsyncIteratorPrototype
