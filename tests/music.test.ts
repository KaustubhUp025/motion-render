// BGM (Lyria) as the commands ask for it: Lyria 4 by default on v1beta, a model named in script.json
// kept, music made for the same direction never paid for twice, and a failure that keeps what came back.
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { SCRIPT, workDir } from "./helpers.ts";
import { bgm, bgmTakes, piecePrompt, takesPrompt } from "../skills/motion-render/scripts/music.ts";
import { narrate } from "../skills/motion-render/scripts/audio.ts";
import { loadScript, type Timing } from "../skills/motion-render/scripts/work.ts";
import {
  answer,
  audio,
  BEAT,
  beatWork,
  blocked,
  busy,
  dropped,
  fakeGemini,
  failing,
  garbled,
  bgmJson,
  read,
  song,
  TIMING,
  timeout,
} from "./lyria.ts";
// Answers that bring back no music: each is asked once, and none is asked again.
const NO_MUSIC: [string, () => Response | Promise<Response>][] = [
  ["only text", () => answer([{ text: "only a plan" }])],
  ["only an image", () => answer([audio("png", "image/png")])],
  ["empty audio", () => answer([audio("")])],
  ["a dropped connection", dropped],
  ["an answer that is not JSON", garbled],
  ["HTTP 500", () => failing(500)],
  ["HTTP 400", () => failing(400)],
];

const gemini = fakeGemini();
const sent = (i: number) => {
  const [url, init] = gemini.fetch.mock.calls[i] as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) };
};
const promptOf = (i: number): string => sent(i).body.contents[0].parts[0].text;

describe("the plain film's piece", () => {
  it("asks Lyria 4 on v1beta by default for an instrumental that ends with a film shorter than 45 s, and waits 300 s for it", async () => {
    const dir = workDir(SCRIPT);
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    gemini.fetch.mockImplementation(async () => song("mp3"));
    const { made, lines } = await bgm(dir, loadScript(dir), 30);

    expect(made).toBe(join(dir, "audio", "bgm.mp3"));
    expect(lines).toEqual([]);
    const { url, body } = sent(0);
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/lyria-4:generateContent"
    );
    expect(body.generationConfig).toEqual({ responseModalities: ["AUDIO", "TEXT"] });
    expect(body).not.toHaveProperty("systemInstruction");
    expect(promptOf(0)).toMatch(/^calm synth\n\nInstrumental only, no vocals\. A 45-second piece/);
    expect(promptOf(0)).toContain("a final chord that lands at 0:27");
    expect(promptOf(0)).toContain("[0:27 - 0:45] Tail");
    expect(timeouts).toHaveBeenCalledWith(300_000);
    // the audio between the song plan's text parts is the file, and the plan is kept beside it
    expect(read(dir, "audio", "bgm.mp3")).toBe("mp3");
    expect(read(dir, "audio", "bgm.plan.txt")).toContain("[0:08 - 0:45] Body");
    expect(bgmJson(dir)).toMatchObject({
      file: "bgm.mp3",
      direction: "calm synth",
      model: "lyria-4",
      seconds: 30,
    });
  });

  it("plans a longer film's ending at its fade, and gives a film longer than 5 minutes a full piece to loop", () => {
    const two = piecePrompt("x", 120, "lyria-4");
    expect(two).toContain("A 122-second piece (2:02)");
    expect(two).toContain("[1:49 - 1:57] Ending: wind down to a final chord that lands at 1:57.");
    const long = piecePrompt("x", 385, "lyria-4");
    expect(long).toContain("A 300-second piece (5:00)");
    expect(long).toContain("[4:52 - 5:00] Ending: a short, clean ending.");
    expect(long).not.toContain("Tail");
  });

  it("keeps the music made for the same direction, whatever the film's length, and says how to replace it", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);
    gemini.fetch.mockClear();

    const { made, lines } = await bgm(dir, loadScript(dir), 34);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(made).toBe(join(dir, "audio", "bgm.mp3"));
    expect(lines.join("\n")).toMatch(
      /kept audio\/bgm\.mp3 .*lyria-4.*planned to end at 0:30, and the film now runs 0:34[\s\S]*--new" replaces it .*\$0\.10 with lyria-4/
    );
  });

  it("makes a new piece when the direction changed or --new asks for one, and a failure keeps the old one", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);

    writeFileSync(join(dir, "script.json"), JSON.stringify({ ...SCRIPT, bgm: "warm piano" }));
    gemini.fetch.mockImplementation(async () => song("second"));
    await bgm(dir, loadScript(dir), 30);
    expect(gemini.fetch).toHaveBeenCalledTimes(2);
    expect(read(dir, "audio", "bgm.mp3")).toBe("second");

    gemini.fetch.mockImplementation(timeout);
    gemini.fetch.mockClear();
    await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(
      /no answer in 300s\. Not asked again.*billed.*\nNothing was saved; audio\/bgm\.mp3 is as it was\. To try again: motion-render bgm .* --new \(\$0\.10 with lyria-4\)/s
    );
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(read(dir, "audio", "bgm.mp3")).toBe("second");
    expect(bgmJson(dir).direction).toBe("warm piano");
  });

  it("keeps a piece from before Lyria 4 even when the direction and the default model changed", async () => {
    const dir = workDir({ ...SCRIPT, bgm: "rewritten direction" });
    writeFileSync(join(dir, "audio", "bgm.mp3"), "old");
    const old = { file: "bgm.mp3", prompt: "calm synth\n\nInstrumental only, no vocals. About 71" };
    writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify(old));

    const { lines } = await bgm(dir, loadScript(dir), 60);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.mp3")).toBe("old");
    expect(bgmJson(dir)).toEqual(old);
    expect(lines[0]).toMatch(/made before bgm\.json recorded its direction/);
  });

  it("keeps a piece made with the model script.json named before, and says the model changed", async () => {
    const dir = workDir({ ...SCRIPT, bgmModel: "lyria-3.5" });
    gemini.fetch.mockImplementation(async () => song("v35"));
    await bgm(dir, loadScript(dir), 60);
    writeFileSync(join(dir, "script.json"), JSON.stringify(SCRIPT));
    gemini.fetch.mockClear();

    const { lines } = await bgm(dir, loadScript(dir), 60);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(lines[0]).toMatch(/\(lyria-3\.5\).*script\.json now asks for lyria-4/);
  });
});

describe("a piece that fails or comes back without usable audio", () => {
  it("does not ask again for a blocked request, nor for an answer without audio", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => blocked());
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /blocked \(SAFETY\)\. Blocked requests are not billed.*rewrite the direction/s
    );
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, "audio", "bgm.json"))).toBe(false);

    gemini.fetch.mockClear();
    gemini.fetch.mockImplementation(async () => answer([{ text: "only a plan" }]));
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /no audio in the response\. Not asked again: .*may already have been billed/s
    );
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
  });

  it("saves the first audio part that holds sound, past an image and an empty audio part", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () =>
      answer([{ text: "[0:00 - 0:08] Intro" }, audio("png", "image/png"), audio(""), audio("mp3")])
    );
    const { made } = await bgm(dir, loadScript(dir), 30);
    expect(made).toBe(join(dir, "audio", "bgm.mp3"));
    expect(read(dir, "audio", "bgm.mp3")).toBe("mp3");
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
  });

  it.each(NO_MUSIC)(
    "asks once on %s, and leaves the kept piece and bgm.json as they were",
    async (_, reply) => {
      const dir = workDir(SCRIPT);
      gemini.fetch.mockImplementation(async () => song("first"));
      await bgm(dir, loadScript(dir), 30);
      const before = read(dir, "audio", "bgm.json");
      gemini.fetch.mockReset();
      gemini.fetch.mockImplementation(reply);

      await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(
        /Not asked again: .*billed.*\nNothing was saved; audio\/bgm\.mp3 is as it was\. To try again: motion-render bgm .* --new \(\$0\.10 with lyria-4\)/s
      );
      expect(gemini.fetch).toHaveBeenCalledTimes(1);
      expect(read(dir, "audio", "bgm.mp3")).toBe("first");
      expect(read(dir, "audio", "bgm.json")).toBe(before);
      expect(read(dir, "audio", "bgm.plan.txt")).toContain("[0:08 - 0:45] Body");
    }
  );

  it("waits as long as a rate limit asks before asking again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const dir = workDir(SCRIPT);
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 1 ? busy("7s") : song("mp3")));
    const piece = bgm(dir, loadScript(dir), 30);
    await vi.advanceTimersByTimeAsync(6_900);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await piece;
    expect(gemini.fetch).toHaveBeenCalledTimes(2);
    expect(read(dir, "audio", "bgm.mp3")).toBe("mp3");
  });

  it("stops once rate limits have used up their 180 s, without asking again at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => busy("60s"));
    const failed = bgm(dir, loadScript(dir), 30).then(
      () => null,
      (e: unknown) => e
    );
    await vi.advanceTimersByTimeAsync(180_000);
    expect(String(await failed)).toMatch(/HTTP 429 .*\nNothing was saved/s);
    // three waits of 60 s, and the fourth 429 ends it
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
    expect(existsSync(join(dir, "audio", "bgm.json"))).toBe(false);
  });
});

// Google's Lyria pages name only a safety block with no audio as free, so only SAFETY is called so.
describe("what a request that comes back without audio costs", () => {
  const noAudio = (body: object) => async () => new Response(JSON.stringify(body), { status: 200 });
  it.each([
    ["a blocked prompt", { promptFeedback: { blockReason: "SAFETY" } }],
    ["a blocked answer", { candidates: [{ finishReason: "SAFETY" }] }],
  ])("says a safety block, from %s, was not billed", async (_, body) => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(noAudio(body));
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /blocked \(SAFETY\)\. Blocked requests are not billed.*rewrite the direction/s
    );
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "RECITATION: too close to a song",
      { candidates: [{ finishReason: "RECITATION", finishMessage: "too close to a song" }] },
    ],
    ["PROHIBITED_CONTENT", { candidates: [{ finishReason: "PROHIBITED_CONTENT" }] }],
    ["MAX_TOKENS", { candidates: [{ finishReason: "MAX_TOKENS" }] }],
    ["OTHER", { candidates: [{ finishReason: "OTHER" }] }],
    ["BLOCKLIST", { promptFeedback: { blockReason: "BLOCKLIST" } }],
  ])("names %s without calling it free, and does not ask again", async (reason, body) => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(noAudio(body));
    const message = await bgm(dir, loadScript(dir), 30).catch((e: Error) => e.message);
    expect(message).toContain(`(${reason})`);
    expect(message).toMatch(/may already have been billed/);
    expect(message).not.toMatch(/not billed/);
    expect(message).toMatch(/To try again: motion-render bgm .* \(\$0\.10 with lyria-4\)/);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
  });

  it("says a take stopped for another reason than safety may have been billed", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () =>
      ++n === 2
        ? new Response(JSON.stringify({ candidates: [{ finishReason: "RECITATION" }] }), {
            status: 200,
          })
        : song(`take-${n}`)
    );
    const { lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    const said = lines.join("\n");
    expect(said).toMatch(/take 2: .*\(RECITATION\)/);
    expect(said).not.toMatch(/not billed/);
    expect(said).toMatch(/a take not stopped by the safety filters may already have been billed/);
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
  });

  // Google names a safety block free on Lyria 4 only; for Lyria 3.5 it gives the price alone.
  const SAFETY_BODIES: [string, object][] = [
    ["a blocked prompt", { promptFeedback: { blockReason: "SAFETY" } }],
    ["a blocked answer", { candidates: [{ finishReason: "SAFETY" }] }],
  ];
  const UNKNOWN =
    /Google names a blocked request free only on lyria-4, so whether this one was billed is not known/;
  it.each(
    ["lyria-3.5", "lyria-4-preview"].flatMap((m) => SAFETY_BODIES.map(([w, b]) => [m, w, b]))
  )("on %s, says a safety block from %s may have been billed", async (model, _, body) => {
    const dir = workDir({ ...SCRIPT, bgmModel: model });
    gemini.fetch.mockImplementation(noAudio(body as object));
    const message = await bgm(dir, loadScript(dir), 30).catch((e: Error) => e.message);
    expect(message).toContain("(SAFETY)");
    expect(message).toMatch(UNKNOWN);
    expect(message).not.toMatch(/not billed/);
    expect(message).toMatch(/rewrite the direction/);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["lyria-4", /Blocked requests are not billed/, /a take not stopped by the safety filters may/],
    [
      "lyria-3.5",
      UNKNOWN,
      /on lyria-3\.5 any failed take, one the safety filters blocked too, may/,
    ],
  ])("on %s, says what a take blocked for safety costs", async (model, reason, summary) => {
    for (const [, body] of SAFETY_BODIES) {
      const dir = beatWork({ ...BEAT, bgmModel: model });
      gemini.fetch.mockReset();
      let n = 0;
      gemini.fetch.mockImplementation(async () =>
        ++n === 2 ? noAudio(body)() : song(`take-${n}`)
      );
      const said = (await bgmTakes(dir, loadScript(dir), 120, TIMING)).lines.join("\n");
      expect(said).toMatch(/take 2: .*\(SAFETY\)/);
      expect(said).toMatch(reason);
      expect(said).toMatch(summary);
      if (model !== "lyria-4") expect(said).not.toMatch(/not billed/);
      expect(gemini.fetch).toHaveBeenCalledTimes(4);
    }
  });

  it.each([
    ["lyria-4", /Blocked requests are not billed/, "$0.40"],
    ["lyria-3.5", UNKNOWN, "$0.32"],
  ])("on %s, says what four takes blocked for safety cost", async (model, reason, price) => {
    for (const [, body] of SAFETY_BODIES) {
      const dir = beatWork({ ...BEAT, bgmModel: model });
      gemini.fetch.mockReset();
      gemini.fetch.mockImplementation(noAudio(body));
      const message = await bgmTakes(dir, loadScript(dir), 120, TIMING).catch(
        (e: Error) => e.message
      );
      expect(message).toMatch(/Lyria returned no take \(take 1: .*\(SAFETY\)/);
      expect(message).toMatch(reason);
      expect(message).toContain(`(${price} with ${model})`);
      if (model !== "lyria-4") expect(message).not.toMatch(/not billed/);
      expect(gemini.fetch).toHaveBeenCalledTimes(4);
    }
  });
});

describe("the takes of a beat-synced film", () => {
  it("gives Lyria 4 the film's drops, stop, final hit and tempo as a timed structure", () => {
    const p = takesPrompt("Direction.", 120, TIMING, "lyria-4");
    expect(p).toMatch(
      /^Direction\.\n\nInstrumental only, no vocals\. Keep exactly 120 BPM in 4\/4 from the first beat to the last\.\n\nFixed times in the film \(m:ss\.s; one bar is 2\.00 s\)/
    );
    expect(p).toContain("[0:06.0] Drop: the full groove");
    expect(p).toContain("[0:12.0 - 0:14.0] Stop: the music stops dead for this one bar");
    expect(p).toContain("[0:14.0] Drop:");
    expect(p).toContain("[0:20.0] Final hit:");
    expect(p).toContain("Length: 45 seconds (0:45).");
    expect(takesPrompt("Direction.", 120, TIMING, "lyria-3.5")).toBe(
      "Direction.\n\nInstrumental only, no vocals. Keep exactly 120 BPM in 4/4 from the first beat to the last."
    );
  });

  it("asks a film longer than 5 minutes for the cues that fit, and a final hit with a bar left to ring", () => {
    const long: Timing = { ...TIMING, total: 385, end: 380 };
    const p = takesPrompt("D.", 120, long, "lyria-4");
    expect(p).toContain("[4:58.0] Final hit:");
    expect(p).toContain("Length: 300 seconds (5:00).");
  });

  it("keeps the takes that came back, makes only the missing ones next time, and none after that", async () => {
    const dir = beatWork();
    let n = 0;
    // takes start in order 1-4; 2 is blocked and 4 times out, and neither is asked again
    gemini.fetch.mockImplementation(async () => {
      n++;
      return n === 2 ? blocked() : n === 4 ? timeout() : song(`take-${n}`);
    });
    const first = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
    expect(first.made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3"]);
    expect(first.lines.join("\n")).toMatch(
      /2 of 4 takes failed \(take 2: .*blocked.*; take 4: .*no answer in 300s.*\)\. Takes 1, 3 are kept\. "motion-render bgm .*" makes only the missing ones \(\$0\.20 with lyria-4\); a take not stopped by the safety filters may already have been billed\./
    );
    expect(bgmJson(dir)).toMatchObject({
      takes: first.made,
      direction: "Instrumental jazz drum and bass.",
      bpm: 120,
      model: "lyria-4",
    });
    expect(read(dir, "audio", "bgm", "take1.plan.txt")).toContain("[0:00 - 0:08] Intro");

    gemini.fetch.mockReset();
    gemini.fetch.mockImplementation(async () => song("again"));
    const second = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(2);
    expect(second.made).toHaveLength(4);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("take-1");
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("again");

    gemini.fetch.mockClear();
    const third = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(third.lines.join("\n")).toMatch(
      /kept takes 1, 2, 3, 4 .*nothing was generated.*--new" makes 4 new takes \(\$0\.40 with lyria-4\)/
    );
  });

  it("asks each take once whatever went wrong, saves only real audio, and fills in only the gaps next time", async () => {
    const dir = beatWork();
    let n = 0;
    // takes start in order 1-4: 1 brings only its plan, 2 loses its connection, 3 has an image before
    // its audio, 4 comes back whole
    gemini.fetch.mockImplementation(async () => {
      n++;
      if (n === 1) return answer([{ text: "plan only" }]);
      if (n === 2) return dropped();
      if (n === 3) return answer([audio("png", "image/png"), audio(""), audio("take-3")]);
      return song("take-4");
    });
    const first = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
    expect(first.made).toEqual(["audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");
    expect(first.lines.join("\n")).toMatch(
      /2 of 4 takes failed \(take 1: .*no audio in the response.*; take 2: .*fetch failed.*\)\. Takes 3, 4 are kept\. "motion-render bgm .*" makes only the missing ones \(\$0\.20 with lyria-4\)/
    );
    expect(bgmJson(dir).takes).toEqual(first.made);

    gemini.fetch.mockReset();
    gemini.fetch.mockImplementation(async () => song("again"));
    const second = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(2);
    expect(second.made).toHaveLength(4);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("again");
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("again");
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");

    gemini.fetch.mockClear();
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).not.toHaveBeenCalled();
  });
});

describe("which takes are made again", () => {
  it("makes four new takes when score.txt or bpm changed, or --new asks for them", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("t"));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "score.txt"), "A new direction.");
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(8);
    await bgmTakes(dir, loadScript(dir), 124, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(12);
    await bgmTakes(dir, loadScript(dir), 124, TIMING, true);
    expect(gemini.fetch).toHaveBeenCalledTimes(16);
  });

  it("does not fill in missing takes with another model than the kept ones were made with", async () => {
    const dir = beatWork({ ...BEAT, bgmModel: "lyria-3.5" });
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n <= 2 ? song("t") : blocked()));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "script.json"), JSON.stringify(BEAT));
    gemini.fetch.mockClear();

    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take2.mp3"]);
    expect(lines[0]).toMatch(
      /takes 3, 4 are missing, and the kept takes were made with lyria-3\.5 while script\.json asks for lyria-4: not filled in/
    );
  });

  it("keeps takes from before Lyria 4 whatever changed since, and never fills them in", async () => {
    const dir = beatWork(BEAT, "A rewritten direction.");
    mkdirSync(join(dir, "audio", "bgm"), { recursive: true });
    for (const n of [1, 3]) writeFileSync(join(dir, "audio", "bgm", `take${n}.mp3`), `old-${n}`);
    const old = {
      takes: ["audio/bgm/take1.mp3", "audio/bgm/take3.mp3"],
      prompt: "Old.\n\nInstrumental only, no vocals. Keep exactly 118 BPM in 4/4",
    };
    writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify(old));

    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(made).toEqual(old.takes);
    expect(bgmJson(dir)).toEqual(old);
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("old-3");
    expect(lines.join("\n")).toMatch(/made with an earlier version .*not filled in/);
  });

  it("names every failure and how to try again when no take came back", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => blocked());
    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /Lyria returned no take \(take 1: .*SAFETY.*take 4: .*\)\. To try again: motion-render bgm .* \(\$0\.40 with lyria-4\)/s
    );
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
  });
});

describe("narration and sound effects keep their own waits", () => {
  it("retries a narration that timed out or came back without audio, on the 90 s limit", async () => {
    const dir = workDir(SCRIPT);
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    gemini.fetch.mockImplementation(timeout);
    await expect(narrate(dir, loadScript(dir))).rejects.toThrow(/timeout/);
    expect(gemini.fetch).toHaveBeenCalledTimes(6); // two scenes, 3 attempts each
    expect(timeouts).toHaveBeenCalledWith(90_000);
    expect(timeouts).not.toHaveBeenCalledWith(300_000);

    gemini.fetch.mockClear();
    gemini.fetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ candidates: [{ finishReason: "OTHER" }] }), { status: 200 })
    );
    await expect(narrate(dir, loadScript(dir))).rejects.toThrow(/no audio in the response/);
    expect(gemini.fetch).toHaveBeenCalledTimes(6);

    gemini.fetch.mockClear();
    gemini.fetch.mockImplementation(dropped);
    await expect(narrate(dir, loadScript(dir))).rejects.toThrow(/fetch failed/);
    expect(gemini.fetch).toHaveBeenCalledTimes(6);
  });
});

describe("bgm on the command line", () => {
  const cli = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
  const run = (args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], {
      stdio: "pipe",
      env: { ...process.env, GEMINI_API_KEY: "" },
    }).toString();

  it("refuses --again with --new, and keeps a saved piece without an API key", () => {
    const dir = workDir(SCRIPT);
    expect(() => run(["bgm", dir, "--again", "--new"])).toThrow(/--again .* or --new, not both/);
    writeFileSync(join(dir, "timing.json"), JSON.stringify({ total: 30, scenes: [] }));
    writeFileSync(join(dir, "audio", "bgm.mp3"), "kept");
    const json = { file: "bgm.mp3", prompt: "p", direction: "calm synth", model: "lyria-4" };
    writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify(json));
    expect(run(["bgm", dir])).toMatch(
      /^bgm: kept audio\/bgm\.mp3 .*\n.*--new.*\nbgm: .*bgm\.mp3$/m
    );
  });
});
