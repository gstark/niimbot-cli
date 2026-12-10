#!/usr/bin/env node
import fs from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    repo: { type: "string", default: "gstark/niimbot-cli" },
    "arm64-sha": { type: "string" },
    "x86-sha": { type: "string" },
    out: { type: "string" },
  },
});

const version = (values.version || "").replace(/^v/, "");
const repo = values.repo;
const arm64Sha = values["arm64-sha"];
const x86Sha = values["x86-sha"];

if (!version || !arm64Sha || !x86Sha) {
  process.stderr.write(
    "Usage: render-formula.mjs --version <semver> --arm64-sha <sha256> --x86-sha <sha256> [--repo owner/name] [--out path]\n"
  );
  process.exit(1);
}

const tag = `v${version}`;
const formula = `class Niimbot < Formula
  desc "Simple CLI tool to print text labels on a NiiMBOT D110 over Bluetooth"
  homepage "https://github.com/${repo}"
  version "${version}"
  license "MIT"

  depends_on :macos
  depends_on "node"

  on_macos do
    on_arm do
      url "https://github.com/${repo}/releases/download/${tag}/niimbot-${tag}-macos-arm64.tar.gz"
      sha256 "${arm64Sha}"
    end
    on_intel do
      url "https://github.com/${repo}/releases/download/${tag}/niimbot-${tag}-macos-x86_64.tar.gz"
      sha256 "${x86Sha}"
    end
  end

  livecheck do
    url :stable
    strategy :github_latest
  end

  def install
    libexec.install "src", "node_modules", "package.json"
    (bin/"niimbot").write <<~SH
      #!/bin/bash
      exec "#{Formula["node"].opt_bin}/node" "#{libexec}/src/cli.mjs" "$@"
    SH
  end

  def caveats
    <<~EOS
      Grant Bluetooth permission to your terminal app in:
        System Settings -> Privacy & Security -> Bluetooth

      Run \`niimbot scan\` to find your printer and \`niimbot config --printer <NAME>\` to save it.
    EOS
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/niimbot --version").strip
    output = shell_output("#{bin}/niimbot 'Hello World' --dry-run")
    assert_match "96x320px", output
  end
end
`;

if (values.out) {
  fs.writeFileSync(values.out, formula, "utf8");
} else {
  process.stdout.write(formula);
}
