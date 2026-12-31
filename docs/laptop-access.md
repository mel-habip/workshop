# Read-only access to the laptop (for Claude sessions)

Lets a session on Mel's computer read the app's data and logs. It cannot change anything on the laptop, with one
narrow exception: handing in a new playbook for the paper trading bot (see "The one thing it can send").

## Using it

Only when Mel asks.

    node scripts/apollo-pull.mjs                 # status, 14 days of logs, database snapshot
    node scripts/apollo-pull.mjs --days 60       # more log history
    node scripts/apollo-pull.mjs --raw --photos  # also the trading bot's raw store and the meal photos

It prints the folder (`~/apollo-data/<time>/`): `status.txt`, `logs.txt`, `workshop.db`, `trading.db` once it
exists, `manifest.txt`. Open the databases with `node:sqlite` (`readOnly: true`). Delete the folder when done.
The data is personal and the repository is public: never copy any of it into the repository.

Single requests: `ssh apollo-reader status`, `ssh apollo-reader "logs 3"`. Nothing else is accepted.

## The one thing it can send

`ssh apollo-reader playbook` takes a new playbook for the paper trading bot on standard input (use
`node scripts/professor.mjs submit <file>`; the procedure is `docs/professor-review.md`). The export service only
checks its form and size and leaves it as a text file in `data/playbook-inbox/`; the app adopts it as the next
playbook version, keeps every earlier one and shows it in the Trade tab. It can change how the bot trades on paper
and nothing else: no code, no settings, no keys, no app data. Laptops set up before this was added refuse the word
until the setup script is run again.

Do not sign in to the laptop as `mel` to look at things; use this.

If it stops answering, the laptop's address has probably changed: edit `HostName` in the `apollo-reader`
block of `~/.ssh/config`.

## Setting up, undoing

From this computer, once, in PowerShell (the address is not kept in the repository):

    .\scripts\apollo-setup.ps1 -Laptop mel@<address>
    .\scripts\apollo-setup.ps1 -Laptop mel@<address> -Undo

This signs in as `mel`, with no key on this computer, so expect to type the password several times (signing in,
copying, then `sudo`).

Run it again after changing anything in `scripts/reader/`; the laptop runs its own copy, so app updates do not
change it.

## How it works

- Account `workshop-reader`: no password, no sudo, no groups, home folder owned by root. Its one SSH key is
  forced to run `client.mjs`; no shell, tunnels or file copying.
- `client.mjs` sends a fixed word to `/run/workshop-read.sock`. systemd then starts `export.mjs` as the app's
  account, with `.env` and `data/secrets.json` hidden from it.
- Databases are copied with `VACUUM INTO` from a read-only connection, then the phone notification keys and
  addresses are deleted from the copy.
- A new database, or a new place where the app stores a key, needs `export.mjs` updated (the file list and
  `scrub`).
