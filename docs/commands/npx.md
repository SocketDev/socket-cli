# `socket npx`

In the native RC, this runs Socket Firewall. In v1, this command is deprecated. Use `sfw npx` with Socket Firewall.

```sh
socket npx cowsay
socket npx cowsay@1.6.0 hello
```

`--help` shows the wrapper help. `--dry-run` exits before running npx.

The wrapper can use Socket's default public API token. A custom token needs
the `packages:list` permission.

The native RC ships with Socket Firewall. For v1, put `sfw` on your PATH. Run `socket sfw on` to set up npm and npx aliases.
Open a new Bash or Zsh session to use them. Run `socket sfw off` to remove them.
