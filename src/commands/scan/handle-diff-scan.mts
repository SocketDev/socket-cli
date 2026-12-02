import { getDiffScanVerdict } from './diff-scan-verdict.mts'
import { fetchDiffScan } from './fetch-diff-scan.mts'
import { outputDiffScan } from './output-diff-scan.mts'

import type { OutputKind } from '../../types.mts'

export async function handleDiffScan({
  depth,
  file,
  id1,
  id2,
  orgSlug,
  outputKind,
  strictBlocking,
}: {
  depth: number
  file: string
  id1: string
  id2: string
  orgSlug: string
  outputKind: OutputKind
  strictBlocking: boolean
}): Promise<void> {
  const data = await fetchDiffScan({
    id1,
    id2,
    orgSlug,
  })

  await outputDiffScan(data, {
    depth,
    file,
    outputKind,
    strictBlocking,
  })
}

export async function handlePrDiffScan({
  id1,
  id2,
  onDiffReport,
  orgSlug,
  outputKind,
}: {
  id1: string
  id2: string
  onDiffReport?:
    | ((
        diffScanId: string,
        outcome: {
          blocking: boolean
          incomplete: boolean
          reportUrl: string | null
        },
      ) => Promise<void>)
    | undefined
  orgSlug: string
  outputKind: OutputKind
}): Promise<void> {
  const result = await fetchDiffScan({ id1, id2, orgSlug })
  await outputDiffScan(result, {
    depth: 2,
    file: '',
    outputKind,
    strictBlocking: false,
  })
  if (result.ok) {
    await onDiffReport?.(
      result.data.diff_scan.id,
      getDiffScanVerdict(result.data.diff_scan),
    )
  }
}
