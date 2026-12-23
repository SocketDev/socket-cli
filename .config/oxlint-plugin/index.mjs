import { noDynamicCodegen } from './rules/no-dynamic-codegen.mjs'

export default {
  meta: { name: 'socket' },
  rules: { 'no-dynamic-codegen': noDynamicCodegen },
}
