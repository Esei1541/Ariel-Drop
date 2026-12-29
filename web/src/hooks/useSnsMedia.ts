import { useEffect, useRef, useState } from 'react';
import { ApiClientError, deleteSnsJob, extractSnsMedia } from '../api/client';
import type { SnsJobDto } from '../types/api';
import { snsErrorMessage } from '../utils/snsErrors';
import { parseSnsUrl } from '../utils/snsUrl';

const FALLBACK_MESSAGE = 'SNS 미디어를 불러오지 못했어요. 잠시 뒤에 다시 시도해 주세요.';

/**
 * Has the server fetch the media of pasted links, one after the other, so that they arrive in the
 * order they were pasted. Leaving the screen gives up what is still on its way.
 */
export function useSnsMedia(onExtracted: (job: SnsJobDto) => void) {
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onExtractedRef = useRef(onExtracted);
  onExtractedRef.current = onExtracted;
  /** Links that are not done yet. The first one is being fetched. */
  const queueRef = useRef<string[]>([]);
  const controllerRef = useRef<AbortController | null>(null);

  const run = async () => {
    const controller = new AbortController();
    controllerRef.current = controller;
    setExtracting(true);
    for (let url = queueRef.current[0]; url !== undefined; url = queueRef.current[0]) {
      try {
        const job = await extractSnsMedia(url, controller.signal);
        if (controller.signal.aborted) {
          // It was done a moment before it was given up, so nobody else knows of it.
          void deleteSnsJob(job.jobId).catch(() => {});
          return;
        }
        onExtractedRef.current(job);
      } catch (err) {
        if (controller.signal.aborted) return;
        // The app also ends its requests by itself when it loses its registration.
        if (!(err instanceof ApiClientError)) {
          setError(FALLBACK_MESSAGE);
        } else if (err.code !== 'UPLOAD_ABORTED') {
          setError(snsErrorMessage(err.code, parseSnsUrl(url)?.provider) ?? err.message);
        }
      }
      queueRef.current.shift();
    }
    controllerRef.current = null;
    setExtracting(false);
  };

  const giveUp = () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    queueRef.current = [];
  };

  useEffect(() => giveUp, []);

  return {
    extracting,
    error,
    /** Shows a problem with extracted media that only came up later. */
    showError: setError,
    clearError: () => setError(null),
    extract: (url: string) => {
      setError(null);
      if (queueRef.current.includes(url)) return;
      queueRef.current.push(url);
      if (!controllerRef.current) void run();
    },
    cancel: () => {
      giveUp();
      setExtracting(false);
    },
  };
}
