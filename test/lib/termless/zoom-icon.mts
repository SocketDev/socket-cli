import type { CustomPlugin } from 'svgo'

// Give the terminal's two-cell zoom symbol a vector outline in the chart SVG.
export const drawZoomIcon: CustomPlugin = {
  name: 'drawZoomIcon',
  fn: () => ({
    element: {
      enter(row, parent) {
        if (row.name !== 'text') {
          return
        }
        for (const span of row.children) {
          if (span.type !== 'element' || span.name !== 'tspan') {
            continue
          }
          const text = span.children[0]
          if (text?.type !== 'text') {
            continue
          }
          const icon = /[⊕⊖]⸜/u.exec(text.value)
          if (!icon) {
            continue
          }

          // Termless sets an x position for each cell and a baseline for the row.
          const cells = span.attributes.x?.split(' ').map(Number)
          const x = cells?.[icon.index]
          const handleX = cells?.[icon.index + 1]
          if (x === undefined || handleX === undefined) {
            continue
          }
          const size = 2 * (handleX - x)
          const y =
            Number(row.attributes.y) - Number(row.attributes['font-size'])
          if (!(size > 0) || !Number.isFinite(y)) {
            continue
          }

          // Keep the other glyphs at their captured positions.
          text.value = text.value.replace(icon[0], '  ')
          parent.children.splice(parent.children.indexOf(row) + 1, 0, {
            type: 'element',
            name: 'svg',
            attributes: {
              x: String(x),
              y: String(y),
              width: String(size),
              height: String(size),
              viewBox: '0 0 32 32',
              fill: 'none',
              stroke:
                span.attributes.fill ?? row.attributes.fill ?? 'currentColor',
              'stroke-width': '2',
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
              'aria-hidden': 'true',
            },
            children: [
              {
                type: 'element',
                name: 'circle',
                attributes: { cx: '12', cy: '12', r: '10.5' },
                children: [],
              },
              {
                type: 'element',
                name: 'path',
                attributes: {
                  // Neck, rounded handle, and the sign centered on the lens.
                  d:
                    'M19.4 19.4l2.5 2.5 M23.8 21.9l6.5 6.5a1.65 1.65 0 0 1-2.3 2.3l-6.5-6.5a1.65 1.65 0 0 1 2.3-2.3Z M7 12h10' +
                    (icon[0] === '⊕⸜' ? ' M12 7v10' : ''),
                },
                children: [],
              },
            ],
          })
          break
        }
      },
    },
  }),
}
