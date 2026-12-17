import { runEmbeddedJsTool } from '../runtime.mts'

export async function convertYarnClassicToNpmLock(
  projectPath: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const result = await runEmbeddedJsTool('synp', [], {
    inheritEnv: false,
    env: {},
    signal,
    stdio: 'pipe',
    ipc: { projectPath, outputPath },
  })
  if (result.code !== 0 || result.cancelled) {
    throw Object.assign(
      new Error(
        result.stderr?.trim() || 'Embedded Synp failed to convert yarn.lock.',
      ),
      { code: result.signal ?? undefined },
    )
  }
}
