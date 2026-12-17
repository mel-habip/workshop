# Launch plan

A step-by-step path from "code on GitHub" to "app on my phone that I use every day".
Nothing here has been run on the real laptop or phone yet, so expect one or two first-run fixes. When
something goes wrong, note the exact message and bring it back to Claude.

Time needed: about 30-45 minutes, most of it waiting for installs.

## Stage 0 - Before you start (5 min)

- [ ] The spare laptop is plugged in, on Wi-Fi, and signed in to Windows with an administrator account.
- [ ] You have your Anthropic API key handy (console.anthropic.com -> API keys). Reusing the one from the
      dev PC is fine. In the Anthropic console, set a small monthly spend limit (for example $2) as a second
      safety net on top of the app's own cap.
- [ ] Decide which account you will use for Tailscale (Google or Microsoft sign-in is easiest). You need
      the same one on the laptop and the phone.

## Stage 1 - Laptop (15-20 min)

1. On the laptop, open the GitHub page for this project (sign in to GitHub if it asks), click the green
   **Code** button, then **Download ZIP**.
2. Right-click the ZIP -> **Extract All**. Move the folder somewhere permanent and simple, such as
   `C:\mels-workshop`. Do not leave it in Downloads.
3. Open the folder and double-click **install.bat**. Click **Yes** on the Windows permission prompt.
4. Follow the seven numbered steps it prints:
   - It installs Node.js and the app files by itself.
   - Paste your API key when asked (nothing shows as you paste; that is normal) and press Enter.
   - A browser window opens for Tailscale: sign in with the account you chose.
5. If it stops with a message about **HTTPS** not being enabled: open
   https://login.tailscale.com/admin/dns, turn on **MagicDNS** and **HTTPS Certificates**, then
   double-click install.bat again. It is safe to run as many times as you like.
6. At the end it prints a green box with **your app address** (it looks like
   `https://laptop-name.something.ts.net`). Write it down or take a photo of it.

Check before moving on:
- [ ] On the laptop, open that address in a browser. You should see the app with an empty Food screen.
- [ ] Settings -> About shows "key set". Settings -> AI usage shows Status "Ready".

## Stage 2 - Phone (5 min)

1. Install **Tailscale** from the Play Store. Sign in with the same account. Leave it switched on.
2. Open the app address in **Chrome**.
3. Chrome menu (three dots) -> **Add to Home screen** / **Install app**. Open it from the new icon.
4. In Android settings for Tailscale, turn off battery optimisation for it (so Android does not put it to
   sleep), and consider enabling "Always-on VPN" for Tailscale so you never have to think about it.

## Stage 3 - First-run test on the phone (10 min)

Go down this list once. Each line is something that has never been tried on a real phone.

Food
- [ ] Type a meal and send. You get a review sheet in a few seconds; save it.
- [ ] Tap the mic and say a meal. Allow the microphone when Chrome asks.
- [ ] Take a photo of a meal, add a few words, send. Allow the camera when asked.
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
- [ ] Set your real calorie and macro goals and weekly gym goal.
- [ ] Backups & export: tap "Back up now"; try one CSV download.

Away from home
- [ ] Turn off Wi-Fi on the phone (mobile data only) and open the app. It should still work, because
      Tailscale connects you to the laptop.

## Stage 4 - Make it stick (5 min)

- [ ] Restart the laptop once, wait two minutes, and open the app on the phone without touching the laptop.
      This proves it starts by itself.
- [ ] Close the laptop lid and check the app still answers.
- [ ] In the Tailscale admin page (login.tailscale.com/admin/machines), open the laptop's menu and choose
      **Disable key expiry**. Otherwise the laptop drops off your network after about six months and the
      app becomes unreachable until you sign in again.
- [ ] Windows Update will restart the laptop now and then. That is fine: the app comes back by itself.

## Stage 5 - The first week

- Use it for real for a week. Keep a note on your phone of anything annoying, slow, wrong or missing.
- Check Settings -> AI usage after a few days. If you chat with Pip a lot, the $0.80 monthly cap may be
  reached; when that happens all AI pauses (including food analysis) until you raise the cap in Settings.
  The $0.80 default is what keeps a full year under $10 (12 x $0.80 = $9.60); a higher cap can go past
  that if you use all of it every month, so raise it knowingly.
- Bring the list back and we fix things in one batch.

## Later

- **Updating:** when there is a new version, download a fresh ZIP on the laptop, copy its contents over
  the app folder (keep your `data` folder and `.env` file), then double-click **update.bat**.
- **Backups:** the app saves a daily copy of the database in `data\backups`. Once a month, copy the whole
  `data` folder to a USB stick or cloud drive; that also covers meal photos and protects you if the
  laptop's disk dies.
- **If the phone cannot reach the app:** check Tailscale is on (phone and laptop), the laptop is plugged
  in and awake, then double-click install.bat again. `data\server.log` holds error messages.
