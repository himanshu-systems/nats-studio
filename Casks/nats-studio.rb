# Written by scripts/package-manifests.mjs; change that, not this file.
cask "nats-studio" do
  arch arm: "aarch64", intel: "x64"

  version "0.6.2"
  sha256 arm:   "3f3f8d9331e37c9c7c3e049e68c2fcce2368380a1a839fe8fb7bb54b02902775",
         intel: "c412bc67ebc463b5b0f0b60d10e960fe0699fefea8e4d4bbca75ac6aa7988964"

  url "https://github.com/himanshu-systems/nats-studio/releases/download/v#{version}/NATS.Studio_#{version}_#{arch}.dmg",
      verified: "github.com/himanshu-systems/nats-studio/"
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
