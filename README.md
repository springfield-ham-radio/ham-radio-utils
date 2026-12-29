# ham-radio-utils

Shared utilities for HamBench: memory-map codec, band plan, Callook license-class mapping, schema validation, protocol framing codec, and test helpers.

## Memory maps

Maps may declare `pageTable` to decode paged flash into a temporary logical buffer (decode only; encode leaves the raw image unchanged). `firstGroup`, typed `countFrom`, field `count`, `zoneBindings`, list `emptyWhen.equals`, `emptyWhen.offset`, and `bcd-tone` are allowed only with `pageTable`. `decodeRadioProgram()` fills `RadioProgram.zones` via `bindingsToZones()` when `zoneBindings` is set. `channelBindings.displayNumberOffset` shifts user-visible slot numbers through `memoryMapChannelDisplayLabel()` on any map. A config whose memory map uses the 18.15.0 additions should set `minApiVersion` to **18.15.0** (policy only; no new lint). See [memory-map.md](https://springfield-ham-radio.github.io/ham-radio-docs/developer/protocols/memory-map.html#paged-flash) and [ADR 0003](https://springfield-ham-radio.github.io/ham-radio-docs/developer/adr/0003-memory-map-dsl.html#amendment-zones-scalar-arrays-and-display-numbering-2026-12-29) in ham-radio-docs.

Protocol configs that use a top-level unframed exchange shaped `[literals, "$length", "$data"]` must set `minApiVersion` to **18.14.0**; `protocolLintErrors()` enforces it.

Docs: [HamBench developer docs](https://springfield-ham-radio.github.io/ham-radio-docs/developer/) · [License lookup](https://springfield-ham-radio.github.io/ham-radio-docs/developer/license-lookup.html) · [Build a beta driver](https://springfield-ham-radio.github.io/ham-radio-docs/developer/beta-driver.html)

## Framing

Pure protocol framing helpers moving from ham-radio-driver (it still ships there until 3.10.0) (ADR 0014): checksum presets, frame encode/decode (`createFrameCodec`), XOR transforms, typed placeholders, literal byte tokens, and reply `extract` slicing. Import them from the package root like the memory-map codec.

## Beta driver zips

`ham-radio-pack-beta` builds one local beta zip from a radio module working tree ([ADR 0010](https://github.com/springfield-ham-radio/ham-radio-docs/blob/main/docs/developer/adr/0010-local-beta-driver-zips.md)). It does not publish a release or write a catalog entry.

From a manufacturer module repo, after this package is installed:

```bash
yarn pack:beta <modelId> [n]
```

`modelId` matches `configs/<modelId>.json`. `n` defaults to `1` (positive integer, no leading zero). The working-tree `version` and `minApiVersion` stay strict `major.minor.patch`. The zip is `dist-release/radio-module-<modelId>-<version>-beta.<n>.zip`, and the config inside the zip uses `<version>-beta.<n>`.

Stdout is the zip path, size in bytes, a `sha256:` digest, and `git rev-parse --short HEAD` when the module tree is a git checkout. A beta of the same `major.minor.patch` as the catalog is older than that catalog release (`compareToCatalogVersion`).

## License

MIT / Bryan Hunt. See [LICENSE](LICENSE).

```bash
npm install --global corepack@0.36.0
corepack enable
yarn install
yarn build
```
