export interface ChunkedDownloadOptions {
  chunkSizeBytes?: number;
  onProgress?: (percent: number) => void;
  fetchFn?: typeof fetch;
}

/**
 * Fetches binary media (MP4 / WAV / ZIP) in bounded HTTP Byte-Range chunks (default 4 MiB)
 * so large 2-minute videos and Jianying project archives never exceed reverse-proxy
 * single-response size limits (such as Cloud Run's 32 MiB ceiling) and always trigger a
 * reliable same-origin Blob download inside sandboxed preview iframes.
 */
export async function fetchBinaryInRangeChunks(
  url: string,
  mimeType: string,
  options?: ChunkedDownloadOptions
): Promise<Blob> {
  const chunkSize = Math.max(
    256 * 1024,
    options?.chunkSizeBytes ?? 4 * 1024 * 1024
  );
  const fetchImpl = options?.fetchFn ?? fetch;

  const firstEnd = chunkSize - 1;
  const firstRes = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Range: `bytes=0-${firstEnd}`,
    },
  });

  if (!firstRes.ok) {
    throw new Error(`下载媒体失败 (HTTP ${firstRes.status})`);
  }

  // Server returned full representation in a single 200 OK response
  if (firstRes.status !== 206) {
    const buf = await firstRes.arrayBuffer();
    options?.onProgress?.(100);
    return new Blob([buf], {
      type: firstRes.headers.get('Content-Type') || mimeType,
    });
  }

  const contentRange = firstRes.headers.get('Content-Range') ?? '';
  // Format: bytes 0-4194303/18452910
  const match = /bytes\s+(\d+)-(\d+)\/(\d+)/i.exec(contentRange);
  const firstBuf = await firstRes.arrayBuffer();

  if (!match) {
    options?.onProgress?.(100);
    return new Blob([firstBuf], {
      type: firstRes.headers.get('Content-Type') || mimeType,
    });
  }

  const totalBytes = Number(match[3]);
  const parts: ArrayBuffer[] = [firstBuf];
  let downloadedBytes = firstBuf.byteLength;

  if (totalBytes > 0) {
    options?.onProgress?.(
      Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
    );
  }

  while (downloadedBytes < totalBytes) {
    const nextStart = downloadedBytes;
    const nextEnd = Math.min(totalBytes - 1, nextStart + chunkSize - 1);
    const partRes = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Range: `bytes=${nextStart}-${nextEnd}`,
      },
    });

    if (!partRes.ok) {
      throw new Error(`分片下载中断 (HTTP ${partRes.status})`);
    }
    if (partRes.status !== 206) {
      // Unexpected full fallback response; avoid duplicating already-read prefix
      const fullBuf = await partRes.arrayBuffer();
      options?.onProgress?.(100);
      return new Blob([fullBuf], {
        type: partRes.headers.get('Content-Type') || mimeType,
      });
    }

    const partBuf = await partRes.arrayBuffer();
    if (partBuf.byteLength === 0) {
      break;
    }
    parts.push(partBuf);
    downloadedBytes += partBuf.byteLength;
    options?.onProgress?.(
      Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
    );
  }

  options?.onProgress?.(100);
  return new Blob(parts, {
    type: firstRes.headers.get('Content-Type') || mimeType,
  });
}

export async function triggerIframeSafeDownload(
  url: string,
  filename: string,
  mimeType: string,
  options?: ChunkedDownloadOptions
): Promise<void> {
  const blob = await fetchBinaryInRangeChunks(url, mimeType, options);
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15_000);
}
