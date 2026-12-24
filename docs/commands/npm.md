# `socket npm`

> [!CAUTION]
> In v1, this command is deprecated. Use `sfw npm`.

The v2 Native Preview ships with Socket Firewall (`sfw`).
This command uses it to check packages.

```sh
socket npm install
socket npm exec cowsay
```

`--help` shows the wrapper help. `--dry-run` exits before running npm. The
wrapper filters out Socket flags but forwards `--json` to npm.

You can check public packages without a token. If you use a token, it needs
the `packages:list` permission.

For v1, put `sfw` on your `PATH`. Run [`socket sfw on`](../cli-reference.md#socket-sfw-on)
to set up npm and npx aliases. Open a new Bash or Zsh session to use them.
Run [`socket sfw off`](../cli-reference.md#socket-sfw-off) to remove them.

## `socket raw-npm`

> [!CAUTION]
> This command is deprecated. It runs npm without Socket checks.
