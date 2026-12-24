import { replaceSavedTokenSource } from '../../utils/config.mts'

export function applyLogout() {
  replaceSavedTokenSource(null, {
    apiBaseUrl: null,
    apiProxy: null,
    apiToken: null,
    enforcedOrgs: null,
  })
}
