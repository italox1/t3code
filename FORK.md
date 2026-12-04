# T3 Code (Italo)

This fork ships its own desktop app, **T3 Code (Italo)**, for macOS (Apple silicon) and Windows (x64). It is upstream T3 Code plus the model picker feature in `feat/model-picker-usage-resets`, and it keeps updating itself as upstream moves.

## Branches

| Branch                           | Holds                                                                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feat/model-picker-usage-resets` | The feature only, on top of upstream `main`. This is what goes upstream as a pull request.                                                         |
| `fork/release`                   | Upstream `main` plus the release infrastructure (this file, the workflow, the build knobs). The repository's default branch, so its schedule runs. |
| `main`                           | Untouched copy of upstream.                                                                                                                        |

## How a release is made

[`.github/workflows/fork-release.yml`](.github/workflows/fork-release.yml) runs every 6 hours, on every push to `fork/release`, and by hand (`gh workflow run fork-release.yml -R italox1/t3code`, add `-f force=true` to rebuild unchanged inputs).

1. **Prepare** reads upstream `main` and both fork branches. If all three match the `fork-release-inputs:` line of the latest release, it stops. Otherwise it merges the feature branch and then `fork/release` onto upstream `main`. A conflict fails the run and opens (or comments on) the issue **fork-release: upstream conflict**. The next clean run closes it.
2. **macOS arm64** and **Windows x64** rebuild the same merge and run `scripts/build-desktop-artifact.ts` with:
   - `T3CODE_DESKTOP_APP_ID=com.t3tools.t3code.italo` and `T3CODE_DESKTOP_PRODUCT_NAME="T3 Code (Italo)"`, so it installs beside the official app;
   - `T3CODE_DESKTOP_UPDATE_REPOSITORY=italox1/t3code`, so the `app-update.yml` inside the app points the updater at this repository's releases;
   - no Apple or Azure signing. macOS is signed with the fork's own certificate (see below).
3. **Publish** creates the release `v<version>`, marked latest, with the installers, the zip, the blockmaps, and the updater files `nightly-mac.yml` and `nightly.yml`. It then points the `update-feed` release's `nightly.json` at it. Never delete `update-feed`.

### Version numbers

A build is versioned `X.Y.Z-nightly.YYYYMMDD.N` from upstream's newest nightly, with `N = upstream run number × 10000 + this workflow's run number`. For example, upstream `0.1.14-nightly.20261204.5690` becomes `0.1.14-nightly.20261204.56900012`. Both run numbers only grow, so every fork build sorts above the previous one and above the upstream nightly it started from.

The shape matters. The app treats only `X.Y.Z-nightly.YYYYMMDD.N` as a nightly build, and the updater only considers tags that parse as semver with `nightly` as the first prerelease identifier. A `fork-v…` tag or a `.fork.N` suffix would be skipped.

### What the app does

The app checks this repository's releases on the **Nightly** update channel, which is the default for these builds. It reads `releases.atom` and the `update-feed` pointer, then downloads `nightly-mac.yml` or `nightly.yml` from the newest release. Desktop settings are shared with the official app, so if you choose **Stable** there, this app finds no updates until you switch back to Nightly.

## Install

Download from [the latest release](https://github.com/italox1/t3code/releases/latest).

**macOS.** Open `T3-Code-<version>-arm64.dmg` and drag the app to Applications. The app is not notarized, so macOS blocks the first open. Run this once:

```sh
xattr -dr com.apple.quarantine "/Applications/T3 Code (Italo).app"
```

Or open it, then choose **Open Anyway** in System Settings → Privacy & Security. Later updates install on their own.

**Windows.** Run `T3-Code-<version>-x64.exe`. The installer is unsigned, so SmartScreen warns: choose **More info → Run anyway**. Later updates install on their own.

The fork and the official app share `~/.t3` and their app data folder. Run one at a time.

## macOS updates and the signing certificate

Squirrel.Mac, which installs updates on macOS, accepts a new version only if it satisfies the running app's designated requirement. An ad hoc signed app's requirement is its own code hash, so no later build can ever satisfy it. This fork therefore signs every macOS build with one self-signed certificate. The requirement is then the same for every build:

```
identifier "com.t3tools.t3code.italo" and certificate leaf = H"0a5d322298095f4fa3642443d8f8ee123825e539"
```

Keychain "Always Allow" answers and macOS privacy permissions also survive updates, because they key on that requirement too.

The certificate is stored in the repository secrets `FORK_MAC_SIGNING_P12` (base64 PKCS#12) and `FORK_MAC_SIGNING_PASSWORD`. electron-builder only picks Apple-issued identities, so the build hands it the app as ad hoc and [`scripts/sign-macos.ts`](scripts/sign-macos.ts) signs it with `T3CODE_DESKTOP_MAC_SIGN_IDENTITY`, without the hardened runtime or a timestamp. The macOS job fails rather than publish a build that installed apps could not update to.

To replace the certificate (lost or expired, valid until 2046), generate a new one and set both secrets. The first update after that fails the check, so reinstall once from the DMG.

```sh
openssl req -x509 -newkey rsa:3072 -sha256 -days 7300 -nodes -keyout key.pem -out cert.pem \
  -subj "/CN=T3 Code Fork Code Signing" -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" -addext "basicConstraints=critical,CA:false"
openssl rand -hex 24 > p12pass.txt
# -legacy algorithms, because macOS `security import` cannot read OpenSSL 3's defaults.
openssl pkcs12 -export -legacy -inkey key.pem -in cert.pem -name "T3 Code Fork Code Signing" \
  -out cert.p12 -passout file:p12pass.txt -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
base64 -i cert.p12 | gh secret set FORK_MAC_SIGNING_P12 -R italox1/t3code
gh secret set FORK_MAC_SIGNING_PASSWORD -R italox1/t3code < p12pass.txt
```

## When a run reports a conflict

Rebase the branch that conflicts onto upstream and push it. The push to `fork/release`, or the next scheduled run, builds again.

```sh
git fetch upstream
git switch feat/model-picker-usage-resets   # or fork/release
git rebase upstream/main
git push --force-with-lease origin HEAD
```

## When upstream merges the feature

Upstream usually squash-merges, so merging the old feature commits again would conflict or duplicate them.

- **To keep using the fork** (for the next feature, say): point the feature branch at upstream so merging it changes nothing, with `git push --force origin upstream/main:feat/model-picker-usage-resets`. Nothing else changes.
- **To go back to the official app:** install T3 Code (Nightly) from upstream (it reads the same data), uninstall T3 Code (Italo), and stop the builds with `gh workflow disable fork-release.yml -R italox1/t3code`. Old releases can be deleted, `update-feed` last.

## Known limits

- No `t3` CLI archives or npm package are published, so remote environments are not updated to fork versions.
- On Windows the app still registers the official app's notification ID (`com.t3tools.t3code`).
- GitHub pauses scheduled workflows after 60 days without a commit to the repository. Re-enable it in the Actions tab.
