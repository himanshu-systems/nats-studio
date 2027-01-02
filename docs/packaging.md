# Homebrew and winget

After publishing a release, update both from its files, then commit the result:

```bash
node scripts/package-manifests.mjs 0.6.2
```

Pushing the change runs the **Packages** workflow, which installs both on real
macOS and Windows machines.

## Homebrew

This repository is its own tap (`Casks/nats-studio.rb`), so a change is live once
it is on `main`.

## winget

winget's list lives in Microsoft's repository, so each version is sent there.
On a Windows computer, from a copy of this repository:

```powershell
winget install wingetcreate
wingetcreate submit --prtitle "New version: HimanshuSystems.NATSStudio 0.6.2" deploy\winget
```

It asks you to sign in to GitHub and opens a pull request. The first time, a bot
asks you to accept Microsoft's contributor agreement. After Microsoft merges it,
`winget install HimanshuSystems.NATSStudio` works for everyone.
