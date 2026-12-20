# motion-render

English | [日本語](README.ja.md)

An Agent Skill that turns a theme into an **animated explainer video with narration, background music and sound effects, rendered to MP4**. Install it in Claude Code as a plugin, or in another agent that supports Agent Skills with the skills CLI.

```
/motion-render:motion-render Make a video that explains how GitHub Actions authenticates to Google Cloud with Workload Identity Federation
```

From that one line, the agent (here, Claude Code with the plugin) writes a narration script, generates the narration (Gemini TTS) and a BGM (Lyria), draws a flat explainer (cards, labels, a numbered flow) whose moves follow the words as they are said, and renders it to an MP4 on your machine. A one-minute explainer takes about 10 minutes, with no questions in between. How you call it depends on the agent ([Supported agents](#supported-agents)).

## Demo

An introduction video made by motion-render itself (57 seconds, with sound).

https://github.com/user-attachments/assets/b62fe703-223d-478e-9e9b-3239a48ba1ea

More videos, including one with sound effects, are in [Examples](https://github.com/umiyosh/motion-render/wiki/Examples) on the wiki.

![How motion-render works](docs/how-it-works.en.svg)

- Look, length, voice and the mood of the music are chosen from the theme (anything you specify wins)
- An HTML film is drawn in the look that fits the theme: flat and dark, pencil on paper, coloured pencil, blueprint, paper collage or whiteboard
- With an ElevenLabs API key, sound effects follow the animation too: a card appearing, a step of a flow lighting up
- You can also pass the URL of an existing Motion film to get an MP4 with narration and BGM (Claude only)
- The rendering browser (Chromium) and ffmpeg are set up automatically, so results don't depend on what is installed on your machine

## Two ways to make the animation

Narration, BGM, sound effects and the MP4 are the same either way. Only the animation is made differently. New films are made as HTML (in the rich version, only an HTML film can react to every drum hit). [Claude **Motion**](https://support.claude.com/en/articles/17454997-get-started-with-claude-motion) is a Claude-only feature, used when you ask for it and for turning an existing Motion film into an MP4.

|                        | Claude Motion                                                  | HTML                                                                                                                                                                    |
| ---------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agents                 | Claude only (Team and Enterprise, beta)                        | Claude Code (Pro, Max, Team, Enterprise or an API key) and other agents that support Agent Skills                                                                       |
| How it is made         | Claude builds the film in Motion, and motion-render fetches it | The agent writes one HTML page on a kit that comes with motion-render: an animation player (GSAP and its plugins), three.js, drawing helpers, styles and Japanese fonts |
| Checking before render | The same automatic layout check, then still frames             | An automatic layout check (overlaps, things sticking out or hidden, text that is too small or too faint), then still frames                                             |
| What you can look at   | The Motion film on claude.ai, and the MP4                      | Still frames and the MP4 on your machine (there is no link to share before the MP4)                                                                                     |
| Extra setup            | None                                                           | None: the kit is installed with motion-render                                                                                                                           |

## Supported agents

There are two skills: `motion-render` (the default), for a quick explainer, and `motion-render-rich` (the rich version), for a film cut to the beat. The rich version uses the default's guides and command, so install both to use it.

| Agent                                  | Install                            | Call (default / rich)                                                                                                  | Subagents            | Reads images         | Setup                                                             |
| -------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------- | ----------------------------------------------------------------- |
| Claude Code                            | Plugin (recommended) or skills CLI | Plugin: `/motion-render:motion-render` / `/motion-render:rich`<br>skills CLI: `/motion-render` / `/motion-render-rich` | Yes                  | Yes                  | [Claude Code](#claude-code)                                       |
| Codex CLI (GPT-6.3 Astra)              | skills CLI (`-a codex`)            | `$motion-render` / `$motion-render-rich`                                                                               | Yes                  | Yes                  | [Codex CLI](#codex-cli)                                           |
| Other agents that support Agent Skills | skills CLI                         | However the agent calls skills (the names are `motion-render` / `motion-render-rich`)                                  | Depends on the agent | Depends on the agent | [When the agent lacks a feature](#when-the-agent-lacks-a-feature) |

A subagent is another agent that the agent hands work to and gets the result back from. The rich version uses one for its reviews. Without one, the agent takes the same steps in a different order.
Besides Claude Code, the skills have been tried on Codex CLI with GPT-6.3 Astra: one film each with the default and the rich version, from the request to the MP4 ([Codex CLI](#codex-cli)).

## Requirements

| What                           | Notes                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js 22.18 or later and npm | Check with `node -v`. Node runs the command's TypeScript directly                                                                                      |
| Gemini API key                 | Used for narration and BGM. Create one in Google AI Studio ([step by step](docs/api-key.md))                                                           |
| ElevenLabs API key             | Optional, for sound effects. Pay-as-you-go works without a subscription ([step by step](docs/elevenlabs-key.md))                                       |
| Network                        | On first use: the npm registry, Chromium's download host and GitHub (ffmpeg). For each video: the Gemini API, and the ElevenLabs API for sound effects |

Narration, BGM and sound effects use Google's and ElevenLabs' APIs, not the agent's. Signing in to the agent (for example to OpenAI in Codex CLI) is not enough: `narrate` and `bgm` need `GEMINI_API_KEY`, and `sfx` needs `ELEVENLABS_API_KEY`.

The plans Claude Code needs are under [Claude Code](#claude-code).

Works on macOS and Linux. On Windows it works as a Claude Code plugin; installing with the skills CLI on Windows has not been tried.

## Install (skills CLI, for any agent)

In Claude Code, the plugin is the shortest way ([Claude Code](#claude-code)).

### 1. Install the skills

```sh
npx skills add umiyosh/motion-render -g
```

Pick `motion-render` and `motion-render-rich`. To choose the agent to install for, add `-a <agent>` (for example `-a claude-code`).

### 2. Install the motion-render command

The agent does this on first use. To do it yourself, run these two lines in the default skill's folder (where the skills CLI put it, such as `~/.agents/skills/motion-render`):

```sh
cd <skill folder> && npm ci --omit=dev --ignore-scripts
npm install -g <skill folder>
```

`npm install -g` puts `motion-render` on your `PATH` as a link to the skill's folder. After updating the skills or moving the folder, the same two lines install it again (replacing the earlier `motion-render`). ffmpeg is downloaded on the first render.

### 3. Set the API key

Create a Gemini API key in Google AI Studio ([step by step](docs/api-key.md)). Then add this to your shell profile (`~/.zshrc` or similar) and restart the agent: a running agent keeps the environment it was started with.

```sh
export GEMINI_API_KEY="your key"
```

For sound effects, add an ElevenLabs key as well ([step by step](docs/elevenlabs-key.md)). Without it, videos are made without sound effects.

```sh
export ELEVENLABS_API_KEY="your key"
```

Sound effects made without a subscription are for non-commercial use only and must be credited in the title (for example with `11.ai`) when published. motion-render puts `SFX: 11.ai` on the title of a video with sound effects.

### 4. Let rendering run outside the sandbox

Inside an agent's sandbox (which limits what commands may read, write and reach), the rendering browser (Chromium) may fail to start. If it stops with `bootstrap_check_in ... Permission denied` or similar, add a setting that runs only the `motion-render` command outside the sandbox. How depends on the agent ([Agent settings](#agent-settings)).

`motion-render` must run on its own. In some agents, chaining it with `| grep` or `&&` keeps the setting from applying.

### 5. Make your first video

Ask the agent (see [Supported agents](#supported-agents) for how to call it):

```
/motion-render Make a 30-second video that explains …
```

On the first run, Chromium (about 210 MB) and ffmpeg are downloaded automatically.

## Agent settings

### Claude Code

You need a Pro, Max, Team or Enterprise plan, or an API key (not the free plan).

**Install (recommended: the plugin).** Run this inside Claude Code:

```
/plugin install motion-render --marketplace umiyosh/motion-render
```

On Claude Code versions before 2.1.275, run it as two lines:

```
/plugin marketplace add umiyosh/motion-render
/plugin install motion-render@motion-render
```

The rendering command and its dependencies come with the plugin, so there is nothing else to install (skip step 2 of the install).
The plugin also installs [ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) (MIT, by kajisho5), pinned to a reviewed commit.
Plugin skills are prefixed with the plugin name, so you call them as `/motion-render:motion-render <theme>` and `/motion-render:rich <theme>`. The rich skill is named `motion-render-rich`; `/motion-render:rich` keeps the name earlier versions used.

With the skills CLI, install with `npx skills add umiyosh/motion-render -g -a claude-code` and call `/motion-render <theme>` and `/motion-render-rich <theme>`.

**If you use the sandbox: add settings.** Chromium cannot start inside the sandbox. Add these two entries to `~/.claude/settings.json` so that only `motion-render` runs outside it.

```jsonc
{
  "sandbox": {
    "excludedCommands": ["motion-render:*"]   // add to the existing array
  },
  "permissions": {
    "allow": ["Bash(motion-render:*)"]        // add to the existing array
  }
}
```

`excludedCommands` applies only when the command line starts with the command. If you use auto mode and runs are still refused, also add this line to `autoMode.environment`:

```jsonc
"**Motion rendering**: rendering Motion or HTML films to MP4 with headless Chromium via the `motion-render` command, outside the Bash sandbox, is routine work requested by the user"
```

**Update.** Open `/plugin` inside Claude Code, go to **Installed**, select motion-render and choose **Update now**. Restart Claude Code to load the new version.

Claude Code updates only Anthropic's official marketplaces automatically. To get new versions of motion-render without doing this each time, open `/plugin`, go to **Marketplaces**, select motion-render and choose **Enable auto-update**. Claude Code then updates it when it starts.

From a shell, `claude plugin update motion-render@motion-render` does the same as **Update now**.

**Uninstall.** Run this inside Claude Code:

```
/plugin uninstall motion-render
```

### Codex CLI

Tried with Codex CLI 0.179 and GPT-6.3 Astra on macOS.

**Install.** Install the skills for Codex, then run step 2 of the install (the motion-render command) in a terminal. Codex's sandbox cannot write to the skill's folder or to npm's global folder, so the agent cannot do step 2 itself.

```sh
npx skills add umiyosh/motion-render -g -a codex
```

The skills go to `~/.agents/skills`.

**Add a rule so that only `motion-render` runs outside the sandbox.** Chromium cannot start inside Codex's sandbox, even with Chromium's own sandbox turned off. Create `~/.codex/rules/motion-render.rules` with this rule, then restart Codex. Keep the rule in this file only: uninstalling deletes this file, so a copy elsewhere would keep the permission.

```python
prefix_rule(
    pattern = ["motion-render"],
    decision = "allow",
    justification = "motion-render renders with headless Chromium, which cannot start inside the Codex sandbox",
)
```

A command that matches runs outside the sandbox without asking, so rendering, the Gemini and ElevenLabs APIs, and the first-run downloads of Chromium and ffmpeg all go through. Because it runs outside the sandbox, `motion-render` also writes its output files there (the MP4 from `build`, the PNG from `sheet` and `preview` and the `.txt` next to it), so point the output at a folder inside your working folder. Run `motion-render` as a single command, with no pipe, `&&`, `;`, redirection or variable set in front: Codex checks each part of a command chained with `|`, `&&` or `;` against the rules on its own, and does not check a command with redirection or a variable in front at all, so either may not run as the single command does, and only the single command has been tried. `codex exec` rejects every approval request, so it cannot run motion-render without this rule. To check the rule:

```sh
codex execpolicy check -r ~/.codex/rules/motion-render.rules -- motion-render build film out.mp4
```

It prints `"decision":"allow"`.

**API keys.** Export `GEMINI_API_KEY` (and `ELEVENLABS_API_KEY`) as in step 3 of the install, and start `codex` from a shell that has them. Codex passes them on to the commands it runs.

**Call.** Name the skill: `$motion-render <theme>` or `$motion-render-rich <theme>`. Codex lists the skills without their descriptions, so a request that does not name one may not use it.

**What was measured.** One 30-second film each, without sound effects, run with `codex exec` from the request to the MP4:

|                           | Default (`$motion-render`)                                                                 | Rich (`$motion-render-rich`)                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Result                    | A 30-second MP4 (1920×1080, 30 fps) with narration and BGM                                 | A 30-second MP4 (1920×1080, 60 fps) with narration and BGM cut to the beat, `sync: ok`                                                                               |
| Whole run                 | About 3 minutes                                                                            | About 8 minutes                                                                                                                                                      |
| Subagents                 | Not needed (the default has no reviews)                                                    | Both critic reviews ran in subagents started without the conversation's history (`fork_turns: "none"`). The agent wrote the scenes itself                            |
| Reading images            | The agent looked at the still frames (`view_image`)                                        | The agent looked at the still frames, and the final critic at `sheet.png`                                                                                            |
| Running in the background | `bgm` ran while the agent wrote the film                                                   | `bgm` (four takes) ran while the agent wrote the film                                                                                                                |
| Listening to audio        | Not possible: Codex has no tool that lets the model hear an audio file. The report says so | Not possible: `audio/score.wav` is not listened to, so the hits on the drops are checked only by `score`'s measurements (the beat and the level). The report says so |
| Cost                      | About $0.12 (one BGM, and the narration made twice)                                        | About $0.41 (four BGM takes and the narration)                                                                                                                       |

**Update.** Run `npx skills update motion-render motion-render-rich -g`, then step 2 of the install again in a terminal.

**Uninstall.** Run `npm uninstall -g motion-render` and `npx skills remove motion-render motion-render-rich -g`, delete `~/.codex/rules/motion-render.rules`, and restart Codex so that it drops the rule.

## Usage

- Add length, output location or mood in the same request (e.g. "30 seconds", "save it to `~/Movies`", "news-style BGM")
- There is no upper limit on length. Without one, it follows the theme: about a minute for one mechanism, a few minutes for a theme with several steps. Rendering takes about 1-2 minutes per minute of video, depending on the number of cores (`MOTION_RENDER_PAGES`)
- Without an output location, the video goes to `$MOTION_RENDER_OUT_DIR`, or the current directory
- After it is done, ask "change the BGM" or "shorten this part" and only that part is redone
- For an existing Motion film, pass its URL and ask for an MP4. Narration and BGM are added too
- Asking for a promo, beat sync or a rich film picks the rich version (`motion-render-rich`) even without its name. Anything else goes to the default

### Films cut to the beat: the rich version

```
/motion-render:rich Make a promo for …
```

(With the Claude Code plugin. Other agents: see [Supported agents](#supported-agents))

The narration sets the time, the animation builds its big moments inside it, and the music follows those moments (it builds into each drop, and stops dead at most once, where the story holds its breath). The music is Lyria's own performance, generated from a description of what happens on screen at each moment and rearranged bar by bar to land on the cues. Every drum hit is detected in the music: the scenes' own moves start on the beat, and in the drops the thing that drives the story (an engine, a press) answers every kick. Before the build, a critic reviews the key frames; after it, the MP4 is measured for pauses in the narration, the timing of the big moments and the reactions to the hits. A film takes about an hour.

|                           | The default (`motion-render`)                                             | The rich version (`motion-render-rich`)                                                                |
| ------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| For                       | Explaining how something works, quickly                                   | Promos and films that should look and sound rich                                                       |
| Picture                   | Flat cards, labels and a numbered flow, moving with the narration's words | Built around big moments, moving on the beat; three.js, motion blur and a finishing look when they fit |
| Music                     | One BGM at a constant low level under the narration                       | Four Lyria takes, rearranged bar by bar onto the film's cues, with every drum hit detected             |
| Checks                    | The layout check and still frames, then one build                         | The layout check, a preview reviewed by a critic, one build, then a sync report on the MP4             |
| Time (one minute of film) | About 10 minutes                                                          | About an hour                                                                                          |

The default makes the same kind of film as motion-render 1.1, so existing requests keep working the way they did.

### When the agent lacks a feature

The guides use these features when the agent has them. Without one, the agent takes the same steps in a different order.

| Missing feature                                                       | What changes                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subagents (handing work to another agent and getting the result back) | The agent does the rich version's two reviews itself instead of a critic (if it cannot read images either, it reviews only the storyboard and skips the final review). It cannot look with the eyes of someone who does not know how the film was made, and says so in its report. It writes the scenes one after another instead of in parallel, which takes longer (not yet measured) |
| Reading images                                                        | Still frames and the sheet of key frames are not looked at; the film passes on `motion-render check`'s layout check alone (overlaps, things sticking out, text size and so on). The report says that line breaks in headings and the look of the pictures were not checked. The still frames stay on disk for you                                                                       |
| Running commands in the background                                    | The music and sound effects are generated right before they are needed, and the agent waits for them. The total waiting time is the same                                                                                                                                                                                                                                                |

### Commands (used by the agent under the hood)

Each video uses one work directory (`<work>`). Its layout and the `script.json` format are in [SKILL.md](skills/motion-render/SKILL.md) (the default) and [skills/motion-render-rich/SKILL.md](skills/motion-render-rich/SKILL.md) (the rich version, which adds `bpm`, sections and the score).

| Command                                           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `motion-render narrate <work>`                    | Generates narration from `script.json` and writes scene lengths to `timing.json`. With `bpm`, scenes start on beats and sections on bar lines, and a table of the times is printed. It also measures on the audio when each character of the narration is said (`words.json`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `motion-render bgm <work>`                        | With `bpm`, generates four takes from `score.txt` and prints each bar by bar (level, kicks, snares, hats), then a draft of the bars to play for each take, best first. Without it, one piece from the `bgm` prompt in `script.json`. Uses `lyria-4` unless `script.json` names a `bgmModel`. Music made for the same direction is kept and not paid for again, and only takes that failed are made again, while the film's times are as they were. A music file it would make that `audio/bgm.json` does not list (the record is missing or broken, an earlier run left it, or a run stopped before recording it) is kept, and `bgm` stops before asking for anything: move it away or use `--new`. A `.tmp` that a run stopped while saving it left in its place (whole or cut off, no one can tell) stops it even with `--new`: listen to it and move it out of `audio/`. One `bgm` runs at a time for a film: while one runs, another on the same film, plain or beat-synced, by any path, stops before asking. An `audio/bgm.lock` left by a run that was killed is never cleared on its own; check `audio/` as `bgm` says, then delete it. When takes fail and a file would stop the next run (an old take left under a failed number, or the `.tmp` of a take it could not put in place), `bgm` names every such file, says to move each out of `audio/` under a name no file has yet, and says what making the missing takes costs; it moves nothing itself. `--new` makes new music anyway ([cost](docs/api-key.md#free-and-paid-tiers)) |
| `motion-render score <work>`                      | Plays the bars chosen in `script.json`'s `score` onto the film's tempo and bars, hands the drum hits to the film, lists the moments a listener notices (the music drops out, comes back, a lone hit), and checks that the music lands on the cues                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `motion-render sync <work> <mp4>`                 | Measures on the MP4 the pauses in the narration, the change of the picture on each drop and on the final hit, and the reactions to the kicks in the drops (`build` runs it too)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `motion-render sheet <work> <mp4> [out.png]`      | Tiles the MP4's key moments (the middle of each scene, around each drop, the final hit) into one image for a review, with a .txt naming each tile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `motion-render preview <work> [out.png]`          | Before building: runs the layout check and, from only the frames they read (no MP4, tens of seconds), draws the contact sheet for a review and the beat-synced film's sync report. The film is then built once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `motion-render sfx <work>`                        | Generates the sound effects in `script.json` and a `preview.m4a` of them in order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `motion-render prepare <storeDir> <work>/film`    | Motion: expands a Motion film's data into a directory it can render                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `motion-render kit <work>`                        | HTML: sets up `<work>/film` with the player, styles, GSAP and its plugins, three.js, drawing helpers, the Japanese fonts and the scene times. The agent then writes `film/index.html`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `motion-render check <work>/film [<scene file>…]` | Checks the layout every 0.1 s for overlaps, things sticking out of their box or the frame, things hidden under others, text that is too small or too faint, big text gone before it can be read, and, in an HTML film, frames that change after seeking back. Given scene files (HTML; names in `film/scenes/`), checks only their scenes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `motion-render stills <filmDir> <outDir> 0,5,12`  | Writes still frames for checking (and runs the layout check)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `motion-render build <work> [out.mp4]`            | Mixes narration, BGM and sound effects and renders the MP4 (a film cut to the beat at 60 fps, measured with `sync` afterwards). Stops if any is missing, or if the film fails the layout check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `motion-render times <work>`                      | Shows how long each step took, as a table (each command, and the agent's work between them). Time spent waiting for `bgm` or `sfx` when they could not run in the background counts as the agent's work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `motion-render docs`                              | Prints the folder of the guides (SKILL.md and references/), on one line. The rich version finds the default's guides with it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `motion-render --version`                         | Prints the version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

| Environment variable    | Effect                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`        | Required for narration and BGM                                                                          |
| `ELEVENLABS_API_KEY`    | Required for sound effects (none are added without it)                                                  |
| `MOTION_RENDER_OUT_DIR` | Default output directory when `build` gets no output path                                               |
| `CHROMIUM_PATH`         | Use your own Chrome or Chromium instead of the bundled one                                              |
| `FFMPEG_PATH`           | Use your own ffmpeg instead of the bundled one                                                          |
| `MOTION_RENDER_PAGES`   | Browsers that draw frames at once (default: half the cores, at most 8). Lower it if the machine is busy |

## Troubleshooting

| Symptom                                                                                                     | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The browser fails with `bootstrap_check_in ... Permission denied`                                           | It is running inside the agent's sandbox. Check step 4 of the install and [Agent settings](#agent-settings). `motion-render` must run on its own (in some agents, chaining it with `\| grep` or `&&` keeps the setting from applying)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| The browser fails with `sandbox_parameters_mac.mm ... Check failed`, then `SIGTRAP`                         | It is running inside Codex's sandbox (the same cause as `bootstrap_check_in`). Add the rule in [Codex CLI](#codex-cli) and run `motion-render` on its own                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GEMINI_API_KEY is not set`                                                                                 | Check step 3 of the install and restart the agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GEMINI_API_KEY is not set` in Codex CLI, though your shell exports it                                      | Codex passes on only the environment it was started with: start `codex` from a shell that has the key (Codex started from the Dock or Finder may not have it). Under `[shell_environment_policy]` in `~/.codex/config.toml`, two settings can drop it. `ignore_default_excludes = false` drops variables whose names contain `KEY`, `SECRET` or `TOKEN`. `include_only` passes on only the names it lists, so add `GEMINI_API_KEY` to it (and `ELEVENLABS_API_KEY` for sound effects)                                                                                                                                                                                                                                                                                                                                                                 |
| `ELEVENLABS_API_KEY is not set`                                                                             | There is no key for sound effects. Create one ([step by step](docs/elevenlabs-key.md)) or ask the agent to make the video without sound effects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Sound effect generation fails with `HTTP 401` or similar                                                    | The key does not allow Sound Effects, or the balance has run out. Read the reason after the status and check Developers in ElevenLabs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Sound effect generation stops with `came back silent`                                                       | Silence came back three times. Rewrite the `prompt` as a more concrete sound and try again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Narration or BGM generation keeps failing                                                                   | A narration request times out after 90 seconds and is retried up to 3 times. A BGM request waits up to 300 seconds and is sent once: after a timeout, a dropped connection, an HTTP error or an answer without audio it is not asked again (it may already be billed), nor after a safety block or another stop such as `RECITATION` (rewrite the direction; only a safety block on `lyria-4` is known not to be billed). Only a rate limit (HTTP 429) is waited out and asked again: never sooner than its `Retry-After` (seconds or a date) or Gemini's `retryDelay` asks, the later of the two, for up to 3 minutes and 10 waits in all. A wait that would pass that stops it at once. Running `bgm` again makes only what is missing, and each piece it makes is billed. If it still fails, check your API key's permissions, quota and paid tier |
| `motion-render: command not found`, `ERR_MODULE_NOT_FOUND` or `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` | The command is not installed, or updating or moving the skills broke its dependencies or link. Install it again with the two lines in step 2 of the install                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| After installing again, `motion-render docs` still fails or prints a folder other than the skill's          | An older `motion-render` earlier on your `PATH` (an old plugin, or one installed another way) hides the one you installed. Find it with `command -v motion-render`, then put `"$(npm prefix -g)/bin"` first on your `PATH` in your shell profile, or update or remove the older one, and restart the agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ffmpeg fails to download on the first render                                                                | A proxy is blocking downloads from GitHub. Install ffmpeg yourself (it is used from `PATH`) or point `FFMPEG_PATH` at it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Chromium fails to download on first run                                                                     | Point `CHROMIUM_PATH` at your own Chrome or Chromium                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Unknown file extension ".ts"` when running `motion-render`                                                 | Node is older than 22.18. Update Node                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `stills` or `build` stops with lines like `1.1-1.9s: #a and #b partly overlap`                              | The layout check found a problem. The agent fixes `film/index.html` (a Motion film: its scenes in Motion) and checks again. If you edit it yourself, run `motion-render check <work>/film` until it prints `layout ok`; [html-film.md](skills/motion-render/references/html-film.md) explains each message                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `font … "Noto Sans JP" did not load. Run "motion-render kit" again.`                                        | The font files of an HTML film are missing. Run `motion-render kit <work>` again (it keeps `index.html`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Japanese glyphs or line breaks differ slightly from the Motion page                                         | A Motion film is drawn with your OS fonts. An HTML film uses the bundled Noto Sans JP (and Klee One in the hand-drawn looks)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Update (skills CLI)

```sh
npx skills update motion-render motion-render-rich -g
```

An update rebuilds the skills' folders, which removes the dependencies inside them. The agent installs them again on next use (to do it yourself, run the two lines in step 2 of the install).

If you installed `rich` from an earlier version, install it again under its new name, `motion-render-rich`. `rich` is gone from the repository, so `npx skills update` alone does not move you to the new name.

```sh
npx skills remove rich -g
npx skills add umiyosh/motion-render --skill motion-render-rich -g
```

## Uninstall (skills CLI)

```sh
npm uninstall -g motion-render
npx skills remove motion-render motion-render-rich -g
```

The downloaded Chromium is in Playwright's cache (`~/Library/Caches/ms-playwright` on macOS, `~/.cache/ms-playwright` on Linux). Delete it if you no longer need it.

## Security

- While rendering, the film's code (Motion or HTML) cannot reach the network or read files outside the film directory
- Chromium starts with its own sandbox enabled (Playwright disables it by default, so it is turned on explicitly)
- Only the `motion-render` command is taken out of the agent's sandbox
- The API key is read from the environment only and is never written to files or videos

## Development

Run `npm install`, then `make check` before opening a pull request. It runs the same checks as CI: ESLint, Prettier, the TypeScript type check, the unit and render smoke tests with the 80% coverage gate, the quality gate tests, and the quality baseline gate. The smoke tests start headless Chromium against a stub of the Motion player in `tests/fixtures` and against small HTML films made with the kit, so no API key is needed.

CI also checks the skills against the Agent Skills specification (`make skills-validate`, which needs [skills-ref](https://github.com/agentskills/agentskills)) and makes one film with nothing but the skills installed by the skills CLI (`scripts/standalone-smoke.mjs`, with no API keys).

The quality baseline lists the current ESLint warnings and Knip findings. A pull request that adds one or makes one worse fails. After fixing one, run `make quality-baseline` to record the improvement (it refuses to record a regression).

## Layout

```
.claude-plugin/
  marketplace.json        # Claude Code plugin catalog (lists this repository itself)
  plugin.json             # Plugin manifest
bin/motion-render         # Command the plugin puts on PATH (runs the CLI in skills/motion-render)
package.json              # Plugin dependencies, installed by Claude Code with the plugin. `npm run typecheck` checks the scripts
package-lock.json
tsconfig.json             # TypeScript settings (type check only; Node runs the .ts files directly)
commands/rich.md          # /motion-render:rich: a Claude Code plugin command that keeps the earlier name and hands over to motion-render-rich
skills/motion-render-rich/SKILL.md # Instructions for a film cut to the beat (script and big moments, music style, music direction and choosing bars). Uses the command and the references that motion-render docs points to
skills/motion-render/     # The default skill and the command (read by both the skills CLI and the plugin)
  SKILL.md                # Instructions for the agent: setup, and a plain explainer in one pass
  package.json            # The motion-render command and pinned dependencies (playwright-core, ffmpeg-static, gsap, @fontsource/noto-sans-jp, @fontsource/klee-one)
  references/html-film.md # How the agent writes an HTML film: cutting to the beat, layout, motion, and reading the checks
  references/pipeline.md  # How the steps depend on each other (what waits, what runs in the background), and how to add a step
  references/setup.md     # Settings to run it (API keys, network, running outside the sandbox, per agent)
  kit/                    # The player, the beat helpers (beat.js), base styles and drawing styles that `kit` copies into an HTML film, and the parts (parts.css)
  scripts/cli.ts          # The motion-render command (docs prints the guides' folder)
  scripts/beatcli.ts      # The commands of a film cut to the beat (timing table, takes, score, sync)
  scripts/audio.ts        # Narration generation, Gemini calls, audio mixing
  scripts/music.ts        # BGM generation (Lyria): the piece, the takes, what is kept
  scripts/busy.ts         # Waiting out a rate limit (HTTP 429) before asking again
  scripts/score.ts        # Measures takes bar by bar and plays the chosen bars onto the film's bars
  scripts/signal.ts       # Decoding audio, filters and envelopes
  scripts/tempo.ts        # Tempo and downbeat
  scripts/hits.ts         # Drum hits per 16th note
  scripts/sync.ts         # Measures narration, big moments and hits on the MP4
  scripts/repeat.ts       # Finds frames that change after seeking back
  scripts/sfx.ts          # Sound effect generation (ElevenLabs), leveling and the listening file
  scripts/work.ts         # script.json validation and scene timing
  scripts/render.ts       # Rendering Motion and HTML films in the browser
  scripts/kit.ts          # Setting up an HTML film directory
  scripts/layout.ts       # The layout check of HTML films
  scripts/scenes.ts       # Putting the scene files (film/scenes/*.html) into index.html
  scripts/steps.ts        # Logging each command's time and making the per-step table (times)
  scripts/snapshot.js     # Measures boxes and text inside the film page for the layout check
  scripts/json.ts         # Reading JSON from files, APIs and the player without trusting its shape
  scripts/store.ts        # Expanding a Motion store into a film directory
docs/how-it-works.en.svg  # Diagram used in this README
docs/how-it-works.svg     # Diagram used in the Japanese README
.github/workflows/ci.yml  # CI: the checks below on every pull request
Makefile                  # Development commands (`make help`)
eslint.config.js, .prettierrc, knip.json
quality-baseline.json     # Known ESLint warnings and Knip findings to pay back; CI fails if they grow
scripts/quality-gate*.mjs # Compares the current findings with the baseline
scripts/standalone-smoke.mjs # CI check: one film with only the skills-CLI-installed skills and no API keys
tests/                    # Vitest unit tests and render smoke tests (fixture store, a stub player, HTML films)
vitest.config.ts          # Test settings and the 80% coverage gate
```

## License

[MIT](LICENSE)
