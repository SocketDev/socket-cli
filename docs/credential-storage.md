# Save an API token

Use Keychain, 1Password, or Bitwarden. See the
[login commands](cli-reference.md#use-a-saved-api-token).

## What Socket saves

- Socket checks the token before it saves the login.
- For a vault, Socket saves where to find the token. It reads the token
  when a command needs it.
- If prompts are off, Socket keeps only org rules the new token can use.
- If you set `SOCKET_CLI_API_TOKEN`, Socket uses it for that run.
- Run `socket logout` to clear the saved login. Socket tries to remove
  its Keychain item. Your vault keeps its token.
- If logout fails, it exits with code 1. Check that you can write to
  the settings folder. Run it without `--config`, `SOCKET_CLI_CONFIG`,
  or `SOCKET_CLI_NO_API_TOKEN`.

## Before we ship

Try login, a Socket command, and logout with a test token in each store.
On a Mac, try Keychain after upgrading both the npm and native CLI.
Check that the token stays out of settings and logs.
