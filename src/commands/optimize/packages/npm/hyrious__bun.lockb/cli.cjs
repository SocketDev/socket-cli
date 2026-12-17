#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const { parse } = require('./index.cjs')

function main() {
  if (process.argv[2] === '--help' || process.argv[2] === '-h') {
    process.stdout.write(`
  Description
    Parse and print bun.lockb in text format

  Usage
    $ lockb [bun.lockb]

`)
  } else if (process.argv[2]?.toLowerCase() === '-v') {
    const { name, version } = require('./package.json')
    process.stdout.write(`${name}, ${version}\n`)
  } else {
    const file = process.argv[2] || 'bun.lockb'
    const buffer = fs.readFileSync(file)
    const lockfile = parse(buffer)
    process.stdout.write(lockfile)
  }
}

main()
