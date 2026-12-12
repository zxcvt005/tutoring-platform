/**
 * Fallback: стандартный Video Picture-in-Picture для одного <video>.
 * Document PiP предпочтительнее (несколько участников + UI), но не везде есть.
 */

export function isElementPipSupported(
  video?: HTMLVideoElement | null
): boolean {
  if (typeof document === "undefined") return false;
  if (!document.pictureInPictureEnabled) return false;
  if (video && typeof video.requestPictureInPicture !== "function") return false;
  return typeof HTMLVideoElement !== "undefined";
}

export function isElementPipActive(video?: HTMLVideoElement | null): boolean {
  if (typeof document === "undefined") return false;
  const active = document.pictureInPictureElement;
  if (!active) return false;
  if (!video) return true;
  return active === video;
}

export async function openElementPip(video: HTMLVideoElement): Promise<void> {
  if (!isElementPipSupported(video)) {
    throw new Error("Picture-in-Picture недоступен в этом браузере");
  }
  if (document.pictureInPictureElement === video) return;
  if (document.pictureInPictureElement) {
    try {
      await document.exitPictureInPicture();
    } catch {
      /* ignore */
    }
  }
  // Браузеры часто требуют, чтобы видео уже играло.
  try {
    video.muted = true;
    await video.play();
  } catch {
    /* NotAllowedError — requestPictureInPicture всё равно может сработать по жесту */
  }
  await video.requestPictureInPicture();
}

export async function closeElementPip(): Promise<void> {
  if (typeof document === "undefined") return;
  if (!document.pictureInPictureElement) return;
  try {
    await document.exitPictureInPicture();
  } catch {
    /* already closed */
  }
}
