import { escapeRegExp } from '../../../utils/escape-regexp.mts'

export function npmLockSrcIncludes(lockSrc: string, name: string) {
  // Detects the package name in the following cases:
  //   "name":
  return lockSrc.includes(`"${name}":`)
}

export function yarnLockSrcIncludes(lockSrc: string, name: string) {
  const escapedName = escapeRegExp(name)
  return new RegExp(
    // Detects the package name in the following cases:
    //   "name@
    //   , "name@
    //   name@
    //   , name@
    `(?<=(?:^\\s*|,\\s*)"?)${escapedName}(?=@)`,
    'm',
  ).test(lockSrc)
}

export function matchLsCmdViewHumanStdout(stdout: string, name: string) {
  return stdout.includes(` ${name}@`)
}

export function matchQueryCmdStdout(stdout: string, name: string) {
  return stdout.includes(`"${name}"`)
}
