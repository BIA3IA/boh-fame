import type { ApiError as ApiErrorBody } from "@boh/contracts";
import { ApiError } from "./api.ts";

/**
 * A file sent as the raw request body, with upload progress (fetch has none):
 * a video from the phone can take a while on mobile data.
 */
export function uploadFile<T>(path: string, file: Blob, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/v1${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("accept", "application/json");
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.upload.onload = () => onProgress(1);
    xhr.onerror = () => reject(new ApiError(0, "NETWORK", "Il caricamento si è interrotto. Controlla la connessione e riprova.", {}, undefined, true));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        // A proxy answered with something that is not our JSON (e.g. a body-size page).
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      const body = (data as ApiErrorBody | null)?.error;
      if (body) return reject(new ApiError(xhr.status, body.code, body.message, body.fieldErrors ?? {}, body.currentVersion, body.retryable, body.details ?? {}));
      if (xhr.status === 413) return reject(new ApiError(413, "VIDEO_TOO_LARGE", "Il video è troppo grande: salvalo in una qualità più bassa e riprova."));
      reject(new ApiError(xhr.status, "DEPENDENCY_UNAVAILABLE", "Il caricamento non è andato a buon fine. Riprova tra poco.", {}, undefined, true));
    };
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}
