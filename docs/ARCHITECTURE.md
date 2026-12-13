# Murmur architecture

Local-first meeting transcription for macOS (Teams, Meet, Slack huddles). Audio never
leaves the machine; the LLM is local (Ollama) by default, cloud (Claude/Gemini with the
user's own API key) only when the user opts in for that session.

## Data flow

```
┌────────────── macOS ──────────────┐
│ Mic ── audiocap --source mic ─────┤ Swift helper, one
│ System ─ audiocap --source system ┤ process per channel:
│   (Core Audio process tap)        │ 16 kHz mono f32 on stdout
└─────────────────────────┼─────────┘
                          ▼
        murmur-audio: 100 ms frames per channel → WAV tracks + earshot VAD
                          │  SpeechChunk { channel, start_ms, samples }
                          ▼
        murmur-stt: whisper.cpp (whisper-rs, Metal) worker thread
                          │  Segment { start, end, channel, text }
                          ▼
        session actor (src-tauri, tokio) ── append ──► transcript (in memory + SQLite)
            │                    │                              │
            │ tauri::ipc::Channel│ Ask question                 │ Stop
            ▼                    ▼                              ▼
        React UI          murmur-llm: transcript prefix   diarize (sherpa-onnx) → summary
        (live lines)      + question → stream answer      → murmur-store writes .md/.txt
```

Speaker identity has two layers:

1. **Live:** the channel decides it. Mic = "Me", system audio = "Them". Free and reliable.
2. **After stop:** sherpa-onnx speaker embeddings cluster the System channel into
   Speaker 1..N. The user renames them, and names are remembered as voiceprints later.

## Repo layout

```
murmur/
├── Cargo.toml              Cargo workspace (shared deps + release profile)
├── src/                    React 19 + TypeScript UI (Vite, Tailwind v4)
├── src-tauri/              Tauri 2 shell: commands, session actor, app state
├── crates/
│   ├── murmur-core/        domain types only (Session, Segment, Speaker…), no I/O
│   ├── murmur-audio/       capture, resampling, VAD chunking
│   ├── murmur-stt/         Transcriber trait, whisper + diarization
│   ├── murmur-llm/         Provider enum, prompt builders, streaming clients
│   └── murmur-store/       Markdown/TXT export, SQLite index (FTS5)
├── native/audiocap/        Swift package: mic + system audio capture helper (sidecar)
├── models/                 downloaded models (git-ignored)
└── docs/adr/               architecture decision records
```

Rule: crates depend on `murmur-core` and nothing above them; only `src-tauri` knows about
Tauri. That keeps the hard parts (audio, STT, prompts) unit-testable with `cargo test`.

## Libraries

| Concern | Choice |
|---|---|
| App shell | Tauri 2 |
| UI | React 19, TypeScript, Vite, Tailwind v4, TanStack Query (server state), Zustand (UI state) |
| Notes | Markdown textarea + `react-markdown`/`remark-gfm` rendering (a rich editor can come later) |
| Typed IPC | `tauri-specta` to generate TS bindings from Rust commands (milestone 2) |
| Async runtime | tokio |
| Mic capture | Swift helper, AVAudioEngine |
| System audio | Swift helper, Core Audio process taps (macOS 14.4+) |
| Resampling | AVAudioConverter (in the helper) |
| WAV files | `hound` |
| VAD | `earshot` (pure Rust, no ONNX runtime); chunks cut after 600 ms silence, max 15 s |
| STT | `whisper-rs` (whisper.cpp, Metal); default model large-v3-turbo q5; `ggml-base` for language ID in mixed-language meetings |
| Diarization | official `sherpa-onnx` crate: pyannote segmentation 3.0 + NeMo TitaNet small embeddings (static link) |
| UI type & icons | Newsreader + Hanken Grotesk via `@fontsource-variable` (bundled, no network), `lucide-react` |
| HTTP / streaming | `reqwest` + SSE parsing for Ollama, Anthropic, Gemini |
| Secrets | `security-framework` (macOS Keychain); API keys never reach the webview |
| Database | `rusqlite` (bundled, FTS5) |
| Logging | `tracing` |

## Speaker review

Names are checked against voices on the Speakers screen (`murmur_stt::review`): the
speakers sharing a name should sound alike (below 50% similarity they're probably two
people), and two remembered voices that sound alike (60%+) but never met in one meeting
may be one person. Correcting or removing a name rebuilds the remembered voice from the
speakers still under it (`Index::rebuild_voice`), since `remember_voice` only averages
in. Correcting a name leaves the notes alone; only a "Speaker N" is replaced there.
"Looks right" stores the finding's key in `review_dismissed`.

## Playback

A session page plays its recording: the two tracks are mixed on the fly into a 16-bit WAV
(`murmur_audio::MixedWav`) and served by byte range from the `murmur-audio://localhost/<id>`
scheme (`src-tauri/src/playback.rs`), so seeking an hour-long meeting only reads the part
being played and nothing extra is written to disk. Transcript timestamps play from that
turn, citations move the player to their moment, and the turn being heard is marked. The
player is hidden once a session's audio is deleted. "In transcript" scrolls to the turn being
heard.

## During calls

While recording, `src-tauri/src/moments.rs` watches each final line from the call for the
user's name (Settings → Your name: "Full Name, Nickname", plus the first name;
`murmur_core::mention`, accent- and case-insensitive, whole words). A line that names
them, or asks them something, is a moment: when Murmur isn't in front it shows a card over
other apps (and a notification), at most one per 20 s. Global shortcuts, taken only while
recording, add the other two kinds: ⌃⌥M marks the moment, ⌃⌥N opens a one-line note box
timed to when it was pressed. Every moment is sent to the main window, which appends a
timestamped line to the user's notes for the meeting (`- [12:04] Asked me: “…”`), so the
notes expand it and keep it under "My notes"; the transcript and the player's timeline mark
those lines (`momentsInNotes`). The Ready screen and the live notes card list the shortcuts
(`CallShortcuts`), flagging one another app holds (`call_shortcuts`: while recording, whether
Murmur took it; otherwise it's tried for a moment). While recording, the menu-bar menu also
offers Mark moment and Quick note… with the same keys.

## Action items

The Action items screen lists every `- [ ] Who: task` line from the notes of all sessions
(`Index::sessions_with_tasks`); the notes stay the source of truth. The UI reads the owners
("Ana and Bo"), the `[mm:ss]` citation and a due date said in English or Spanish ("by
Friday", "(due date: 5th)", "next week"), counted from the meeting's day
(`src/features/actions/actions.ts`). Tasks for "Me", or for the name in Settings → Your
name, are the user's. Ticking one rewrites that line in the session file and the index
(`murmur_store::set_task`), refusing if the line is no longer a task. Select (or ⌘-click)
marks several done or not done at once.

The notes and Ask prompts get the names from Your name, so the model writes tasks given to
any of them (or a spelling that sounds like one) as `Me`. The New session dialog offers the
open tasks of earlier meetings in the chosen notebook ("Follow up on"; the last meeting's are
ticked, except in the vault root). The ticked ones start the user's notes as plain bullets
under "Open items from earlier meetings:", so they aren't counted as tasks again, survive a
regeneration through "## My notes", and make the notes prompt add a `## Follow-ups` section
saying what became of each.

## Updates

The Tauri updater plugin reads `latest.json` from the latest GitHub release, checks the
update's signature against `plugins.updater.pubkey`, replaces the app and relaunches
(`src/features/updates`). Release builds are signed with a stable self-signed identity so
macOS keeps the app's permissions across updates; see [RELEASING.md](RELEASING.md).

## Capture recovery

Each channel's helper is restarted when it stops sending audio (10 s) or exits, and the gap
is recorded as silence. A Bluetooth headset can get stuck after an output change: every start
on it hangs, then fails with `kAudioHardwareNotRunningError`, until the call ends. So after
two microphone helpers in a row that never delivered audio, the next one runs with
`--fallback`, which records another input (the built-in microphone when there is one), and
back again if that one fails too. The live screen says when the microphone stopped sending
audio (`mic_stalled`) and when another input is being recorded (`mic_fallback`).

## Problem log

Warnings, errors and panics are appended to `~/Library/Logs/dev.murmur.app/murmur.log`
(rotated to `murmur.log.1` past 1 MB); dev builds also print info-level logs to the
terminal. Worth logging there: anything that explains a bad recording afterwards, such as
helper restarts, the microphone sending digital silence (with the device it came from), and
failed transcription, re-transcription, saving or LLM calls. Nothing from the meeting
itself (transcript text, audio) goes in the log.

## Key decisions

- [ADR-001](adr/001-tauri-rust-core.md): Tauri + Rust core rather than Electron or SwiftUI
- [ADR-002](adr/002-system-audio-swift-helper.md): system audio via a Swift sidecar
- [ADR-003](adr/003-files-are-source-of-truth.md): Markdown/TXT files are the source of truth, SQLite is an index
- [ADR-004](adr/004-ask-prompt-layout.md): Ask uses an append-only transcript prefix
- [ADR-005](adr/005-mixed-language-meetings.md): meetings that mix languages are split at language switches
- Models load only for the work that needs them: Whisper (turbo + base) when a recording or
  re-transcription starts, the speaker model for each identification, and all are freed when
  that's done (`recording::release_models`). Start waits a few seconds for the load. Freeing
  them also matters at exit: whisper.cpp's Metal backend aborts the process if a model is still
  loaded then.

## Milestones

1. **Capture:** mic + system audio → two WAV files, with start/pause/stop. ✅ (in-app permissions screen still to do)
2. **Live transcript:** VAD → whisper → segments streamed to the UI. ✅ (typed IPC via tauri-specta deferred)
3. **Library:** folders, sessions, SQLite index (FTS5), Markdown/TXT export. ✅ (notes editor moves to milestone 4 with AI notes; re-indexing files edited outside the app still to do)
   - Mixed-language meetings (English ↔ Spanish switches) ✅
4. **Intelligence:** Ask panel (streaming answers with timestamp citations), post-meeting summary, provider settings + Keychain. ✅
   - Ask works live and on saved sessions ("/btw" prefix accepted, ⌘K to focus); citations jump to the transcript.
   - Notes (summary, decisions, action items, open questions) are written when a recording stops, from the transcript plus the user's own notes, which are kept verbatim under "My notes".
   - Notes live in the session file between `<!-- murmur:notes -->` markers, so regenerating or editing them never touches the transcript or edits made outside those markers.
5. **Speakers:** post-meeting diarization, rename speakers, voiceprints. ✅
   - After Stop, the system-audio track is diarized; speakers are numbered by first appearance and voices matching a remembered one (cosine ≥ 0.6) are named automatically.
   - Renaming rewrites the transcript section of the file, replaces the old name in the notes, and remembers the voice (averaged voiceprint per name).
   - Speakers from before a voice was remembered show it as a suggestion ("Ana? ✓ ✕") when opening the session, at the same 0.6 bar and never for a name already in the meeting. ✓ renames them; ✕ is stored per speaker so that name isn't offered again.
   - Live drafts: the base model transcribes the utterance in progress every 1.5 s; the final turbo line replaces it.
   - UI rebuilt from the Google Stitch screens (live session, post-meeting notes, library, search, speaker directory, preferences, new session sheet).
6. **Polish:** meeting auto-detect, menu-bar recorder, signing + notarization, auto-update.
   - Meeting auto-detect: `audiocap --watch-mic` reports the bundle IDs of processes using
     audio input (Core Audio process objects, no mic permission needed). Once a calling app
     (Teams, Slack, Zoom, FaceTime, Webex, Discord) or a browser has held the mic for 3 s,
     Murmur offers to record: a banner in the window, or, when Murmur is in the background,
     a small always-on-top card (transparent window, hence `macOSPrivateApi`) whose Record
     brings the window forward with the New session dialog. Once per call; never while
     recording.
   - When a detected call ends (mic released for 5 s) while Murmur is recording, the same
     card or banner offers to stop.
   - Menu-bar recorder: a template icon drawn in code with the elapsed time beside it; Start
     (last folder, format and languages, titled after a detected call), Pause, mic off/on and
     Stop. Menu actions are emitted to the main webview, which runs them like its own buttons,
     so closing the window only hides it and Murmur keeps running in the menu bar.
   - Permissions: `audiocap --permissions` reports microphone (AVCaptureDevice) and system-audio access. System audio has no public status API, so TCC's `TCCAccessPreflight` is looked up at runtime and reports "unknown" if it's missing. Live names a denied permission and opens its System Settings pane; it's checked again whenever the window comes to the front. "Not asked yet" isn't flagged, since macOS asks when recording starts.
   - Library management: rename, move and delete sessions (the session page's ⋯ menu) and folders (the folder page). Select on a notes list (or ⌘-click) picks several sessions to move, delete or free their audio; they're changed one at a time with the same commands, and the ones that fail stay selected. The vault file moves first, with its header updated, and the index follows; a file is never overwritten. Folders are deleted only when they hold no sessions and none of the user's own files.
   - Files moved or renamed in Finder are found again at launch and whenever the window comes to the front: Markdown by the `session:` id in its frontmatter, plain text by file name. A session whose file was deleted outside Murmur and isn't found shows "File missing": its page offers to write the file again from the index (`restore_session_file`), saving notes to it is refused with that explanation, and its action items are hidden.
   - The vault folder is chosen with Finder's picker (dialog plugin, called from Rust). Applying a new one moves each session file and notebook folder to the same place there, never overwriting; the user's other files stay in the old folder. It's refused while recording or re-transcribing.
   - Deleting a session's audio keeps the transcript and notes; such a session can't be re-transcribed. Settings shows how much space recordings take.
