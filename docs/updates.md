# Pushing an update to everyone

Brain Press updates itself. You build a new version and copy three files to a
folder on your server; every installed copy picks it up, downloads it quietly,
and installs it when the app next quits. Nobody has to be sent an installer.

## Once: make the update folder

Create `public_html/brainpress/updates/` on your hosting. That address is built
into the app (`build.publish` in `package.json`):

```
https://muhammadwasif.com/brainpress/updates/
```

If you ever move it, change it there and build again — installed copies keep
looking at the address they were built with.

## Each time you release

```powershell
cd "D:\the new Software"
# raise "version" in package.json first, e.g. 0.7.5 -> 0.7.6
npm run dist:win
```

`release/` will then hold, among other things:

| File | |
| --- | --- |
| `latest.yml` | what the app reads to learn a newer build exists |
| `Brain-Press-<version>-x64.exe` | the installer it downloads |
| `Brain-Press-<version>-x64.exe.blockmap` | lets it fetch only the changed parts |

Upload **those three** into `public_html/brainpress/updates/`, replacing the
previous ones. That is the whole release.

Keeping the previous version's `.exe` and `.blockmap` alongside makes the next
download smaller, because the app can reuse the parts that did not change.

## What each computer does

- Checks half a minute after starting, then every six hours.
- Downloads in the background; nobody is interrupted.
- Installs when Brain Press quits. Settings also offers **Restart and update
  now**, and that is refused while a pull or push is still running.
- Settings shows the state, and **Help ▸ Check for updates…** looks straight
  away.
- If the update server cannot be reached, it is noted in Settings and tried
  again later. Work carries on.

## Worth knowing before you rely on it

**The builds are not code-signed.** Anyone who could put files in that folder —
or intercept the connection — could hand your employees a different program,
and their machines would install it. Three things follow from that:

1. Serve the folder over **https** only, which the built-in address does.
2. Treat the hosting password as seriously as the cPanel ones.
3. A **code-signing certificate** is the real fix: Windows then refuses an
   update that is not signed by you, and the SmartScreen warning on first
   install goes away too. Add it under `build.win.certificateFile` (or a
   signing service) and rebuild.

Until then the update channel is only as safe as the hosting account.
