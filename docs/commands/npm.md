# `socket npm`

In the native RC, this runs Socket Firewall. In v1, this command is deprecated. Use `sfw npm` with Socket Firewall.

```sh
socket npm install
socket npm exec cowsay
```

`--help` shows the wrapper help. `--dry-run` exits before running npm. The
wrapper filters out Socket flags but forwards `--json` to npm.

The wrapper can use Socket's default public API token. A custom token needs
the `packages:list` permission.

The native RC ships with Socket Firewall. For v1, put `sfw` on your PATH. Run `socket sfw on` to set up npm and npx aliases.
Open a new Bash or Zsh session to use them. Run `socket sfw off` to remove them.
