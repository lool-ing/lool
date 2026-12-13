# Raw card pages in `card_read` events

Every `card_read` event stores the card memory the reader fetched, with
the personal data zeroed, next to the decoded fields. With it anyone can
check our decoding with other software (for example SPORTident's own
library) and we can decode a read again after a decoder bug. Results are
never computed from these bytes: the projection reads only the decoded
fields.

The bytes show what the station returned. They do not by themselves prove
that this is what the card held; the card, the stations' backup memory or
a hash chain over the events do that (ADR-0006).

## Format, version 1

```json
{
  "event_type": "card_read",
  "card_number": 8500001,
  "...": "decoded fields",
  "raw": {
    "v": 1,
    "card_type": "SIAC",
    "layout": "modern",
    "decoder": "0.1.0",
    "sanitizer": "9458e863",
    "blocks": [
      { "block": 0, "b64": "AAAAAOrq…" },
      { "block": 4, "b64": "…" }
    ]
  }
}
```

| Field       | Meaning                                                                                                                                                                                                                            |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v`         | Format version, 1.                                                                                                                                                                                                                 |
| `card_type` | The type the station's detection command chose: `SI5`, `SI6`, `SI8`, `SI9`, `SI10`, `SI11` or `SIAC`. The payload's own `card_type` comes from the card number.                                                                    |
| `layout`    | Memory layout: `si5`, `si6`, `si8`, `si9` or `modern` (SI10, SI11, SIAC).                                                                                                                                                          |
| `decoder`   | Release version of `@lool-ing/sportident` (its `VERSION`). Only an npm release is evidence: a git-linked development build reports the last release number and may decode differently.                                             |
| `sanitizer` | Names the zeroed ranges below: the first 8 hex characters of the sha256 of the card type's ranges as JSON `[[kind, from, to], ...]` (`kind` is `holder` or `uid`), sorted by `from`, then `to`. A changed range gives a new value. |
| `blocks`    | The blocks the reader fetched, ascending. `block` is the page number asked for, `b64` its 128 bytes in base64.                                                                                                                     |

A listed block is complete: always 128 bytes as the station returned
them, apart from the zeroed ranges. A block that is not listed was never
read; its bytes are unknown, not empty. The reader fetches only the
blocks it needs (an SI10 with few punches: blocks 0 and 4).

`raw` is `null` when the pages are not stored, with the reason in
`raw_dropped`:

| `raw_dropped`         | Why                                                                        |
| --------------------- | -------------------------------------------------------------------------- |
| `layout_not_verified` | The card type has no verified personal-data ranges or is unknown.          |
| `guard_mismatch`      | The zeroed copy decodes to different race fields than the read; see Guard. |
| `sanitizer_error`     | Copying or zeroing failed.                                                 |
| `insert_failed`       | Storing the event with the pages failed (disk full); stored again without. |

Events written before this format have no `raw` key.

## Decoding

Card address `a` is byte `a % 128` of block `floor(a / 128)`. For SI5 the
only block is 0: the 128 data bytes of the SI5 read command (`0xB1`). For
SI6 block `n` is the page the `0xE1` read command returns for `n` (block
0, then 6 and 7 when it has punches). For SI8, SI9, SI10, SI11 and SIAC
it is the page the `0xEF` read command returns for `n`. Decode the
base64, place each block at `block * 128`, and read the fields with the
card layout from SPORTident's documentation or a
library. In Node:

```ts
const image: (number | undefined)[] = new Array(1024).fill(undefined);
for (const { block, b64 } of payload.raw.blocks) {
  Buffer.from(b64, 'base64').forEach((v, i) => (image[block * 128 + i] = v));
}
```

## Zeroed ranges

Before the event is written, these card addresses (inclusive) are set to
0 in every fetched block, the whole range and not only the text in it:

| Card             | Card holder                                 | Chip UID                              |
| ---------------- | ------------------------------------------- | ------------------------------------- |
| SI5              | 0x01-0x03                                   |                                       |
| SI6              | 0x28-0x7F, 0x80-0xFB (block 1, not fetched) | 0x00-0x03 is the layout version, kept |
| SI8              | 0x20-0x87                                   | 0x00-0x03                             |
| SI9              | 0x20-0x37                                   | 0x00-0x03                             |
| SI10, SI11, SIAC | 0x20-0x9F                                   | 0x00-0x03                             |

SI6 0x28-0x2B is the start number programmed on the card, not a race
time. SI8 0x80-0x87 lies in block 1, which a card without punches never
fetches.

The ranges come from `RAW_LAYOUTS` in `@lool-ing/sportident`, which tests
that they do not overlap a race field. A zero in these ranges therefore
says nothing about what the card held.

## Guard

After zeroing, a fresh decoder of the same card type decodes the zeroed
copy. Every race field must equal the read's: card number, punch count,
each punch code and time, start, finish, check and clear (codes,
subseconds, weekdays), SIAC reserve records and battery fields, and
whether each field is absent or empty. Any difference drops the pages
(`guard_mismatch`); the read itself is stored as before. The guard and
the zeroing typically add under 1 ms to a read on a laptop.

## Size

Base64 of 128 bytes is 172 characters; with the field names a block
takes about 195 bytes of JSON and the header about 100. Measured on the
bench cards:

| Card | Blocks     | `raw` JSON |
| ---- | ---------- | ---------- |
| SI5  | 0          | 285 bytes  |
| SI6  | 0, 6       | 478 bytes  |
| SI8  | 0, 1       | 478 bytes  |
| SI10 | 0, 4       | 482 bytes  |
| SIAC | 0, 1, 3, 4 | 868 bytes  |

A SIAC with more than 32 punches adds a block per 32 punches, up to
blocks 0, 1, 3 and 4-7: about 1.5 KB.

Code: [`apps/edge/src/si/cardReadPayload.ts`](../apps/edge/src/si/cardReadPayload.ts).
