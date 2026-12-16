[日本語](lyria-pricing.ja.md)

# Lyria 3.5 and Lyria 4 prices

motion-render now makes the BGM with `lyria-4` by default instead of `lyria-3.5`. A new piece costs $0.10 instead of $0.08: $0.02 (25 %) more per piece, and $0.08 more for the four takes of a rich film. Both models charge a flat price per request, not per minute.

Checked on 2026-12-16 against Google's pages. Prices change: check these pages before you plan a budget.

- [Pricing: Lyria 3.5](https://aistudio.google.com/docs/pricing#lyria-3-5)
- [Pricing: Lyria 4](https://aistudio.google.com/docs/pricing#lyria-4)
- [Music generation: Pricing and billing](https://aistudio.google.com/docs/music-generation#billing)

This page covers the Gemini API (a key from Google AI Studio, as in [api-key.md](api-key.md)) and the Full Song models motion-render uses. It does not cover Vertex AI, other Lyria models, taxes or currency conversion.

## Prices

| Model               | Paid tier                                | Free tier     | Length of a piece       |
| ------------------- | ---------------------------------------- | ------------- | ----------------------- |
| `lyria-3.5`         | $0.08 per song                           | Not available | Up to about 3 minutes   |
| `lyria-4` (default) | $0.10 per request, each editing turn too | Not available | About 45 s to 5 minutes |

Google bills each request at a flat price, whatever the length of the piece. A 1-minute piece and a 5-minute piece from Lyria 4 both cost $0.10, so a price per minute says nothing useful.

## What a film costs

| New music              | `lyria-3.5` | `lyria-4` | Difference     |
| ---------------------- | ----------- | --------- | -------------- |
| Default film (1 piece) | $0.08       | $0.10     | +$0.02 (+25 %) |
| Rich film (4 takes)    | $0.32       | $0.40     | +$0.08 (+25 %) |

Narration and sound effects are billed apart from these.

## What is billed and what is not

What Google's pages say:

- **Lyria 4 does not bill safety blocks.** In its Lyria 4 section, Google says a request that the safety filters block and that returns no audio is not charged ([Music generation: Pricing and billing](https://aistudio.google.com/docs/music-generation#billing)). This is the only case of no audio that Google's Lyria pages name as free. For Lyria 3.5 they give only the price, $0.08 per song ([Pricing: Lyria 3.5](https://aistudio.google.com/docs/pricing#lyria-3-5)). motion-render says a request was not billed only when the model is `lyria-4` and the response gives `SAFETY` as the reason.
- **Each editing turn is billed.** Lyria 4 bills every turn that returns a song at $0.10: inpainting, extending, covers, lyric edits and stem edits. motion-render does not use editing turns: each piece and each take is one request.

What Google's pages do not say for Lyria:

- **Any other request that returns no audio.** Whether it is billed has not been confirmed: a safety block on `lyria-3.5` or any model other than `lyria-4`, a response stopped for another reason, such as `RECITATION`, `PROHIBITED_CONTENT` or `MAX_TOKENS`, an HTTP 4xx or 5xx error, a timeout, a dropped connection, or a response with no audio and no reason. The [billing FAQ](https://aistudio.google.com/docs/billing#am-i-charged-for-failed-requests) says when such failures are free of charge, but its table is written for input and output tokens, and Lyria is billed at a flat price per song, so it does not settle what a Lyria request costs. motion-render shows the reason, says the request may have been billed, shows the cost of trying again, and does not send it again on its own.

How motion-render sends requests:

- **One request per piece or take.** motion-render does not send a BGM request again on its own. The one exception is HTTP 429 (Gemini is busy), which made nothing: it waits as long as Gemini asks, up to 180 seconds and 10 waits in all, then sends the request again, or stops if Gemini asks for more.
- **Saved music is reused without a request.** A default film keeps its piece while the `bgm` prompt in `script.json` is the same. A rich film keeps its takes while `score.txt` and `bpm` are the same. One exception: music recorded in a `bgm.json` written by an earlier version, which records no direction, is kept even after the `bgm` prompt, `score.txt` or `bpm` changes, and nothing is sent for it; only `--new` replaces it. After some takes fail, the next run makes only the missing takes, at $0.10 each with the default `lyria-4` ($0.08 each when `script.json` names `lyria-3.5`), and only while the model and the prompt are those the kept takes were made with. The prompt holds the film's times from `timing.json`, so a film whose times changed gets no missing takes.
- **Making music again is billed in full.** `--new` makes a new piece or four new takes: $0.10 or $0.40 with the default `lyria-4`, and $0.08 or $0.32 when `script.json` names `lyria-3.5`. So does a changed `bgm` prompt, `score.txt` or `bpm`, apart from the exception above.

## Existing films

- A film whose `script.json` names no `bgmModel` gets `lyria-4` the next time new music is made.
- Music already saved in `audio/` is kept on the terms above, and nothing is sent for it, including music made with `lyria-3.5`. `bgm` says it kept it, and `--new` replaces it at the price of the model `script.json` asks for.
- Takes of a rich film made with another model are not filled in: when some are missing, `bgm` says so and makes none. `--new` makes four new takes ($0.40 with the default `lyria-4`).
- To stay on Lyria 3.5, set `"bgmModel": "lyria-3.5"` in `script.json`.
- Both models need the paid tier, as before.

## Long and short films

- **Longer than 5 minutes.** One request returns at most about 5 minutes of music. For a longer film, motion-render reuses the music as before: a default film loops its piece with crossfades, and a rich film's score is put together from bars of its takes. The cost does not grow with the film, but the music repeats. Lyria 4 makes up to 5 minutes in one piece, where Lyria 3.5 made about 3, so a film between 3 and 5 minutes can be covered by one piece when the piece comes back at the length asked for. No side-by-side listening test of the two models on a film longer than 5 minutes has been done.
- **Shorter than 45 seconds.** Lyria 4 makes at least about 45 s. The film uses the part it needs, at the same price.
