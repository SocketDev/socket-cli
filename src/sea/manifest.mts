export interface SeaReleaseManifest {
  version?: string | undefined
  socket?: {
    publish?: { sea?: { version?: unknown } }
  }
  socketCliPrereleaseVersion?: unknown
}

/** Read the old field when inspecting a tag or commit from before the move. */
export function readSeaRcVersion(manifest: SeaReleaseManifest): unknown {
  return (
    manifest.socket?.publish?.sea?.version ??
    manifest.socketCliPrereleaseVersion
  )
}
