# Launch plan

A step-by-step path from "code on GitHub" to "app on my phone that I use every day".
Nothing here has been run on the real laptop or phone yet, so expect one or two first-run fixes. When
something goes wrong, note the exact message and bring it back to Claude.

Time needed: about 30-45 minutes, most of it waiting for installs.

These steps are for a laptop running **Fedora Linux with only a terminal** (no graphical interface). If the
laptop runs Windows instead, follow the Setup section of README.md for Stage 1, then come back here for Stage 2.

## Stage 0 - Before you start (5 min)

- [ ] The spare laptop is plugged in and connected to the internet. Check with `ping -c 3 github.com`. To
      join Wi-Fi from the terminal, run `sudo nmtui` and choose **Activate a connection**. The laptop
      rejoins that network by itself after a restart.
- [ ] You can log in on it with an account that is allowed to use `sudo` (the one made when Fedora was installed).
- [ ] You have your Anthropic API key handy (console.anthropic.com -> API keys). Reusing the one from the
      dev PC is fine. In the Anthropic console, set a small monthly spend limit (for example $2) as a second
      safety net on top of the app's own cap.
- [ ] Decide which account you will use for Tailscale (Google or Microsoft sign-in is easiest). You need
      the same one on the laptop and the phone.

## Stage 1 - Laptop (15-20 min)

**First, connect to the laptop from your everyday computer.** You can type everything on the laptop itself,
but its plain text screen cannot paste, and the API key is about 100 characters long.

1. On the laptop, run these two lines. The second prints its address on your home network, such as `192.168.1.40`
   (if it prints several, use the first):

   ```
   sudo systemctl enable --now sshd
   hostname -I
   ```

   If the first line says `sshd` does not exist, run `sudo dnf install -y openssh-server` and repeat it.
2. On your everyday computer, open a terminal (on Windows: PowerShell) and connect, with your Fedora user
   name and that address:

   ```
   ssh yourname@192.168.1.40
   ```

   Answer `yes` to the question the first time, then type your Fedora password. What you type now runs on the laptop.

**Then get the code and run the installer.**

3. Copy the code from GitHub into `/opt/mels-workshop`. Use exactly this folder; the app cannot run from
   your home folder.

   ```
   sudo dnf install -y git
   sudo git clone https://github.com/mel-habip/workshop.git /opt/mels-workshop
   ```

   The project is public on GitHub, so this does not ask you to sign in.
4. Run the installer:

   ```
   cd /opt/mels-workshop
   sudo bash install.sh
   ```

5. Follow the seven numbered steps it prints:
   - It installs Node.js and the app files by itself.
   - Paste your API key when asked (nothing shows as you paste; that is normal) and press Enter.
   - For Tailscale it shows a **web address and a QR code**. Scan the code with your phone, or open the
     address on any computer, and sign in with the account you chose. The laptop needs no browser, and the
     installer carries on by itself once you are signed in.
   - If it then shows a second address about **HTTPS** or **Serve**, open that the same way and turn on what it asks for.
6. If it stops with a message about **HTTPS** not being turned on: on your phone or computer, open
   https://login.tailscale.com/admin/dns, turn on **MagicDNS** and **HTTPS Certificates**, then run
   `sudo bash install.sh` again. It is safe to run as many times as you like.
7. At the end it prints a green box with **your app address** (it looks like
   `https://laptop-name.something.ts.net`). Write it down or take a photo of it.

Check before moving on:
- [ ] The line above the green box says "The address works".

## Stage 2 - Phone (5 min)

1. Install **Tailscale** from the Play Store. Sign in with the same account. Leave it switched on.
2. Open the app address in **Chrome**.
3. Chrome menu (three dots) -> **Add to Home screen** / **Install app**. Open it from the new icon.
4. In Android settings for Tailscale, turn off battery optimisation for it (so Android does not put it to
   sleep), and consider enabling "Always-on VPN" for Tailscale so you never have to think about it.

Check before moving on:
- [ ] You see the app with an empty Food screen.
- [ ] Settings -> About shows "key set". Settings -> AI usage shows Status "Ready".

## Stage 3 - First-run test on the phone (10 min)

Go down this list once. Each line is something that has never been tried on a real phone.

Food
- [ ] Type a meal and send. You get a review sheet in a few seconds; save it.
- [ ] Tap the mic and say a meal. Allow the microphone when Chrome asks.
- [ ] Tap **Camera**, take a photo of a meal, add a few words, send. Allow the camera when asked.
- [ ] Tap **Gallery** and pick a picture you took earlier.
- [ ] Scan a barcode on a packaged food.
- [ ] Fix a number in a review sheet and save; log the same food again and check it says "your usual".
- [ ] Star a meal as a favourite and log it again with one tap.

Gym
- [ ] Start a workout, add an exercise, log two sets. Check the rest timer appears and the phone vibrates
      at zero.
- [ ] Tap "Say sets" and dictate a couple of sets.
- [ ] Finish the workout and look at the summary.
- [ ] Add today's body weight.

Pip
- [ ] Ask "how am I doing this week?".
- [ ] Say "log 80.5 kilos for my weight today", then press Undo on the receipt.
- [ ] Tell it something to remember, then check it under "What I know about you".

Settings
- [ ] Notifications: tap **Turn on**, allow them, then **Send a test**.
- [ ] Set your real calorie and macro goals and weekly gym goal.
- [ ] Backups & export: tap "Back up now"; try one CSV download.

Away from home
- [ ] Turn off Wi-Fi on the phone (mobile data only) and open the app. It should still work, because
      Tailscale connects you to the laptop.

## Stage 4 - Make it stick (5 min)

- [ ] Restart the laptop once (`sudo reboot`), wait two minutes, and open the app on the phone without touching the laptop.
      This proves it starts by itself. (If the laptop asks for a disk passphrase when it turns on, the app
      waits until you type it. That comes from choosing disk encryption when Fedora was installed.)
- [ ] Close the laptop lid, wait five minutes, and check the app still answers. Leave it somewhere with some air around it.
- [ ] In the Tailscale admin page (login.tailscale.com/admin/machines), open the laptop's menu and choose
      **Disable key expiry**. Otherwise the laptop drops off your network after about six months and the
      app becomes unreachable until you sign in again.
- [ ] Fedora does not normally install its own updates. About once a month, run `sudo dnf upgrade -y` and then `sudo reboot`. That
      also brings security fixes for Node.js and Tailscale. The app comes back by itself.

## Stage 5 - The first week

- Use it for real for a week. Keep a note on your phone of anything annoying, slow, wrong or missing.
- Check Settings -> AI usage after a few days. If you chat with Pip a lot, the $0.80 monthly cap may be
  reached; when that happens all AI pauses (including food analysis) until you raise the cap in Settings.
  The $0.80 default is what keeps a full year under $10 (12 x $0.80 = $9.60); a higher cap can go past
  that if you use all of it every month, so raise it knowingly.
- Bring the list back and we fix things in one batch.

## Later

Connect with `ssh` as in Stage 1 first, then:

- **Updating the app:** when there is a new version, tap **Update now** in Settings -> About. It takes a minute or two and needs no
  password. (Coming from a version before 0.6.0? Run the command below, then `sudo bash /opt/mels-workshop/install.sh` once; that sets
  up the button.) The same thing on the laptop:

  ```
  sudo bash /opt/mels-workshop/update.sh
  ```

  It asks for your Fedora password, downloads the new version, installs what it needs and restarts the app. Your
  data and API key stay as they are. Settings -> About shows the version.
- **Updating from the phone:** install an SSH app (for example ConnectBot or Termux), keep Tailscale on, connect to
  `yourname@laptop-name` (the first part of your app address) and run the same command. If the connection drops
  halfway, run it again.
- **Storage:** Settings -> Laptop shows free storage, memory and CPU use, and warns when less than 2 GB is free.
- **Changing the API key:** run `sudo nano /opt/mels-workshop/.env`, edit the `ANTHROPIC_API_KEY=` line, save
  (Ctrl+O, Enter, Ctrl+X), then run `sudo systemctl restart mels-workshop`.
- **Backups:** the app saves a daily copy of the database in `data/backups`, plus one copy of every meal photo. They are on the same disk. Once a month, also copy everything,
  including meal photos, off the laptop; that protects you if its disk dies. On the laptop, run

  ```
  sudo tar -czf - -C /opt/mels-workshop data > ~/workshop-backup.tar.gz
  ```

  then, in a terminal on your everyday computer (not the `ssh` one):
  `scp yourname@192.168.1.40:workshop-backup.tar.gz .`
- **If the phone cannot reach the app:** check Tailscale is on (phone and laptop) and the laptop is plugged
  in, then run `sudo bash install.sh` again in `/opt/mels-workshop`; it repairs the setup without losing data.
- **To see error messages:** `sudo journalctl -u mels-workshop -n 50`. To see whether the app is running:
  `systemctl status mels-workshop`.
