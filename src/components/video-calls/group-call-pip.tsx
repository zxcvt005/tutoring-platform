"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Room,
  RoomEvent,
  Track,
  type RemoteParticipant,
} from "livekit-client";

function isTeacherIdentity(identity: string): boolean {
  return identity.startsWith("t-");
}

function attachCamera(
  el: HTMLVideoElement | null,
  participant: RemoteParticipant | null
) {
  if (!el) return;
  if (!participant) {
    el.srcObject = null;
    return;
  }
  const pub = participant.getTrackPublication(Track.Source.Camera);
  if (pub?.track) {
    pub.track.attach(el);
    el.muted = true;
    el.playsInline = true;
  } else {
    el.srcObject = null;
  }
}

function attachMic(
  el: HTMLAudioElement | null,
  participant: RemoteParticipant | null
) {
  if (!el) return;
  if (!participant) {
    el.srcObject = null;
    return;
  }
  const pub = participant.getTrackPublication(Track.Source.Microphone);
  if (pub?.track) {
    pub.track.attach(el);
    el.muted = false;
  } else {
    el.srcObject = null;
  }
}

/**
 * Document PiP для группового звонка: только inline-стили
 * (в окне PiP нет Tailwind приложения).
 */
export function GroupCallPip({
  room,
  perspective,
  localLabel,
  localEmpty,
  wantMic,
  wantCamera,
  onReturn,
  onLocalVideo,
}: {
  room: Room | null;
  perspective: "teacher" | "student";
  localLabel: string;
  localEmpty?: string;
  wantMic: boolean;
  wantCamera: boolean;
  onReturn: () => void;
  onLocalVideo: (el: HTMLVideoElement | null) => void;
}) {
  const [attachEpoch, setAttachEpoch] = useState(0);
  const [remoteIds, setRemoteIds] = useState<string[]>([]);

  useEffect(() => {
    if (!room) {
      setRemoteIds([]);
      return;
    }
    const refresh = () => {
      setRemoteIds([...room.remoteParticipants.keys()]);
      setAttachEpoch((n) => n + 1);
    };
    refresh();
    room.on(RoomEvent.ParticipantConnected, refresh);
    room.on(RoomEvent.ParticipantDisconnected, refresh);
    room.on(RoomEvent.TrackSubscribed, refresh);
    room.on(RoomEvent.TrackUnsubscribed, refresh);
    room.on(RoomEvent.TrackMuted, refresh);
    room.on(RoomEvent.TrackUnmuted, refresh);
    return () => {
      room.off(RoomEvent.ParticipantConnected, refresh);
      room.off(RoomEvent.ParticipantDisconnected, refresh);
      room.off(RoomEvent.TrackSubscribed, refresh);
      room.off(RoomEvent.TrackUnsubscribed, refresh);
      room.off(RoomEvent.TrackMuted, refresh);
      room.off(RoomEvent.TrackUnmuted, refresh);
    };
  }, [room]);

  const remotes: RemoteParticipant[] = [];
  if (room) {
    for (const id of remoteIds) {
      const p = room.remoteParticipants.get(id);
      if (p) remotes.push(p);
    }
  }

  const teacherRemote =
    perspective === "student"
      ? remotes.find((p) => isTeacherIdentity(p.identity)) ?? null
      : null;
  const studentRemotes =
    perspective === "teacher"
      ? remotes
      : remotes.filter((p) => !isTeacherIdentity(p.identity));

  return (
    <div style={shell}>
      <div style={featured}>
        {perspective === "teacher" ? (
          <PipVideoTile
            label={localLabel}
            empty={
              localEmpty ??
              (!wantCamera ? "Камера выключена" : undefined)
            }
            mirror
            mutedBadge={!wantMic}
            attachEpoch={attachEpoch}
            onVideo={onLocalVideo}
          />
        ) : (
          <PipVideoTile
            label={teacherRemote?.name || "Преподаватель"}
            empty={teacherRemote ? undefined : "Ожидание преподавателя"}
            participant={teacherRemote}
            attachEpoch={attachEpoch}
          />
        )}
      </div>
      <div style={grid}>
        {perspective === "student" ? (
          <PipVideoTile
            label={localLabel}
            empty={
              localEmpty ??
              (!wantCamera ? "Камера выключена" : undefined)
            }
            mirror
            mutedBadge={!wantMic}
            attachEpoch={attachEpoch}
            onVideo={onLocalVideo}
          />
        ) : null}
        {studentRemotes.map((p) => (
          <PipVideoTile
            key={p.identity}
            label={p.name || "Участник"}
            participant={p}
            attachEpoch={attachEpoch}
          />
        ))}
        {studentRemotes.length === 0 && perspective === "teacher" ? (
          <div style={emptyTile}>Ожидание участников</div>
        ) : null}
      </div>
      <p style={hint}>
        Мини-окно группового звонка. Полный интерфейс — на странице.
      </p>
      <button type="button" style={returnBtn} onClick={onReturn}>
        На страницу звонка
      </button>
    </div>
  );
}

export function GroupCallPipChrome({
  children,
  onReturn,
}: {
  children: ReactNode;
  onReturn: () => void;
}) {
  return (
    <div style={shell}>
      <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>{children}</div>
      <button type="button" style={returnBtn} onClick={onReturn}>
        На страницу звонка
      </button>
    </div>
  );
}

function PipVideoTile({
  label,
  empty,
  mirror,
  mutedBadge,
  participant,
  attachEpoch,
  onVideo,
}: {
  label: string;
  empty?: string;
  mirror?: boolean;
  mutedBadge?: boolean;
  participant?: RemoteParticipant | null;
  attachEpoch: number;
  onVideo?: (el: HTMLVideoElement | null) => void;
}) {
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  const onVideoRef = useRef(onVideo);
  onVideoRef.current = onVideo;

  useLayoutEffect(() => {
    onVideoRef.current?.(videoEl);
    return () => onVideoRef.current?.(null);
  }, [videoEl]);

  useLayoutEffect(() => {
    if (!participant) {
      if (videoEl) videoEl.srcObject = null;
      if (audioEl) audioEl.srcObject = null;
      return;
    }
    attachCamera(videoEl, participant);
    attachMic(audioEl, participant);
  }, [participant, videoEl, audioEl, attachEpoch]);

  return (
    <div style={tile}>
      <video
        ref={setVideoEl}
        autoPlay
        playsInline
        muted
        style={{
          ...tileVideo,
          transform: mirror ? "scaleX(-1)" : undefined,
        }}
      />
      {participant ? <audio ref={setAudioEl} autoPlay /> : null}
      <span style={name}>
        {label}
        {mutedBadge ? " · мик выкл." : ""}
      </span>
      {empty ? <span style={emptyStyle}>{empty}</span> : null}
    </div>
  );
}

const shell: CSSProperties = {
  display: "flex",
  height: "100%",
  flexDirection: "column",
  gap: 8,
  padding: 8,
};
const featured: CSSProperties = {
  flex: "0 0 38%",
  minHeight: 0,
};
const grid: CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  gap: 6,
  overflowY: "auto",
  alignContent: "start",
};
const tile: CSSProperties = {
  position: "relative",
  minHeight: 88,
  aspectRatio: "16 / 10",
  overflow: "hidden",
  borderRadius: 10,
  background: "#09090b",
  border: "1px solid #27272a",
};
const emptyTile: CSSProperties = {
  ...tile,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "#a1a1aa",
  fontSize: 12,
  gridColumn: "1 / -1",
};
const tileVideo: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  objectFit: "cover",
  background: "#09090b",
};
const name: CSSProperties = {
  position: "absolute",
  left: 6,
  bottom: 6,
  zIndex: 1,
  borderRadius: 999,
  background: "rgba(24,24,27,.86)",
  padding: "2px 7px",
  fontSize: 11,
};
const emptyStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 10,
  textAlign: "center",
  fontSize: 12,
  color: "#a1a1aa",
  pointerEvents: "none",
};
const hint: CSSProperties = {
  margin: 0,
  fontSize: 11,
  color: "#a1a1aa",
};
const returnBtn: CSSProperties = {
  border: 0,
  background: "#2563eb",
  color: "#fff",
  borderRadius: 8,
  padding: "10px 12px",
  fontSize: 13,
};
