"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  injectDocumentPipStyles,
  isDocumentPipSupported,
  openDocumentPipWindow,
  type DocumentPipOptions,
} from "@/lib/video/document-pip";
import {
  closeElementPip,
  isElementPipActive,
  isElementPipSupported,
  openElementPip,
} from "@/lib/video/element-pip";

export type CallPipMode = "document" | "element" | null;

function isGestureBlocked(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name: string }).name) : "";
  return name === "NotAllowedError";
}

/**
 * Document PiP (предпочтительно) + Video Element PiP fallback + Media Session
 * для авто-открытия при уходе со вкладки (Chrome, при активной камере/мике).
 */
export function useDocumentPip(options?: {
  /** Видео для стандартного Video PiP, если Document PiP недоступен. */
  getFallbackVideo?: () => HTMLVideoElement | null;
}) {
  const winRef = useRef<Window | null>(null);
  const rootRef = useRef<Root | null>(null);
  const getFallbackVideoRef = useRef(options?.getFallbackVideo);
  getFallbackVideoRef.current = options?.getFallbackVideo;
  const openPipRef = useRef<
    (
      size: DocumentPipOptions,
      source?: "user" | "auto" | "media-session"
    ) => Promise<CallPipMode>
  >(async () => null);

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<CallPipMode>(null);
  const [documentSupported, setDocumentSupported] = useState(false);
  const [elementSupported, setElementSupported] = useState(false);
  /** Авто-запуск заблокирован браузером — нужна кнопка по жесту. */
  const [needsGesture, setNeedsGesture] = useState(false);

  useEffect(() => {
    setDocumentSupported(isDocumentPipSupported());
    setElementSupported(isElementPipSupported());
  }, []);

  const teardownDocument = useCallback(() => {
    rootRef.current?.unmount();
    rootRef.current = null;
    winRef.current = null;
    setMode((m) => (m === "document" ? null : m));
    setOpen((was) => (was ? false : was));
  }, []);

  const close = useCallback(() => {
    try {
      winRef.current?.close();
    } catch {
      /* already closed */
    }
    void closeElementPip();
    rootRef.current?.unmount();
    rootRef.current = null;
    winRef.current = null;
    setMode(null);
    setOpen(false);
  }, []);

  const openDocument = useCallback(
    async (size: DocumentPipOptions) => {
      if (!isDocumentPipSupported()) {
        throw new Error("Document Picture-in-Picture недоступен в этом браузере");
      }
      if (winRef.current && !winRef.current.closed) {
        winRef.current.focus();
        setOpen(true);
        setMode("document");
        return "document" as const;
      }
      await closeElementPip();
      const pip = await openDocumentPipWindow(size);
      injectDocumentPipStyles(pip);
      const host = pip.document.createElement("div");
      host.id = "neodin-pip";
      pip.document.body.append(host);
      rootRef.current = createRoot(host);
      winRef.current = pip;
      setOpen(true);
      setMode("document");
      setNeedsGesture(false);
      pip.addEventListener("pagehide", teardownDocument);
      return "document" as const;
    },
    [teardownDocument]
  );

  const openElement = useCallback(async () => {
    const video = getFallbackVideoRef.current?.() ?? null;
    if (!video || !isElementPipSupported(video)) {
      throw new Error("Picture-in-Picture недоступен в этом браузере");
    }
    try {
      winRef.current?.close();
    } catch {
      /* ignore */
    }
    rootRef.current?.unmount();
    rootRef.current = null;
    winRef.current = null;
    await openElementPip(video);
    setOpen(true);
    setMode("element");
    setNeedsGesture(false);
    return "element" as const;
  }, []);

  const openPip = useCallback(
    async (
      size: DocumentPipOptions,
      source: "user" | "auto" | "media-session" = "user"
    ): Promise<CallPipMode> => {
      const tryElement = async () => {
        if (!isElementPipSupported()) return null;
        try {
          return await openElement();
        } catch {
          return null;
        }
      };

      if (isDocumentPipSupported()) {
        try {
          return await openDocument(size);
        } catch (err) {
          const elementMode = await tryElement();
          if (elementMode) return elementMode;
          if (isGestureBlocked(err) || source !== "user") {
            setNeedsGesture(true);
            if (source !== "user") return null;
          }
          throw err;
        }
      }

      const elementMode = await tryElement();
      if (elementMode) return elementMode;
      if (source !== "user") {
        setNeedsGesture(true);
        return null;
      }
      throw new Error("Picture-in-Picture недоступен в этом браузере");
    },
    [openDocument, openElement]
  );
  openPipRef.current = openPip;

  const render = useCallback((node: ReactNode) => {
    rootRef.current?.render(node);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onLeave = () => {
      if (!isElementPipActive()) {
        setMode((m) => {
          if (m === "element") {
            setOpen(false);
            return null;
          }
          return m;
        });
      }
    };
    document.addEventListener("leavepictureinpicture", onLeave);
    return () => document.removeEventListener("leavepictureinpicture", onLeave);
  }, []);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    // enterpictureinpicture ещё не во всех lib.dom.d.ts
    const session = navigator.mediaSession as MediaSession & {
      setActionHandler(
        action: string,
        handler: MediaSessionActionHandler | null
      ): void;
    };
    try {
      session.setActionHandler("enterpictureinpicture", () => {
        void openPipRef.current({ width: 420, height: 640 }, "media-session");
      });
    } catch {
      /* action не поддерживается */
    }
    return () => {
      try {
        session.setActionHandler("enterpictureinpicture", null);
      } catch {
        /* ignore */
      }
    };
  }, []);

  return {
    open,
    mode,
    supported: documentSupported || elementSupported,
    documentSupported,
    elementSupported,
    needsGesture,
    setNeedsGesture,
    openPip,
    close,
    render,
  };
}
