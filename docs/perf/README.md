# How Socket keeps the terminal fast

Press ↓ in `socket --help`. A bar moves down. A light sweeps across the logo.
You should be able to press ↓ again right away.

The CLI and the terminal are two programs. The CLI sends text, colors and
images. The terminal draws them. Even on one machine, those bytes have to
move. Over SSH, they can cross a network too.

We try to **draw less, send less and keep less in memory**. The trick is to
keep the same art and timing as we do it.

[First draw](#first-draw) · [Motion](#motion) · [Memory](#memory) ·
[Measure a change](#measure-a-change) · [If a budget fails](#if-a-budget-fails)

## What we count

| Term | What it means |
| --- | --- |
| File size | Bytes on disk. A file can hold more frames than we use. |
| Memory | Space in use while the app runs. Both programs can hold a copy. |
| Transport | How the data gets there, such as a text stream or shared memory. |
| Transfer | One handoff of data. We count how many bytes move. |
| Upload | A transfer that gives the terminal an image to keep. |
| Placement | A short note that says which image to show, where and how much. |
| Traffic | All the bytes we send in a set time or for one task. |
| Budget | How much we allow in a test before we stop to check a change. |

We use 1,000 bytes (B) per KB and 1,000 KB per MB. A millisecond (ms) is
one thousandth of a second.

## First draw

### Move the bar

A terminal is a grid. Each spot has a row and a column. To print a word,
the CLI can move the cursor, set a color and send the letters.

The rounded bar behind the word is an image. Its width comes from the
column count. A long command can wrap and need a taller bar. We send the
bar once, give it an ID and use that ID to move it.

| Action across 92 columns | Dark | Light |
| --- | ---: | ---: |
| Draw the first short bar | 755 B | 731 B |
| Move it one row | 55 B | 55 B |
| Show a hover bar for the first time | 579 B | 583 B |
| Select a two-line row | 910 B | 886 B |
| Go back to a short row | 82 B | 82 B |

Each bar keeps its last two sizes. Going back costs a bit more than a
plain move. We hide the tall bar and show the short one. If nothing moves,
we can skip the write. A new width or color can need fresh pixels. After
a screen clear, the terminal may need the image again.

### Show the first frame

1. Show the first frame with the menu. It costs 16,198 B. Moving it costs 46 B.
2. Give the menu 32 ms to paint while we check the display. Start motion
   once the sheet is ready. With motion off, we skip the sheet.
3. For a command with a spinner, wait 600 ms for motion. A quick command
   can finish first. Local shared memory can get a 160 ms head start.
   Direct uploads wait for the first moving frame.

### Pick a frame rate

**Hz** tells us how often a screen can refresh. **FPS** tells us how many
frames we aim to draw each second. A 120 Hz screen can show a 30 FPS
animation. The same frame can stay up for four refreshes.

On a local Mac with iTerm2, we check the display, power mode and app
settings. We use the slowest listed screen when we can't tell which one
holds the window. We cap motion at 120 FPS. Low power mode defaults to
30 FPS. SSH skips the local checks and starts at 60 FPS.

The dots and the gleam have their own clocks. We pick frames from each
track by time. At a lower rate, we skip frames and keep the same end time.

### Read one sprite sheet

A sprite sheet is one PNG full of small images. The build puts the 60 FPS
frames first. The CLI reads just the rows it needs when it has a safe cut
point. It joins a new start and end to those rows in one buffer.

The old sheet was 7,000 pixels wide. [iTerm2 3.7.10](https://github.com/gnachman/iTerm2/blob/v3.7.10/sources/MetalRenderer/Infrastructure/iTermMetalRenderer.m#L505-L524)
shrinks images over 4,096 pixels on either side before Metal draws them.
This can blur the dots. We now pack 50 shields per row instead of 100.
The sheet is 3,500 pixels wide and twice as tall. Every pixel stays in
place within its frame.

At 60 FPS the new layout adds 17 KB to a direct upload. In a Metal test
on an M3 Max with a 2× display, the full-size texture used 10.0 MB.
The old, scaled texture used 6.3 MB. These sizes can vary by display.

| FPS | Time per frame | PNG used | Direct upload | Chunks |
| ---: | ---: | ---: | ---: | ---: |
| 15 | 66.7 ms | 1,754,454 B | 2,346,743 B | 572 |
| 30 | 33.3 ms | 1,754,454 B | 2,346,743 B | 572 |
| 60 | 16.7 ms | 1,518,911 B | 2,031,686 B | 495 |
| 120 | 8.3 ms | 3,026,278 B | 4,047,893 B | 986 |

**Why is 30 FPS bigger than 60 FPS?** Some frames at 30 FPS sit farther
down the sheet. We have to read through those rows. The first upload is
larger, but the next ten seconds cost about half as much.

If the shield and letters loop at different rates, either one may need a
frame past the cut. We keep the full sheet when a cut could lose a frame.

### Pick a transport

- **Direct.** The CLI packs the image as text with Base64. Three bytes
  become four characters. We send up to 4,096 characters per chunk, plus
  short commands. This works over SSH, in tmux and in screen when the
  terminal can show images.
- **Shared memory.** On a local Mac with iTerm2 3.7.10 or later, the CLI
  can put the PNG in private memory that iTerm2 can open. At 60 FPS the
  name and command take 57 B. Count the 1,518,911 B of PNG data too.
- **Temp file.** If we can't share memory, the help menu can write a
  private PNG and send its path. We clean it up even if the menu closes.
- **Retry.** If iTerm2 says no or stays quiet for 500 ms, the menu sends
  the same sheet directly. We reuse the bytes we read.

## Motion

### Draw only what changed

1. Point to the next part of the sheet. We can move the shield and leave
   the letters still.
2. Send the first sweep with the sheet. Point to each strip of light as
   the dots move. When the same dots light up on the next sweep, reuse
   the same strips. Clear each strip when the light moves past it.
3. If the menu paints again in the same frame, place the strip we have.
4. Send the menu's image moves together so the text and bars line up.
   A logo tick can still draw while the menu is idle.
5. If the output queue fills up, wait for room. Jump to the frame for
   the current time. Replaying old frames would make the keys feel slow.
6. Skip hidden panels during resize. Stop timers and free images on exit.

### Send the light once

At 60 FPS, a frame gets **16.7 ms**. The first time the light crosses
the shield, we know where the dots will be. We can send all 75 strips
in one image before the clock starts. Each tick picks the matching strip.
A late tick uses the latest scheduled frame for both the dots and the light.

Here’s the cost at 60 FPS over a direct link.

| First five seconds | One upload per strip | One upload up front |
| --- | ---: | ---: |
| Extra bytes before motion | 0 B | 215,821 B |
| Bytes during motion | 264,963 B | 32,052 B |
| Total above the main sheet | 264,963 B | 247,873 B |
| Busiest second during motion | 232,970 B | 9,557 B |
| Largest frame during motion | 5,919 B | 202 B |

At 250 KB/s, that frame takes about **0.81 ms** to send, down from
**24 ms**. The trade is about **0.86 seconds** more up front at that speed.
The first frame stays on screen while the images load. These are estimates.
The terminal still needs time to draw.

### Replay the light every five seconds

The dots loop every five seconds. The light used to start again after
5.255 seconds. By then the dots had moved, so we had to send new pixels.

Now the light rests for about 2.745 seconds between sweeps. It moves at
the same speed and meets the same dots each time. The terminal keeps the
strips and uses them again, even after a resize.

At 60 FPS, direct traffic fell from **53,373 B/s to 6,399 B/s** after
startup. The largest frame fell from 6,006 B to 202 B. We counted seconds
10 through 60 in a one-minute run of the encoders. This measures the bytes
the CLI sends. It leaves out the time the terminal takes to draw.

You can try other speeds in the designer. To ship a logo, the dots and
light must repeat together every five seconds. We allow up to half a
second of change to the usual three-second rest. The [art build](../../scripts/refresh/header/gleam.mts)
checks the timing and requires cached strips at 15, 30, 60 and 120 FPS
before it writes any files. A late spinner can load the strips at the
start of the next sweep.

### Share strips across screen speeds

The build checks which frames each screen needs. At 90, 93 and 105 FPS,
every strip matches one in the 120 FPS image. We send that image once
and draw at the screen's own rate. At 75 FPS some strips differ, so we
draw them live.

At 90 FPS on a direct link, the light adds 425,328 B up front. The new
sheet adds 35,044 B. The first five seconds cost about 111 KB more than
before. The next sweep pays that back. After startup,
traffic drops from 79.6 KB/s to 9.7 KB/s. The largest frame drops from
5,901 B to 208 B.

### Share the motion files across previews

The local server keeps one copy of each page until the file changes.
It sends the page and the light masks as gzip if the browser accepts it.
Each page uses the same links for the sheet and the masks that light the dots.
The browser can reuse both files. The v1 view and the reduced motion
view skip both. A saved HTML file keeps the art inside so it works offline.

The designer loops the light. It saves each strip as an `ImageBitmap`
when the browser can make one. At 60 FPS it writes 75 strips on the first
pass. It reuses each strip until the light moves to a new spot on that
frame. The command previews play the light once and skip that cache.

### Count ten seconds of motion

These totals include the first sweep upload. Add the main PNG from the
table above. The two shared columns show both parts of one transfer.

| FPS | Direct stream | Shared stream | Shared pixels | Shared total | Unicode block fallback |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 72,027 B | 16,362 B | 41,641 B | 58,003 B | 32,885 B |
| 30 | 141,718 B | 32,500 B | 81,679 B | 114,179 B | 59,425 B |
| 60 | 279,869 B | 64,130 B | 161,318 B | 225,448 B | 108,615 B |
| 120 | 554,560 B | 129,314 B | 317,950 B | 447,264 B | 205,005 B |

At 60 FPS we draw 600 frames. One frame can place more than one image.

| Work at 60 FPS | Direct stream | Shared stream |
| --- | ---: | ---: |
| Send the first sweep | 215,821 B | 82 B |
| Place images 977 times | 56,702 B | 56,702 B |
| Send new pixels during motion | 0 B | 0 B |
| Move the cursor and clean up | 7,346 B | 7,346 B |

The main sheet and ten seconds of motion take **2,311,555 B** on a direct
link. Add the first frame and bar moves separately. We leave out menu text,
key presses and SSH's own data.

### Use the Unicode block fallback

When images aren't available, we draw three rows of text. The first
colored logo takes 669 B. Each cell can show two colors.

- Split a shield cell into six blocks. Use one color for the shield and
  one for a moving dot. Keep the dots off the edge and the white bolt.
- Pick up to four paths from the image. Start each dot at a different
  time. Keep dots on separate rows and columns.
- A dot lights two blocks as it moves diagonally. Split its light
  between them so it stays dimmer than the bolt.
- The Designer reads the same Unicode characters and colors as the CLI.
  It averages the light across the blocks in each character.
- Track the last colors. Skip the letters when only the shield moves.
  In the menu, paint the changed cells with the next frame. In a spinner,
  move the cursor past cells that stayed the same.

At 60 FPS the spinner sample checks 625 times in ten seconds. Its timer
uses whole milliseconds. It writes text 365 times and skips the other
260 checks. The fallback column above uses this spinner sample.

## Memory

### What ships on disk

| File | Bytes | What it holds |
| --- | ---: | --- |
| `sprites.generated.png` | 3,026,278 | The full sheet for all rates |
| `sprites.generated.json` | 178,372 | Frame times, cuts, masks and the first frame |
| `highlights.generated.bin` | 609,182 | First sweep strips grouped by frame rate |
| `unicode-block.generated.json` | 10,711 | Text shapes, colors and motion |

These are [source files](../../src/utils/terminal/header/). Packaging can
change their size. A small PNG can take more space when the terminal
unpacks it. Each full-color pixel can take four bytes in memory. A 400 × 81 frame
then takes 129,600 B. A 10 × 81 strip takes just 3,240 B.

### First sweep image size

The cache holds four images. Narrow strips share rows to keep each image
small. The terminal unpacks just the image it needs.

| FPS | Compressed pixels | Unpacked pixels |
| ---: | ---: | ---: |
| 15 | 41,641 B | 340,200 B |
| 30 | 81,679 B | 612,360 B |
| 60 | 161,318 B | 1,156,680 B |
| 120 | 317,950 B | 2,313,360 B |

### What we hold and when we let go

- **Sheet.** Read the PNG when motion needs it. Keep the bytes for a
  possible retry. Then let the terminal keep the image by ID.
- **First sweep.** At 60 FPS we read 163,092 B from the cache. We check
  the hash and send 161,318 B of compressed pixels. With shared memory,
  the stream carries just the 82 B message. We keep a small index in the
  CLI. The terminal holds the image until the logo closes.
- **Light masks.** The dots move for 600 frames at 120 FPS. Only the
  first 271 frames can catch the light. Skipping the other 329 masks
  saves 137,381 B in the JSON file. The PNG still has all 600 frames.
- **Missing strips.** If the terminal tells help it lost the image, draw
  the strips live. Unpack one block of masks at a time. Reuse space for
  the pixels and free it when the light leaves.
- **Shared strips.** Keep up to four names per layer while iTerm2 picks
  them up. If it misses one, switch to direct writes. Free any left on exit.

In five local Node runs, the median time to prepare the first 300 frames
and their highlights fell from 0.44 ms to 0.25 ms. This times the warm
encoders in memory. It leaves out the main sheet, terminal and network.

## Measure a change

Run these from the repo root. Use the same Node version for both runs.

1. Run `pnpm run logo:edit`. Open `build/designer/header.generated.html`.
2. Go to **Details → Terminal traffic**. Try each rate and transport.
   The draft uses the last build's pixel costs. After an art change,
   [save and rebuild the art](../../dev/README.md#save-the-art), then run
   `pnpm run logo:edit` again.
3. To get exact byte counts for the saved art, run the sample below.
   It calls the real encoders, fixes the image ID length and plays the
   frames in memory. It sends nothing to your terminal except the report.

```sh
node --input-type=module -e "
  import { measureTraffic } from './scripts/refresh/header/traffic.mts'
  console.log(JSON.stringify(measureTraffic(), null, 2))
"
```

### Time and memory

1. For speed, time the same frames in fresh runs. Keep the first load
   apart from later loops. Compare the middle time across several runs.
2. For memory, check `process.memoryUsage().arrayBuffers` before, during
   and after the sweep. Use `heapUsed` for JS objects and `rss` for the
   whole process in RAM. These counts overlap. Keep them separate.

## If a budget fails

Run the same check as CI and check the saved art.

```sh
pnpm run test:assets test/unit/scripts/refresh/header/traffic.test.mts
pnpm run snapshots:header-gleam --check
```

The [budget test](../../test/unit/scripts/refresh/header/traffic.test.mts)
allows a little room above the samples. It checks bytes and draw counts.
At 60 FPS we allow 300,000 B for ten seconds of direct motion and
245,000 B for shared motion, including the pixels. Both count the preload.
After that, the saved logo must send no new pixels. Each frame must fit
in 240 B.
It caps the decoded 120 FPS opening sheet at 2,350,000 B.
It avoids timing and process memory limits because test machines vary.
The CLI has no traffic meter or hard limit while you use it.

| What grew? | Check first |
| --- | --- |
| First upload | [Which rows the build packs first](../../scripts/refresh/header/gleam.mts) |
| Cache | [Which strips the build saves](../../scripts/refresh/header/highlights.mts) |
| Bar moves or highlights | [Image IDs, sizes and empty strips](../../src/utils/terminal/header/render.mts) |
| Shared stream | [Local support and retries](../../src/utils/terminal/kitty/transfer.mts) |
| Unicode block writes | [Which cells changed](../../src/utils/terminal/header/block-logo.mts) |

Fix extra work first. If a new design needs more bytes, show the old
and new counts. Explain what users gain. Update the affected limit and
sample together. Check the artwork at each rate before you ship it.
