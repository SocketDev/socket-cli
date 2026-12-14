// Bundle the same dot layout and gleam math used by the terminal header.
export * from './design.mts'
export {
  fitRestingParticle,
  fitWordRimParticles,
  prepareDottedWordParticleTracks,
  prepareShieldParticleTracks,
  prepareWordRimParticleTracks,
  sampleParticle,
  wordParticleTracks,
} from './particles.mts'
export {
  gleamChannel,
  gleamDuration,
  gleamInterval,
  gleamPosition,
  gleamWeight,
  headerColumns,
} from '../../../src/utils/terminal/header/art.mts'
export { brushSegment, readBrush, writeBrush } from './brush.mts'
