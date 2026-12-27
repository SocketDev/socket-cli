// Only expose the Blessed widgets used by the charts and table.
const Box = require('blessed/lib/widgets/box')

module.exports = {
  Box,
  Node: require('blessed/lib/widgets/node'),
  box: Box,
  list: require('blessed/lib/widgets/list'),
}
