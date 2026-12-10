<img src="assets/icon.svg" width="64" height="64" alt="">

# niimbot-cli

Simple CLI tool to send text to a NiiMBOT D110 (and other `@mmote/niimblue-node`-supported printers) over Bluetooth Low Energy and print a label.

## Install

### Homebrew

```bash
brew install gstark/tap/niimbot
```

### From source

```bash
npm install
# Optional: link `niimbot` globally
npm link
```

## Usage

### 1. Find your printer

```bash
niimbot scan
# Or show all nearby BLE devices (unfiltered)
niimbot scan --all
```

Save it as your default so you don't need `-p` every time:

```bash
niimbot config --printer D110_M-XXXXXXXXXX
```

*(If no default is configured, `niimbot` will auto-scan and pick the first D110 it finds.)*

### 2. Print a label

```bash
# Simple single-line label (defaults to 12x40mm)
niimbot "USB-C Cable"

# Bold, 2 copies
niimbot "USB-C Cable" --bold -c 2

# Multi-line label
niimbot "Kitchen\nCoffee Beans"

# From stdin
echo "Hello\nWorld" | niimbot -

# Custom label size (width x height in mm)
niimbot "Router" --size 15x30

# Preview without printing
niimbot "Test Label" --dry-run --preview label.png
```

### 3. Check printer status

```bash
niimbot info
```

## Options

| Flag | Description |
| --- | --- |
| `-p, --printer <name>` | BLE printer name or address (or `NIIMBOT_PRINTER` env var) |
| `-s, --size <WxH>` | Label size in mm (default: `12x40`) |
| `-c, --copies <n>` | Number of copies (default: `1`) |
| `-d, --density <1-5>` | Thermal print density |
| `--label-type <n>` | `1` gaps, `2` black mark, `3` continuous, `5` transparent |
| `--font <family>` | Font family (default: `Helvetica, Arial, sans-serif`) |
| `--font-size <px>` | Fixed font size in px (default: auto-fit) |
| `-b, --bold` | Bold text |
| `--align <pos>` | `left`, `center` (default), or `right` |
| `--margin <px>` | Margin in px (default: `12`) |
| `--no-wrap` | Disable automatic balanced line wrapping for long text |
| `--max-lines <n>` | Maximum lines when auto-wrapping (default: `4`) |
| `--vertical` | Print upright along the 12mm width instead of along the tape length |
| `--rotate <deg>` | Explicit rotation (`0`, `90`, `180`, `270`) |
| `--invert` | White text on black background |
| `--preview <path>` | Save the rendered 1-bit PNG |
| `--dry-run` | Render without connecting to the printer |
| `--debug` | Verbose BLE/protocol logging |

## Releasing

Tagging a version matching `package.json` triggers [`.github/workflows/release.yml`](.github/workflows/release.yml):

```bash
npm version 0.1.0 --no-git-tag-version   # update package.json if needed
git tag v0.1.0
git push origin main --tags
```

The workflow builds tested `macos-arm64` and `macos-x86_64` tarballs, publishes a GitHub Release with `checksums.txt` and `niimbot.rb`, and—if `HOMEBREW_TAP_TOKEN` is set in repository secrets with write access to `gstark/homebrew-tap`—automatically updates `Formula/niimbot.rb`.
