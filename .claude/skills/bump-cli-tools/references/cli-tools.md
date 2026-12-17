# Pick a skill

Use the skill for the tool you want to change.

| Tool | Where we set the version | Skill |
| --- | --- | --- |
| Coana CLI | `package.json` → `socket.build.dependencies.coana` | [bump-coana](../../bump-coana/SKILL.md) |
| Socket Patch | `package.json` → `dependencies.@socketsecurity/socket-patch` | [bump-socket-patch](../../bump-socket-patch/SKILL.md) |
| Node in the native CLI | `src/sea/.node-version` | [bump-node-sea](../../bump-node-sea/SKILL.md) |
| `uv` | `src/sea/stage/uv-pins.json` | [bump-uv](../../bump-uv/SKILL.md) |
| `cdxgen` | `package.json` → `devDependencies.@cyclonedx/cdxgen` | [bump-cdxgen](../../bump-cdxgen/SKILL.md) |
| `synp` | `package.json` → `devDependencies.synp` | [bump-synp](../../bump-synp/SKILL.md) |

Need to ship the CLI? Use [bump-socket](../../bump-socket/SKILL.md).
