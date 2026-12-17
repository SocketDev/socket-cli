declare const IteratorPrototype: {
  [Symbol.iterator]<T>(this: T): T
}
export = IteratorPrototype
