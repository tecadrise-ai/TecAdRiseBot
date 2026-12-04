# TecAdRiseBot — release and build

The Setup.exe, GitHub `master` + annotated tag, and `https://tecadrise.ai/downloads/tecadrisebot/latest.json` must be the **same commit**. Never reuse a version that already left this folder. Do not upload an exe if git is dirty or the tag points at another commit.

## Current published (do not rebuild this number)

| | |
| --- | --- |
| Version | **0.1.7** |
| Git tag | `v0.1.7` |
| Git commit | `b1a9fcc2b45533873c4822c56a86157fe4a69c78` |
| GitHub | https://github.com/tecadrise-ai/TecAdRiseBot/tree/b1a9fcc2b45533873c4822c56a86157fe4a69c78 |
| latest.json | https://tecadrise.ai/downloads/tecadrisebot/latest.json |
| Setup (public) | https://tecadrise.ai/downloads/tecadrisebot/TecAdRiseBot-Setup-0.1.7.exe |
| SHA-256 | `136230eec690f969fe36cf27a072b9f783ad4fb6b0fd71f043291b01b91600ce` |
| Product page | https://tecadrise.ai/products/tecadrisebot |
| Local Setup | `C:\TecAdRise\tecadrise-bot-release\TecAdRiseBot Setup 0.1.7.exe` |

Settings → Updates fetches `latest.json` and compares `version` to `package.json` / `app.getVersion()`. Next ship is **0.1.8**.

0.1.7 is BYOK MCP search/execute (no full tool-schema dump), live used-tool labels, thinking kept across tool rounds, host list_dir/read_file/write_file/shell, no 24-round cap, OpenRouter 429 wait, and a Custom BYOK preset. Keys stay in `secrets.bin`.

| Paths | |
| --- | --- |
| Repo | `C:\TecAdRise\projects-git\TecAdRiseBot` |
| Remote | `https://github.com/tecadrise-ai/TecAdRiseBot.git` |
| Branch | `master` |
| Commit prefix | `V03:` |
| Binaries folder | `C:\TecAdRise\tecadrise-bot-release\` |
| VPS files | `/var/www/TecAdRise/downloads/tecadrisebot/` (not inside `client/build`) |
| App id | `com.tecadrise.bot` |

Dev work stays `npm run dev`. Do not iterate on a packaged exe.

---

## Version control (required before any exe)

1. Working tree **clean**.
2. Bump `"version"` in `package.json`. If `TecAdRiseBot Setup 0.1.4.exe` already exists, **do not build 0.1.4 again**.
3. Commit on `master`: `V03: 0.1.7 — …`
4. Annotated tag **on that commit**:

```bat
git tag -a v0.1.7 -m "TecAdRiseBot 0.1.7"
```

5. With VPS env vars set (below), `python scripts/publish-release.py` pushes `master` and the tag, then uploads. If you build by hand, push both **before** the exe leaves this PC:

```bat
git push origin master
git push origin v0.1.7
```

`latest.json` fields `version`, `gitTag`, `gitCommit`, `sha256`, `setupUrl` must match the GitHub tag.

---

## One command (preferred)

Clean `master`, `package.json` version = tag `v<version>` = HEAD:

```bat
cd /d C:\TecAdRise\projects-git\TecAdRiseBot
python scripts/publish-release.py
```

That script:

1. Refuses dirty git, wrong branch, or a tag that is not HEAD
2. `git push origin master` and `git push origin v<version>`
3. Builds NSIS + unpacked dir into `C:\TecAdRise\tecadrise-bot-release\`
4. SHA-256 of the Setup exe
5. Uploads `TecAdRiseBot-Setup-<version>.exe`, `.sha256`, and `latest.json` to `/var/www/TecAdRise/downloads/tecadrisebot/`
6. Ensures nginx serves `/downloads/tecadrisebot/` (this tree is **not** wiped by a website rebuild)

VPS login is **not** in this repo. Set these on the machine that runs the script (`pip install paramiko`):

| Env var | Required | What it is |
| --- | --- | --- |
| `TECADRISE_VPS_HOST` | yes | SSH host (no default) |
| `TECADRISE_VPS_USER` | yes | SSH user (no default) |
| `TECADRISE_VPS_KEY` | one of key/password | Path to an SSH **private** key |
| `TECADRISE_VPS_PASSWORD` | fallback | Password if `TECADRISE_VPS_KEY` is unset |

Prefer the key. The script uses `RejectPolicy`: unknown hosts are refused. Once, from that PC:

```bat
ssh -o StrictHostKeyChecking=ask USER@HOST
```

Accept the host key so it lands in `~/.ssh/known_hosts`, then run `publish-release.py`.

Already built:

```bat
python scripts/publish-release.py --skip-build --exe "C:\TecAdRise\tecadrise-bot-release\TecAdRiseBot Setup 0.1.7.exe"
```

---

## Manual Windows build

Node **≥ 22.13**. Close TecAdRiseBot and anything locking `win-unpacked`. Default `npm run dist` writes repo `release\` and can `EPERM`.

```bat
cd /d C:\TecAdRise\projects-git\TecAdRiseBot
npm run build
npx electron-builder --win nsis dir --config.directories.output=C:/TecAdRise/tecadrise-bot-release
```

Zip:

```powershell
$ver = (Get-Content C:\TecAdRise\projects-git\TecAdRiseBot\package.json | ConvertFrom-Json).version
$out = "C:\TecAdRise\tecadrise-bot-release"
Compress-Archive -Path "$out\win-unpacked\*" -DestinationPath "$out\TecAdRiseBot-$ver-win-unpacked.zip" -Force
```

Leave older Setup files in place.

---

## Icon

- `resources/tecadrisebot-v2.ico` must be classic **BMP/DIB** (not PNG-only). Rebuild: `python scripts/write-win-ico.py`
- `extraResources` copies it next to the asar as `win-unpacked\resources\tecadrisebot-v2.ico`
- `build.nsis.installerIcon` stamps the Setup.exe file icon

---

## Website product page (separate from the exe)

The product page fetches `latest.json` for the Download button. Do not use a whole-tree website deploy to publish the installer. The installer is only `publish-release.py`.

If the **page** (not the exe) changed: commit that page in the website repo, push, then rebuild the site on the VPS. Do not copy the exe into a static `downloads` folder under the site build. Confirm `/var/www/TecAdRise/downloads/tecadrisebot/latest.json` still exists after a site build.

---

## Checklist

- [ ] New `package.json` version (not 0.1.6)
- [ ] `README.md` version badge, features, screenshots and commands match what ships
- [ ] GitHub About description and topics updated if the feature set changed (`gh repo edit tecadrise-ai/TecAdRiseBot --description "..." --add-topic ...`)
- [ ] Commit `V03: <version> — …` on `master`
- [ ] Tag `v<version>` on **that** commit
- [ ] `TECADRISE_VPS_HOST`, `TECADRISE_VPS_USER`, and `TECADRISE_VPS_KEY` (or `TECADRISE_VPS_PASSWORD`) set
- [ ] `python scripts/publish-release.py`
- [ ] `latest.json` `version` / `gitCommit` / `sha256` match the tag
- [ ] GitHub `tree/<gitCommit>` is this source
- [ ] Settings → Updates shows the new version
- [ ] Product page Download is the same file
- [ ] Copy this file to the local binaries folder as `RELEASE.md` so it matches git

Never put hosts, IPs, usernames, passwords, keys or local private paths in public files.
