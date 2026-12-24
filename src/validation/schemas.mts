import facts from '../commands/scan/reach-facts-schema.mts'
import v1 from '../utils/socket-yml/v1.mts'
import v2 from '../utils/socket-yml/v2.mts'

// Ata returns one check per schema in this order.
export default [v1, v2, facts] as const
