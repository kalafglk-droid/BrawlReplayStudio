# Third-party notices

## Brawlhalla replay format reader

The local `.replay` parser in `src/replay-parser.cjs` is adapted from the replay reader in
`ArachnoMLK/My-biggest-work` (`tools/bh/replay.py`), Copyright (c) 2026 ArachnoMLK and contributors,
licensed under the MIT License. The reader documents replay wire formats 261–271 (10.02–11.00).
The upstream MIT license notice is reproduced in `LICENSE-THIRD-PARTY-ArachnoMLK.txt`.

## Brawlhalla ANM format documentation

`src/anm-parser.cjs` is an independent JavaScript implementation of the published `.anm` binary
layout documented in ArachnoMLK/My-biggest-work, Pull Request #19, `docs/anm-format.md` and
`tools/bh/anm.py` (MIT). The published specification is pinned to patch 11.00.
The parser does not include the upstream Python implementation or any Brawlhalla game assets.

## Experimental movement harness (optional runtime download)

The optional movement preview downloads the public `integration-11.00` research branch of
`ArachnoMLK/My-biggest-work` at runtime into the user's `%LOCALAPPDATA%` directory. This is a draft
research integration, not a production or verified replay engine. The local patcher in
`engine/patch_harness.py` modifies only that local checkout to expose estimated per-tick positions;
it fails closed if expected source anchors have changed and stores a `.brs-backup` copy.
The upstream project is MIT-licensed; see `LICENSE-THIRD-PARTY-ArachnoMLK.txt`.

The integration is pinned to replay format 271 / original Patch 11.00 and requires the matching
local game code/data. It supports only 1v1 in this experimental path and does not fully simulate
attacks, collisions, damage, KO, or every movement state. Its output is approximate and is not a
faithful reproduction of a match. MP4 export remains disabled.

## Game files

This application does not redistribute Brawlhalla executables, `.swf`, `.swz`, `.anm`, replay files,
character art, maps, or other proprietary game data. It reads the user's own local game installation
at runtime. No asset contents, replay contents, or game files are uploaded by this application.
