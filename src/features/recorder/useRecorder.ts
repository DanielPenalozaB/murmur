import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, type NewSession, type Recording } from "../../lib/ipc";
import { useAsk, useNotes } from "../assistant/store";
import { type Leftover, useTranscript } from "../transcript/store";

const STATUS_KEY = ["recording-status"];

/** Writes notes (or at least keeps the user's own) once the session file exists. */
async function afterSave(sessionId: string, { userNotes, transcribed }: Leftover) {
  const settings = await ipc.getSettings();
  if (settings.auto_notes && transcribed) {
    useNotes.getState().generate(sessionId, userNotes);
  } else if (userNotes.trim()) {
    await ipc.saveNotes(sessionId, `## My notes\n\n${userNotes.trim()}`);
  }
}

export function useRecorder() {
  const queryClient = useQueryClient();
  const transcript = useTranscript();
  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: ipc.recordingStatus,
    // Poll fast enough for smooth meters, only while recording.
    refetchInterval: (query) => (query.state.data ? 100 : false),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: STATUS_KEY });

  const start = useMutation({
    mutationFn: ({ session, notes }: { session: NewSession; notes: string }) => {
      const run = transcript.begin(session.title, notes);
      useAsk.getState().clear("live");
      return ipc.startRecording(session, (event) => {
        // A meeting can finish saving after the next one started; it stays out of that view.
        useTranscript.getState().handle(event, run);
        // A saved session changes folder counts and lists.
        if (event.kind === "finished") {
          queryClient.invalidateQueries({ queryKey: ["folders"] });
          queryClient.invalidateQueries({ queryKey: ["sessions"] });
          const left = useTranscript.getState().leftover(run);
          if (event.session) void afterSave(event.session.id, left);
        }
      });
    },
    onSettled: () => {
      refresh();
      // Start remembers the folder, format and languages for the next dialog.
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  const pause = useMutation({ mutationFn: ipc.setRecordingPaused, onSettled: refresh });
  const mute = useMutation({ mutationFn: ipc.setMicMuted, onSettled: refresh });
  const stop = useMutation<Recording>({
    mutationFn: () => {
      transcript.setFinishing(true);
      return ipc.stopRecording();
    },
    onError: () => transcript.setFinishing(false),
    onSettled: refresh,
  });

  const error = start.error ?? pause.error ?? mute.error ?? stop.error;
  return {
    status: status.data ?? null,
    /** `notes` start the user's notes for the meeting (open items carried over). */
    start: (session: NewSession, notes = "") => start.mutate({ session, notes }),
    togglePause: () => status.data && pause.mutate(!status.data.paused),
    toggleMic: () => status.data && mute.mutate(!status.data.mic_muted),
    setPaused: (paused: boolean) => pause.mutate(paused),
    setMicMuted: (muted: boolean) => mute.mutate(muted),
    stop: () => stop.mutate(),
    starting: start.isPending,
    busy: start.isPending || stop.isPending,
    error: error ? String(error) : null,
  };
}
