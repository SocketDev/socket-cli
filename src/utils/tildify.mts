/**
 * Path tildification utilities for Socket CLI.
 * Abbreviates home directory paths with tilde notation.
 *
 * Key Functions:
 * - tildify: Replace home directory with ~ in paths
 *
 * Usage:
 * - Shortens absolute paths for display
 * - Converts /Users/name/... to ~/...
 * - Common Unix convention for home directory
 */

import path from 'node:path'

import { escapeRegExp } from './escape-regexp.mts'
import constants from '../constants.mts'

export function tildify(cwd: string) {
  const homePrefix = new RegExp(
    `^${escapeRegExp(constants.homePath)}(?:${escapeRegExp(path.sep)}|$)`,
    'i',
  )
  const match = homePrefix.exec(cwd)
  if (!match) {
    return cwd
  }
  return `~/${cwd.slice(match[0].length).split(path.sep).join('/')}`
}
