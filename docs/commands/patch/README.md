# `socket patch`

A patch fixes a flaw without a version change.
For paid patches, set `SOCKET_CLI_API_TOKEN` and `SOCKET_CLI_ORG_SLUG`.

## Apply a patch

[Scan your project](scan.md) for patches or [pick one by ID](get.md).
Socket keeps your project’s patch mode. If none is set, it uses hosted mode.

| Mode | What Socket does | What to do next |
| --- | --- | --- |
| Hosted | Socket updates your lockfile to point to patched packages. | Run your usual install command to get them. |
| Vendored | Socket saves patched files in `.socket/vendor/`. | Commit them with the lockfile. |
| Agent | Socket lists the patches in `.socket/manifest.json`. | Run [`socket patch apply`](apply.md) after each install. |

If you used `socket patch setup`, [switch to a patch mode](setup.md).

## Manage patches

- [List the patches in your project](list.md).
- [Undo a patch](rollback.md) or [remove it from the project](remove.md).
- [Repair the local patch cache](repair.md).
