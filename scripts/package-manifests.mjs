// Rewrites the Homebrew cask and the winget manifests from a published release.
//   node scripts/package-manifests.mjs 0.6.2
import { writeFileSync } from "node:fs";

const REPO = "himanshu-systems/nats-studio";
const ID = "HimanshuSystems.NATSStudio";
// Not the newest: an older winget rejects a schema it does not know.
const SCHEMA = "1.10.0";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("usage: package-manifests.mjs <version>, e.g. 0.6.2");

const token = process.env.GITHUB_TOKEN;
const res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/v${version}`, {
  headers: token ? { authorization: `Bearer ${token}` } : {},
});
if (!res.ok) throw new Error(`release v${version}: HTTP ${res.status} (is it published?)`);
const release = await res.json();

const asset = (name) => {
  const found = release.assets.find((a) => a.name === name);
  if (!found?.digest?.startsWith("sha256:")) throw new Error(`release v${version} has no checksum for ${name}`);
  return { url: found.browser_download_url, sha256: found.digest.slice("sha256:".length) };
};
const arm = asset(`NATS.Studio_${version}_aarch64.dmg`);
const intel = asset(`NATS.Studio_${version}_x64.dmg`);
const windows = asset(`NATS.Studio_${version}_x64-setup.exe`);

writeFileSync(
  "Casks/nats-studio.rb",
  `# Written by scripts/package-manifests.mjs; change that, not this file.
cask "nats-studio" do
  arch arm: "aarch64", intel: "x64"

  version "${version}"
  sha256 arm:   "${arm.sha256}",
         intel: "${intel.sha256}"

  url "https://github.com/${REPO}/releases/download/v#{version}/NATS.Studio_#{version}_#{arch}.dmg",
      verified: "github.com/${REPO}/"
  name "NATS Studio"
  desc "Desktop GUI for NATS and JetStream"
  homepage "https://nats.studio/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on :macos

  app "NATS Studio.app"

  zap trash: [
    "~/Library/Application Support/io.natsstudio.app",
    "~/Library/Caches/io.natsstudio.app",
    "~/Library/Preferences/io.natsstudio.app.plist",
    "~/Library/Saved Application State/io.natsstudio.app.savedState",
    "~/Library/WebKit/io.natsstudio.app",
  ]

  caveats <<~EOS
    NATS Studio is not code-signed yet, so macOS blocks it the first time.
    Open it once, then choose Open Anyway in System Settings > Privacy & Security.
    If macOS says the app is damaged, run:
      xattr -cr "/Applications/NATS Studio.app"
  EOS
end
`,
);

const manifest = (type, body) => `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${SCHEMA}.schema.json

PackageIdentifier: ${ID}
PackageVersion: ${version}
${body}ManifestType: ${type}
ManifestVersion: ${SCHEMA}
`;

writeFileSync(`deploy/winget/${ID}.yaml`, manifest("version", "DefaultLocale: en-US\n"));
writeFileSync(
  `deploy/winget/${ID}.installer.yaml`,
  manifest(
    "installer",
    `InstallerType: nullsoft
Scope: user
UpgradeBehavior: install
ReleaseDate: ${release.published_at.slice(0, 10)}
AppsAndFeaturesEntries:
- DisplayName: NATS Studio
  Publisher: natsstudio
  ProductCode: NATS Studio
Installers:
- Architecture: x64
  InstallerUrl: ${windows.url}
  InstallerSha256: ${windows.sha256.toUpperCase()}
`,
  ),
);
writeFileSync(
  `deploy/winget/${ID}.locale.en-US.yaml`,
  manifest(
    "defaultLocale",
    `PackageLocale: en-US
Publisher: Himanshu Systems
PublisherUrl: https://github.com/himanshu-systems
PublisherSupportUrl: https://github.com/${REPO}/issues
PackageName: NATS Studio
PackageUrl: https://nats.studio
License: MIT
LicenseUrl: https://github.com/${REPO}/blob/v${version}/LICENSE
ShortDescription: Desktop GUI for NATS and JetStream.
Description: >-
  An independent, open-source desktop app to connect to NATS, publish and
  subscribe, and manage JetStream streams, consumers, Key-Value and Object Store.
Moniker: nats-studio
Tags:
- jetstream
- messaging
- nats
- pubsub
ReleaseNotesUrl: https://github.com/${REPO}/releases/tag/v${version}
`,
  ),
);
console.log(`Wrote the cask and winget manifests for ${version}.`);
