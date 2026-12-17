# Pick a package to learn from

Look in `src/commands/optimize/packages/npm/`. Pick the closest match.
Use your own version, links, and license files.

| What you need | Folder | What to check |
| --- | --- | --- |
| CommonJS | `hasown` | What `require()` returns |
| CommonJS and ES modules | `indent-string` | Both ways to load the code and its types |
| Browser support | `assert` | Node and browser files |
| A method on a prototype | `array-includes` | How it uses `this` and its inputs |
| A static method | `object.hasown` | How it works if the built-in method is missing |
| A constructor | `es-aggregate-error` | What `new` makes and which errors it throws |
| A scoped CLI | `hyrious__bun.lockb` | The `bin` path and the file’s execute bit |

## Write the package

- Name it `@socketregistry/<folder>`. For example, `@hyrious/bun.lockb`
  maps to `@socketregistry/hyrious__bun.lockb`.
- Set `exports`, `files`, `sideEffects`, and `engines` in `package.json`.
  Keep public import paths working.
- If the copy only works with some upstream versions, set
  `socket.upstreamCompatRange` in `package.json`. Use a version range like
  `^2`. Try a lockfile version inside the range and one outside it. The
  native CLI should offer the copy only for the version inside the range.
- Give each entry point its types. For split types, use `.d.cts` for
  CommonJS and `.d.mts` for ES modules.
- For a shim, check `auto`, `implementation`, `polyfill`, and `shim`.
  Only change globals in files meant to do that.
- Add a short README and the Socket license. Save the original terms in
  `LICENSE.original`. Keep all other licenses and notices.
