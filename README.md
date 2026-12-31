# Mel's Workshop

A private app that runs on your own laptop and that you use from your phone.

- **Food tracker**: type, photo or barcode a meal; it logs calories, protein, carbs, fat and a healthiness score.
- **Gym tracker**: log every workout as sets of weight x reps (or minutes/distance for cardio).
- **Pip**: a chat assistant that knows your food and workouts, answers questions about them and logs things for you.
- **Trophies**: badges, levels and small celebrations.
- **Paper trading bot** (Trade tab): a simulated stock account, no real money. It is off until you switch it on, and has its own
  monthly AI budget (default $40) that is separate from the rest of the app. See `docs/trading-design.md`.
- **Notifications**: unlocked badges and gentle reminders to log meals and workouts (Settings -> Notifications).
- **Habit tracker**: planned, not built yet.

Setting it up for the first time? Follow **LAUNCH.md**, a step-by-step checklist.

## What you need

- An always-on laptop (plugged in) running Fedora Linux (a terminal is enough) or Windows.
- An Anthropic API key (for the AI features: food analysis, Pip, gym helpers; optional, manual logging works without it).
- A free Tailscale account (the installer sets up Tailscale for you).
- An Android phone.

## Setup on Fedora Linux

```
sudo dnf install -y git
sudo git clone https://github.com/mel-habip/workshop.git /opt/mels-workshop
cd /opt/mels-workshop
sudo bash install.sh
```

It asks for the API key, shows a link and QR code for the Tailscale sign-in (open it on any device), and prints your app address at the end. Running it again is always safe. **LAUNCH.md** has the detailed steps.

What it changes on the laptop: installs Node.js and Tailscale, adds the `mels-workshop` service and an account of the same name, and turns off sleep and the lid switch (`/etc/systemd/logind.conf.d/99-mels-workshop.conf`, plus masked sleep targets; `sudo systemctl unmask sleep.target suspend.target hibernate.target hybrid-sleep.target suspend-then-hibernate.target` and deleting that file undoes it).

## Setup on Windows

1. On the laptop, get the code: open the project's GitHub page, click the green **Code** button, then **Download ZIP**. Right-click the ZIP, **Extract All**, and put the folder somewhere permanent (for example `C:\mels-workshop`). If you use git, `git clone` works too.
2. Create an API key at console.anthropic.com -> API keys, and keep it handy (optional).
3. Double-click **install.bat** in the folder. Click **Yes** on the permission prompt. Follow the messages: paste the API key when asked, and sign in to Tailscale in the browser when it appears. It may take several minutes.
4. If it says HTTPS is not enabled on your Tailscale network, follow the link it shows, turn it on, and double-click install.bat again. It is safe to run any number of times.
5. When it finishes it prints your app address. On your phone: install **Tailscale** from the Play Store, sign in with the same account, open the address in Chrome, then menu (three dots) -> **Add to Home screen** / **Install app**.

## Updating

Fedora: Settings -> About -> **Update now**, or on the laptop `cd /opt/mels-workshop && sudo bash update.sh`. The button appears after `install.sh` has run once with v0.6.0 or later. If a new version does not start or is incomplete, the updater goes back to the previous one.

Windows: double-click **update.bat**. (With a ZIP download, download a new ZIP and copy its files over the folder, keeping `data` and `.env`.)

## Backing up

The app backs itself up: once a day it saves a copy of the database in `data\backups` (the newest 14 are kept). Settings -> Backups & export shows the last backup and has a "Back up now" button, plus downloads for CSVs and the database file. Meal photos are kept once in `data\backups\photos`, without using extra space; a photo you delete stays there while a daily backup still refers to it (14 days). All of this is on the laptop's own disk, so copy the whole `data` folder somewhere else now and then in case the disk breaks.

**How to restore on Fedora** (put in the date you want):

```
cd /opt/mels-workshop
sudo systemctl stop mels-workshop
sudo rm -f data/workshop.db-wal data/workshop.db-shm
sudo cp data/backups/workshop-YYYY-MM-DD.db data/workshop.db
sudo cp -n data/backups/photos/* data/photos/
sudo bash install.sh
```

**How to restore on Windows:** stop the app, copy a file from `data\backups` over `data\workshop.db` (delete `workshop.db-wal` and `workshop.db-shm` next to it if present), copy missing files from `data\backups\photos` to `data\photos`, then start it again by double-clicking update.bat.

## AI spending limit

Settings -> AI usage has a monthly budget (default $0.80). Once this month's AI cost reaches it, meal analysis pauses with a message until next month or until you raise the budget; manual logging keeps working.

## What it costs

The AI features use Claude Haiku: a fraction of a cent per logged meal or chat message. The monthly cap in Settings keeps a year under $10. Numbers for plain foods come from USDA FoodData Central (U.S. Department of Agriculture, fdc.nal.usda.gov), which is stored with the app. Barcode scans and re-logging a food you have eaten before are free. Tailscale and everything else is free.

## Troubleshooting

- **Phone cannot open the app**: check Tailscale is on and connected on both the phone and the laptop, and that the laptop is awake and plugged in.
- **Still not working**: look at the error messages: `sudo journalctl -u mels-workshop -n 50` on Fedora, `data\server.log` in the app folder on Windows.
- **Anything odd**: run the installer again (`sudo bash install.sh`, or double-click install.bat); it repairs the setup without losing data.
