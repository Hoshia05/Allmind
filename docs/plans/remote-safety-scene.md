# 원격 방송 안전 화면 (remote safety scene)

For streaming with nobody at the stream PC. When Stan's voice feed is gone and no dashboard is watching from
another device, Allmind switches OBS to a fallback scene, and switches back when the voice returns.
It never stops the stream or the recording. Off by default; code in `src/safety.js`.

Settings (`config.safetyScene`, settings window, applied without a restart): `enabled`, `input` (voice input),
`scene` (fallback scene), `waitSec` (default 15, 5–600).

## Signal

Only `InputVolumeMeters` events drive it (no timers, no polling). One sample of the voice input is:

| sample | meaning |
|---|---|
| **loud** | any channel's peak or input peak ≥ -60 dB (input peak = before the fader, so a muted mic still counts as present) |
| **quiet** | the input is listed, but no channel reaches -60 dB (or it has no channels) |
| **unknown** | the input is not listed: it is not active (not in this scene, removed, renamed). Never counts as quiet |

No meter events for more than 2 s = nothing was observed: both timers start over.
"The voice is back" = loud samples spanning 3 s with no hole longer than 1 s.

## States

- **idle**: nothing switched by Allmind. A *quiet timer* runs only while every cut condition holds.
- **engaged {from, to}**: Allmind switched `from` → `to` (the fallback) and will switch back.
- **held**: somebody changed the scene while engaged. No further cut until the voice has been back once.

| state | event | action | next |
|---|---|---|---|
| any | setting off / input or scene not chosen | nothing at all | idle (timers cleared) |
| idle | quiet sample, OBS live, no other-device dashboard | start / continue the quiet timer | idle |
| idle | loud or unknown sample, not live, other-device dashboard, meter gap | clear the quiet timer | idle |
| idle | scene change or transition (anybody), stream state change | clear the quiet timer | idle |
| idle | quiet timer ≥ `waitSec` | ask OBS: input exists? current scene? scene list? Re-check all conditions; then switch | engaged |
| idle | … but the fallback or the input is missing, or the fallback is already on | nothing; wait another `waitSec` | idle |
| engaged | voice back for 3 s | ask OBS for the current scene; still `to`, and `from` exists → switch to `from` | idle |
| engaged | voice back, but the current scene is not `to` | nothing | held |
| engaged | voice back, but `from` no longer exists | nothing | idle |
| engaged | scene change to anything but `to`, or a scene pressed in Allmind (dashboard, assistant API) | nothing | held |
| engaged | quiet / unknown samples, dashboard connects, stream stops | nothing | engaged |
| held | quiet samples | nothing (never a second cut over his pick) | held |
| held | voice back for 3 s | nothing | idle |
| any | OBS disconnect, scene collection change, settings saved, Allmind restart | forget; never switch back | idle |

## Limits (deliberate)

- After an OBS websocket drop or an Allmind restart while engaged, the fallback stays on: Allmind cannot know
  whether anybody picked a scene meanwhile.
- A voice source that exists only in some scenes is "unknown" elsewhere (no cut), and if the fallback scene does
  not contain it, the return never happens. 방송 전 점검 warns about the second case.
- A dashboard on another device counts while it answers the server's 15 s ping (stale after 40 s), so a vanished
  phone delays the cut by up to 40 s. A locked phone or frozen background tab stops answering and no longer counts.
- A dashboard left open on any other device (for example a PC at home) blocks the cut.
