/**
 * The camera, for receipts and attachments (M16): whether there is one, its live view (the back
 * camera, on a phone), and taking a photo as a JPEG of at most the photo size chosen a side.
 *
 * Its resolution (Kael, 2026-12-21: "super low"): asked for nothing, browsers give a camera's
 * 640×480 video, and a photo was a frame of that. So it asks for the camera's most, takes a
 * still where the browser can (`ImageCapture`, Chrome on Android: the sensor's full photo, not a
 * video frame), and shrinks to the **photo size** chosen in the camera itself: Standard (2,000 px
 * a side) or High (4,000, the default), kept per device. Under the 5 MB an attachment may be,
 * or the server steps it down (images.ts).
 */
import { useEffect, useRef, useState } from "react";

/** The photo sizes, by their longest side. */
export const PHOTO_SIZES = { standard: 2000, high: 4000 } as const;
export type PhotoSize = keyof typeof PHOTO_SIZES;
const SIZE_KEY = "luminous-money:photo-size";
/** What an attachment may be (the ledger's limit), less room to spare. */
const KEPT_BYTES = 4.8 * 1024 * 1024;

/** The photo size this device uses (High unless it chose Standard). */
export function photoSize(): PhotoSize {
  try {
    return localStorage.getItem(SIZE_KEY) === "standard" ? "standard" : "high";
  } catch {
    return "high";
  }
}

function usePhotoSize(): [PhotoSize, (size: PhotoSize) => void] {
  const [size, setSize] = useState<PhotoSize>(photoSize);
  return [
    size,
    (chosen) => {
      setSize(chosen);
      try {
        localStorage.setItem(SIZE_KEY, chosen);
      } catch {
        // Private browsing: it's this session's.
      }
    },
  ];
}

/** Whether the device has a camera: null until known. */
export function useHasCamera(): boolean | null {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.enumerateDevices || !devices.getUserMedia) return setHas(false);
    devices
      .enumerateDevices()
      .then((all) => setHas(all.some((d) => d.kind === "videoinput")))
      .catch(() => setHas(false));
  }, []);
  return has;
}

/** A picture (a photo, a video frame, or an image file) as a JPEG of at most `side` a side,
 * at a quality that keeps it under what an attachment may be. */
async function shrunk(
  source: CanvasImageSource,
  width: number,
  height: number,
  side: number = PHOTO_SIZES[photoSize()]
): Promise<Blob> {
  const scale = Math.min(1, side / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
  const encode = (quality: number) =>
    new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("couldn't take the photo"))),
        "image/jpeg",
        quality
      )
    );
  let blob = await encode(0.88);
  for (const quality of [0.8, 0.7, 0.6]) {
    if (blob.size <= KEPT_BYTES) break;
    blob = await encode(quality);
  }
  return blob;
}

/** A still from the camera at its sensor's full size, where the browser can take one. */
async function still(track: MediaStreamTrack | undefined): Promise<ImageBitmap | null> {
  const Capture = (globalThis as { ImageCapture?: new (t: MediaStreamTrack) => unknown })
    .ImageCapture;
  if (!track || !Capture) return null;
  try {
    const capture = new Capture(track) as { takePhoto(): Promise<Blob> };
    return await createImageBitmap(await capture.takePhoto());
  } catch {
    return null;
  }
}

/** A photo shrunk the same way before it's sent, if it's big (to send less); anything else as
 * it is. The server keeps every image as browsers show it (an iPhone's HEIC becomes a JPEG). */
export async function prepared(file: File): Promise<{ blob: Blob; name: string }> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1_500_000)
    return { blob: file, name: file.name };
  try {
    const bitmap = await createImageBitmap(file);
    if (
      Math.max(bitmap.width, bitmap.height) <= PHOTO_SIZES[photoSize()] &&
      file.size <= KEPT_BYTES
    )
      return { blob: file, name: file.name };
    const blob = await shrunk(bitmap, bitmap.width, bitmap.height);
    return { blob, name: file.name.replace(/\.\w+$/, "") + ".jpg" };
  } catch {
    return { blob: file, name: file.name };
  }
}

/** The camera's live view, filling its box, with a shutter. */
export function CameraView({
  onShot,
  label = "Take photo",
}: {
  onShot: (photo: Blob) => void;
  label?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = usePhotoSize();
  const [taking, setTaking] = useState(false);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let stopped = false;
    navigator.mediaDevices
      ?.getUserMedia({
        // As much as the camera gives (without this, browsers give 640×480).
        video: { facingMode: "environment", width: { ideal: 4096 }, height: { ideal: 3072 } },
        audio: false,
      })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        track.current = s.getVideoTracks()[0];
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play().catch(() => undefined);
        }
      })
      .catch(() => setError("The camera isn't available: allow it, or upload instead."));
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  const shoot = async () => {
    const v = video.current;
    if (!v || !v.videoWidth || taking) return;
    setTaking(true);
    try {
      const side = PHOTO_SIZES[size];
      const photo = await still(track.current);
      onShot(
        photo
          ? await shrunk(photo, photo.width, photo.height, side)
          : await shrunk(v, v.videoWidth, v.videoHeight, side)
      );
    } finally {
      setTaking(false);
    }
  };
  return (
    <div className="camera">
      {error ? (
        <p className="camera-error small">{error}</p>
      ) : (
        <video ref={video} playsInline muted aria-label="Camera" />
      )}
      {!error && (
        <label className="photo-size small">
          <select
            aria-label="Photo size"
            value={size}
            onChange={(e) => setSize(e.target.value as PhotoSize)}
          >
            <option value="high">High (4,000 px)</option>
            <option value="standard">Standard (2,000 px)</option>
          </select>
        </label>
      )}
      {!error && (
        <button
          type="button"
          className="shutter"
          aria-label={label}
          disabled={taking}
          onClick={() => void shoot()}
        >
          <span aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
