import { cliVersionAtLeast } from "./plans";

/**
 * The one way a computer gets its coding CLIs (ADR 0228 §6): pure data, served by the server to every runner
 * (`clis.pins`, `CLI_COPIES_PROTOCOL`) and built into the runner for an older server or none. For each CLI, one
 * version and each system's build at the vendor's own address, with the vendor's hash of it (or, where the vendor
 * publishes none, the one we took when pinning it). A runner runs the person's own copy at this version or newer;
 * otherwise it fetches this build on demand, checks the hash, keeps it in its own folder and runs that one, never
 * touching the person's. `scripts/cli-pins.ts` rewrites the list from the vendors' latest stable releases (the
 * `cli-pins` workflow, daily, as a pull request).
 */
/**
 * The seven coding CLIs, and Git for Windows' portable build (`git`), which Claude Code needs on Windows for its shell
 * (Git Bash) and the runner fetches like a CLI there.
 */
export type PinCli = "claude" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin" | "git";

export const PIN_CLIS: readonly PinCli[] = [
  "claude",
  "codex",
  "cursor",
  "opencode",
  "grok",
  "antigravity",
  "devin",
  "git",
];

/** A system the runner fetches for: `<os>-<cpu>`, `-musl` on a Linux with musl's libc. */
export type PinPlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-x64"
  | "linux-arm64"
  | "linux-x64-musl"
  | "linux-arm64-musl"
  | "win32-x64"
  | "win32-arm64";

export const PIN_PLATFORMS: readonly PinPlatform[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "win32-x64",
  "win32-arm64",
];

export interface CliBuild {
  /** The vendor's own https address of this build. */
  url: string;
  hash: { algorithm: "sha256" | "sha512"; value: string };
  /** `file`: the download is the program itself; else an archive unpacked into the copy's folder. */
  archive: "file" | "tar.gz" | "zip";
  /** Leading folders dropped while unpacking (a package whose files sit under one top folder). */
  strip?: number;
  /** The program, relative to the copy's folder (the file's own name for `file`). */
  executable: string;
  /**
   * Files the program is started with, before its own arguments, relative to the copy's folder: Cursor's Windows
   * package is `node.exe` and its `index.js` (its `.cmd` launcher goes through cmd.exe and PowerShell, whose command
   * line is too short for a prompt and requotes it).
   */
  launch?: string[];
  /**
   * The program is made from this file of the package after unpacking (a copy): MinGit ships GNU bash as
   * `usr/bin/sh.exe` only, and bash started as `sh` runs in POSIX mode.
   */
  from?: string;
}

export interface CliPin {
  version: string;
  builds: Partial<Record<PinPlatform, CliBuild>>;
}

export type CliPins = Record<PinCli, CliPin>;

/**
 * What keeps each CLI from updating itself while the runner runs it, set on every process the runner starts: a copy
 * that replaced itself mid-turn would no longer be the one checked, and the person's own updates through its own
 * updater, outside agentes.chat.
 */
export const CLI_NO_SELF_UPDATE: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "true",
  GROK_DISABLE_AUTOUPDATER: "1",
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
};

const sha256 = (value: string) => ({ algorithm: "sha256" as const, value });
const sha512 = (value: string) => ({ algorithm: "sha512" as const, value });

/**
 * Sources: Claude Code's `manifest.json` per version (sha256, what its installer checks); Codex's release
 * `codex-package_SHA256SUMS` (its Linux packages are musl builds, run on any libc); OpenCode's release assets' sha256;
 * Cursor's and Grok's builds, which come with no published hash, hashed when pinned; the Antigravity CLI's manifests
 * per platform, the ones its installers read (sha512); the Devin CLI's `manifest.json`, the one its installer reads
 * (sha256); MinGit's release assets' sha256. Six of the seven have a build for Windows (ADR 0228 §6); the Devin CLI's
 * Windows builds are left out, since there it doesn't read an account's folder as its home (ADR 0253), and a computer
 * brain with no build for a system doesn't run there (`brainRunsOn`). No build: the runner can't fetch that CLI there
 * and the apps say so (`cli_outdated`, `not_installed`).
 */
export const CLI_PINS: CliPins = {
  claude: {
    version: "2.1.345",
    builds: {
      "darwin-arm64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/darwin-arm64/claude",
        hash: sha256("5aa4a299fe6fc9d03003c1e98684b2f27ccb9ebf0f29fd0467e98eacd5ab737c"),
        archive: "file",
        executable: "claude",
      },
      "darwin-x64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/darwin-x64/claude",
        hash: sha256("5e2e7f0ef52ea7de1d9e5442f23e9a2e5591ce534f29dc4aba4539629c4668f9"),
        archive: "file",
        executable: "claude",
      },
      "linux-x64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/linux-x64/claude",
        hash: sha256("ae700e8ead0ca546017716bb07d708b13647de63e0cb9218eed14f3ec59139d6"),
        archive: "file",
        executable: "claude",
      },
      "linux-arm64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/linux-arm64/claude",
        hash: sha256("15c947b38f057fae24a172a02f236e5d08dab8377f2c7b152c41905f59975ac1"),
        archive: "file",
        executable: "claude",
      },
      "linux-x64-musl": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/linux-x64-musl/claude",
        hash: sha256("9e126c423aca75b454ee768e5031b9457a490f6efc0e65177270b5be1d7f3ae1"),
        archive: "file",
        executable: "claude",
      },
      "linux-arm64-musl": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/linux-arm64-musl/claude",
        hash: sha256("3040a189f7deb9aa8b3b7736479083e78614e676e8031d62d61c62fcf77948a8"),
        archive: "file",
        executable: "claude",
      },
      "win32-x64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/win32-x64/claude.exe",
        hash: sha256("80e6fb7edc7adc550fb0845e47e0b260ab1b94bd7a32c12e501966723a0da6e2"),
        archive: "file",
        executable: "claude.exe",
      },
      "win32-arm64": {
        url: "https://downloads.claude.ai/claude-code-releases/2.1.345/win32-arm64/claude.exe",
        hash: sha256("90d5dbb0a8d3f822da7b17703a11161c9d65db2ec8578c3c2086622b744387de"),
        archive: "file",
        executable: "claude.exe",
      },
    },
  },
  codex: {
    version: "0.177.4",
    builds: {
      "darwin-arm64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-aarch64-apple-darwin.tar.gz",
        hash: sha256("3bde8796924a26ba7a424aca76c739634bad495517d605b712dbf0a1c565c32c"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "darwin-x64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-apple-darwin.tar.gz",
        hash: sha256("2e2ab7331ff23b58c2cb3a16d9e8b63ffdafe67f206b81b8f82702b06551f18b"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-x64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-unknown-linux-musl.tar.gz",
        hash: sha256("5723c51c71532ed4b14f842a1378b1662ec893164613f639aa61a6bdb13248e9"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-x64-musl": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-unknown-linux-musl.tar.gz",
        hash: sha256("5723c51c71532ed4b14f842a1378b1662ec893164613f639aa61a6bdb13248e9"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-arm64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-aarch64-unknown-linux-musl.tar.gz",
        hash: sha256("708fa553af00bb0ced3695b4d461517a27274aa95bb0d4431061e71f962c0f94"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "linux-arm64-musl": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-aarch64-unknown-linux-musl.tar.gz",
        hash: sha256("708fa553af00bb0ced3695b4d461517a27274aa95bb0d4431061e71f962c0f94"),
        archive: "tar.gz",
        executable: "bin/codex",
      },
      "win32-x64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-pc-windows-msvc.tar.gz",
        hash: sha256("16e5d6075f1df947e1df994eef322f18b5fadba095ea61ad60b70d4553c8526a"),
        archive: "tar.gz",
        executable: "bin/codex.exe",
      },
      "win32-arm64": {
        url: "https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-aarch64-pc-windows-msvc.tar.gz",
        hash: sha256("67576390350bd029e3f7345a632eb777cde1ee2ac09c358a1fb0131b606410b0"),
        archive: "tar.gz",
        executable: "bin/codex.exe",
      },
    },
  },
  cursor: {
    version: "2026.12.14-b001b4d",
    builds: {
      "darwin-arm64": {
        url: "https://downloads.cursor.com/lab/2026.12.14-b001b4d/darwin/arm64/agent-cli-package.tar.gz",
        hash: sha256("23c21bdaf34b44f902d3635c0fd0219917327404dc783ee186afe893700ad797"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "darwin-x64": {
        url: "https://downloads.cursor.com/lab/2026.12.14-b001b4d/darwin/x64/agent-cli-package.tar.gz",
        hash: sha256("d8b4bd47b296c5c2ea18f8df0fc2faa323716ab1edfb20c07f17088fec712383"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "linux-x64": {
        url: "https://downloads.cursor.com/lab/2026.12.14-b001b4d/linux/x64/agent-cli-package.tar.gz",
        hash: sha256("0459f82c985ffd352d80fcdcfd0bd2eb2e7b6de430a99d18e836d4b8c0581aa0"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "linux-arm64": {
        url: "https://downloads.cursor.com/lab/2026.12.14-b001b4d/linux/arm64/agent-cli-package.tar.gz",
        hash: sha256("4a99db73671746d5d16e57fec9e99dfdbd3ec93b70282006f3aee45316328f7e"),
        archive: "tar.gz",
        strip: 1,
        executable: "cursor-agent",
      },
      "win32-x64": {
        url: "https://downloads.cursor.com/lab/2026.12.14-b001b4d/windows/x64/agent-cli-package.zip",
        hash: sha256("e380ef844471c47a04de491cfe5fa3075c358bb55864efc9ce041b86df11836b"),
        archive: "zip",
        strip: 1,
        executable: "node.exe",
        launch: ["index.js"],
      },
      "win32-arm64": {
        url: "https://downloads.cursor.com/lab/2026.12.14-b001b4d/windows/arm64/agent-cli-package.zip",
        hash: sha256("6f0b87f1a54a402daa17bfe00be788dfa7274889258eaeb65122821708a9763e"),
        archive: "zip",
        strip: 1,
        executable: "node.exe",
        launch: ["index.js"],
      },
    },
  },
  opencode: {
    version: "2.5.1",
    builds: {
      "darwin-arm64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-darwin-arm64.zip",
        hash: sha256("f24bb17c7176a9064827b5098d953583aed4df89b01432ae99abfe3e6068e5ca"),
        archive: "zip",
        executable: "opencode",
      },
      "darwin-x64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-darwin-x64.zip",
        hash: sha256("efc0f085c91830c1de26c9022b1e0f4e620695a66f0ff4dc6070afa0236d14a2"),
        archive: "zip",
        executable: "opencode",
      },
      "linux-x64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-x64.tar.gz",
        hash: sha256("44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "linux-arm64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-arm64.tar.gz",
        hash: sha256("6afc1b953127381518082622e338aec53d4f11f4840d99c3123e3b8845f23372"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "linux-x64-musl": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-x64-musl.tar.gz",
        hash: sha256("f63eb18f629813fa5a79585c054964bbb85d28423a70ca2602d1949b43c16ed2"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "linux-arm64-musl": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-linux-arm64-musl.tar.gz",
        hash: sha256("befa94dd732dbb13cfc10c01bb5c84cba25885ee82b4fa8edf656d6958ff96d7"),
        archive: "tar.gz",
        executable: "opencode",
      },
      "win32-x64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-windows-x64.zip",
        hash: sha256("0072544b2a8bc9c8abbd866c7989bf41e70e8ff003b077acec8edbe63e7fe430"),
        archive: "zip",
        executable: "opencode.exe",
      },
      "win32-arm64": {
        url: "https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-windows-arm64.zip",
        hash: sha256("a541edc0d6fd12d8ce5c3c768edbbeb92810dc0bb7b56e44b7909a2f3b8f759c"),
        archive: "zip",
        executable: "opencode.exe",
      },
    },
  },
  grok: {
    version: "1.0.112",
    builds: {
      "darwin-arm64": {
        url: "https://x.ai/cli/grok-1.0.112-macos-aarch64",
        hash: sha256("ac589c5944722f099731e54e6e8ed13964c87a84440efc97fe7a73105c04dbd0"),
        archive: "file",
        executable: "grok",
      },
      "darwin-x64": {
        url: "https://x.ai/cli/grok-1.0.112-macos-x86_64",
        hash: sha256("7216ae4fbdde3ed0aac383c7857e672d4b2e1e2425b1b41038967cfe5b45d75b"),
        archive: "file",
        executable: "grok",
      },
      "linux-x64": {
        url: "https://x.ai/cli/grok-1.0.112-linux-x86_64",
        hash: sha256("ceafd11e39f97a608b7ff467bc7830a4f2102ae5ca2465445f032c12e2233145"),
        archive: "file",
        executable: "grok",
      },
      "linux-arm64": {
        url: "https://x.ai/cli/grok-1.0.112-linux-aarch64",
        hash: sha256("9c6df4f65f27989298260b52bc206404472b2b878b803cf094115fbac07b9d27"),
        archive: "file",
        executable: "grok",
      },
      "win32-x64": {
        url: "https://x.ai/cli/grok-1.0.112-windows-x86_64.exe",
        hash: sha256("9cd389579967435c9275ce39557fdd8d90bb297cc80e994468b01b5b3f0acb3f"),
        archive: "file",
        executable: "grok.exe",
      },
      "win32-arm64": {
        url: "https://x.ai/cli/grok-1.0.112-windows-aarch64.exe",
        hash: sha256("5fc439b9422fc204349e21acd1374923e5c9798d5e06cae0ce238dbb8bbdddaf"),
        archive: "file",
        executable: "grok.exe",
      },
    },
  },
  antigravity: {
    version: "1.5.30",
    builds: {
      "darwin-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-arm/cli_mac_arm64.tar.gz",
        hash: sha512("e6fcb2c45c73fb3865dd7e15c41a42d93c2d20133dd99899f74e369f9e2580a40cd42b231c047948e2d41aef7400808a6a64b65002a321a5ae330f6c64c039c6"),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "darwin-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-x64/cli_mac_x64.tar.gz",
        hash: sha512("8ac994f0f24e0817e5641ebfd51517d392f629570f8462cbdbc08a26df79609bdc939806670ce1e10fa0dd44d1e26f528b85f4fffd3b5812088cca99cbfadfec"),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64/cli_linux_x64.tar.gz",
        hash: sha512("de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868"),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm/cli_linux_arm64.tar.gz",
        hash: sha512("9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83"),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-x64-musl": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64-musl/cli_linux_x64_musl.tar.gz",
        hash: sha512("a0e4dca2cfb9b745bc8ece3724529438ab9ec970b316c97d4765e0bee8d018425d466892d5e31e415615849143858a9cd0935ebfdfb4a295ccc9e8bd1562ba6c"),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "linux-arm64-musl": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
        hash: sha512("5bd84a425bcf2a6c7491c741ba26cf2446f121912ee5bbb484cb45413a72d66da0461defe6f26798460ea9e02aae43fec8ed34e507a719eb594d5d95d3398c7b"),
        archive: "tar.gz",
        executable: "antigravity",
      },
      "win32-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-x64/cli_windows_x64.exe",
        hash: sha512("734b2590ffa9b23b9f8a0e8328d9a74ed0daa9f46e6552c3abdc945827365235e4323d7d4d782c8e748d4653cba4763bef5b29c881c62e7022b2cf5ccee4d31d"),
        archive: "file",
        executable: "agy.exe",
      },
      "win32-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-arm/cli_windows_arm64.exe",
        hash: sha512("835ab6307b474dbf91a449461304f5200349c8100bf2079fffd1e63f3ee5502b74c10392d869a45395219375768714a77eade61317ab01fd4b51989c93524b99"),
        archive: "file",
        executable: "agy.exe",
      },
    },
  },
  devin: {
    version: "3000.17.20",
    builds: {
      "darwin-arm64": {
        url: "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-aarch64-apple-darwin.tar.gz",
        hash: sha256("3d3d5e31f123eaa31f856cd4eeefa4ebf924642ccc58ad199ba2dc39d8337bce"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "darwin-x64": {
        url: "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-x86_64-apple-darwin.tar.gz",
        hash: sha256("763534d55761bf8b6587f38acb21fca0dcbd4029c950d2af428d7229b05fb811"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-x64": {
        url: "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-x86_64-unknown-linux.tar.gz",
        hash: sha256("a78743a1469192f4d747a6bda4b20781b86d1c7820a4f85012eccb0e11edec18"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-arm64": {
        url: "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-aarch64-unknown-linux.tar.gz",
        hash: sha256("5d029c66ba12c87b300fb3b5b1635959a1afde421f2e7925d2857cf770a63125"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-x64-musl": {
        url: "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-x86_64-unknown-linux.tar.gz",
        hash: sha256("a78743a1469192f4d747a6bda4b20781b86d1c7820a4f85012eccb0e11edec18"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
      "linux-arm64-musl": {
        url: "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-aarch64-unknown-linux.tar.gz",
        hash: sha256("5d029c66ba12c87b300fb3b5b1635959a1afde421f2e7925d2857cf770a63125"),
        archive: "tar.gz",
        executable: "bin/devin",
      },
    },
  },
  // Git for Windows' portable build (github.com/git-for-windows/git releases, their sha256), on Windows only: Claude
  // Code's shell there is Git Bash.
  git: {
    version: "2.56.1",
    builds: {
      "win32-x64": {
        url: "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip",
        hash: sha256("4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd"),
        archive: "zip",
        executable: "usr/bin/bash.exe",
        from: "usr/bin/sh.exe",
      },
      "win32-arm64": {
        url: "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-arm64.zip",
        hash: sha256("96571e442e90523a90e5fd8661b4c4e43bc192910f3c6db938816e6955b4cc8c"),
        archive: "zip",
        executable: "usr/bin/bash.exe",
        from: "usr/bin/sh.exe",
      },
    },
  },
};

/** This system's name in the pins (`darwin-arm64`, `linux-x64-musl`…); null: a system no CLI is pinned for. */
export function pinPlatformOf(platform: string, arch: string, musl: boolean): PinPlatform | null {
  const cpu = arch === "x64" || arch === "amd64" ? "x64" : arch === "arm64" || arch === "aarch64" ? "arm64" : null;
  if (!cpu) return null;
  if (platform === "darwin") return `darwin-${cpu}`;
  if (platform === "linux") return musl ? `linux-${cpu}-musl` : `linux-${cpu}`;
  if (platform === "win32") return `win32-${cpu}`;
  return null;
}

/** The person's own copy runs when it is at the pinned version or newer (a line with no version never does). */
export const ownCopyServes = (pin: CliPin, versionLine: string | null | undefined) =>
  cliVersionAtLeast(versionLine, pin.version) === true;

const HEX = { sha256: /^[0-9a-f]{64}$/, sha512: /^[0-9a-f]{128}$/ } as const;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SAFE_PATH = /^(?!\/)(?!.*\.\.)[\w.@/-]{1,120}$/;

/**
 * A pin list as the runner takes it from the wire: https addresses only, a well-formed hash, a relative program path
 * with no `..`. A CLI or build that doesn't pass is left out; null when nothing does.
 */
export function parseCliPins(v: unknown): Partial<CliPins> | null {
  if (!isObj(v)) return null;
  const out: Partial<CliPins> = {};
  for (const cli of PIN_CLIS) {
    const pin = v[cli];
    if (!isObj(pin) || typeof pin.version !== "string" || !/^[\w.+-]{1,60}$/.test(pin.version)) continue;
    if (!isObj(pin.builds)) continue;
    const builds: CliPin["builds"] = {};
    for (const platform of PIN_PLATFORMS) {
      const b = pin.builds[platform];
      if (!isObj(b) || typeof b.url !== "string" || !b.url.startsWith("https://") || b.url.length > 500) continue;
      const hash = b.hash;
      if (!isObj(hash) || (hash.algorithm !== "sha256" && hash.algorithm !== "sha512")) continue;
      if (typeof hash.value !== "string" || !HEX[hash.algorithm].test(hash.value)) continue;
      if (b.archive !== "file" && b.archive !== "tar.gz" && b.archive !== "zip") continue;
      if (typeof b.executable !== "string" || !SAFE_PATH.test(b.executable)) continue;
      const strip = typeof b.strip === "number" && Number.isInteger(b.strip) && b.strip >= 0 && b.strip <= 3;
      const launch = b.launch;
      if (
        launch !== undefined &&
        !(
          Array.isArray(launch) &&
          launch.length <= 4 &&
          launch.every((f) => typeof f === "string" && SAFE_PATH.test(f))
        )
      ) {
        continue;
      }
      if (b.from !== undefined && (typeof b.from !== "string" || !SAFE_PATH.test(b.from))) continue;
      builds[platform] = {
        url: b.url,
        hash: { algorithm: hash.algorithm, value: hash.value },
        archive: b.archive,
        executable: b.executable,
        ...(strip ? { strip: b.strip as number } : {}),
        ...(Array.isArray(launch) && launch.length ? { launch: launch as string[] } : {}),
        ...(typeof b.from === "string" ? { from: b.from } : {}),
      };
    }
    if (Object.keys(builds).length) out[cli] = { version: pin.version, builds };
  }
  return Object.keys(out).length ? out : null;
}
