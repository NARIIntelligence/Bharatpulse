import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { isLikelyValidPdfBuffer, sha256Hex } from './storageVault.ts';

export interface ParsedByteRange {
  ok: true;
  start: number;
  end: number;
  chunkLength: number;
}

export interface UnsatisfiedByteRange {
  ok: false;
  unsatisfied: true;
  totalBytes: number;
}

export type ByteRangeParseResult = ParsedByteRange | UnsatisfiedByteRange | null;

/**
 * Derives a stable HMAC signing secret for expiring invoice links.
 * - Prefers explicit `INVOICE_SIGNING_SECRET` environment variable in production.
 * - Falls back to a deterministic key derived from the Firebase project/database/app
 *   configuration so Cloud Run scale-out instances or container restarts do not break
 *   in-flight signed URLs or WhatsApp retailer links with false 403 JSON errors.
 */
export function deriveStableSigningSecret(params: {
  envSecret?: string;
  projectId: string;
  firestoreDatabaseId: string;
  appId?: string;
}): string {
  const explicit = String(params.envSecret || '').trim();
  if (explicit.length >= 16) {
    return explicit;
  }
  const seed = [
    'retailpulse-invoice-signing-v2',
    params.projectId.trim(),
    params.firestoreDatabaseId.trim(),
    String(params.appId || '').trim(),
  ].join('|');
  return crypto.createHash('sha256').update(seed, 'utf8').digest('hex');
}

/**
 * Parses a single HTTP `Range: bytes=...` header according to RFC 7233.
 * Returns:
 * - `null` if no Range header was sent or header is not `bytes=`
 * - `{ ok: true, start, end, chunkLength }` for a valid satisfiable byte range (HTTP 206)
 * - `{ ok: false, unsatisfied: true, totalBytes }` for an invalid/out-of-bounds range (HTTP 416)
 */
export function parseHttpByteRange(
  rangeHeader: string | undefined,
  totalBytes: number
): ByteRangeParseResult {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return null;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return { ok: false, unsatisfied: true, totalBytes: Math.max(0, totalBytes) };
  }

  // Handle single byte-range spec (if multiple ranges requested, serve the first range or fall back cleanly)
  const spec = trimmed.slice('bytes='.length).split(',')[0]?.trim() || '';
  const dashIdx = spec.indexOf('-');
  if (dashIdx < 0) {
    return { ok: false, unsatisfied: true, totalBytes };
  }

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  let start: number;
  let end: number;

  if (startStr === '' && endStr !== '') {
    // Suffix byte range: bytes=-500 -> last 500 bytes
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return { ok: false, unsatisfied: true, totalBytes };
    }
    start = Math.max(0, totalBytes - suffixLen);
    end = totalBytes - 1;
  } else if (startStr !== '' && endStr === '') {
    // Open-ended range: bytes=1024-
    start = Number.parseInt(startStr, 10);
    end = totalBytes - 1;
  } else if (startStr !== '' && endStr !== '') {
    start = Number.parseInt(startStr, 10);
    end = Number.parseInt(endStr, 10);
  } else {
    return { ok: false, unsatisfied: true, totalBytes };
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalBytes ||
    end < start
  ) {
    return { ok: false, unsatisfied: true, totalBytes };
  }

  const clampedEnd = Math.min(end, totalBytes - 1);
  return {
    ok: true,
    start,
    end: clampedEnd,
    chunkLength: clampedEnd - start + 1,
  };
}

export function sanitizeHeaderFileName(rawName: string, fallback = 'invoice.pdf'): string {
  const base = path.basename(String(rawName || '').trim() || fallback);
  const cleaned = base
    .replace(/[\r\n"\\]/g, '_')
    .replace(/[^a-zA-Z0-9._ ()-]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return cleaned || fallback;
}

export function buildContentDispositionHeader(
  downloadMode: boolean,
  displayFileName: string
): string {
  const safeName = sanitizeHeaderFileName(displayFileName);
  const asciiFallback = safeName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const encodedStar = encodeURIComponent(safeName);
  return `${downloadMode ? 'attachment' : 'inline'}; filename="${asciiFallback}"; filename*=UTF-8''${encodedStar}`;
}

export function applyDocumentCorsHeaders(req: Request, res: Response): void {
  const origin = req.headers.origin;
  if (origin && typeof origin === 'string') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Range, Content-Type');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Type, Content-Length, Content-Range, Accept-Ranges, Content-Disposition, X-Document-Sha256, X-Original-Filename'
  );
  res.setHeader('Vary', 'Origin, Authorization');
}

export interface StreamVerifiedDocumentOptions {
  filePath: string;
  mimeType: string;
  displayFileName: string;
  downloadMode: boolean;
  expectedSha256?: string;
}

/**
 * Validates the on-disk document before streaming and serves it with:
 * - Strict `Content-Type` (enforces `%PDF-` signature for `application/pdf`)
 * - Accurate `Content-Length`
 * - `Accept-Ranges: bytes` + full HTTP `206 Partial Content` / `416` handling
 * - `HEAD` support without streaming body
 * - `X-Document-Sha256` & `X-Original-Filename` for client-side integrity verification
 * Never silently streams an empty, corrupt, or non-PDF payload under `application/pdf`.
 */
export function streamVerifiedDocumentResponse(
  req: Request,
  res: Response,
  options: StreamVerifiedDocumentOptions
): { ok: true; status: number; sizeBytes: number; sha256: string } | { ok: false; status: number; error: string } {
  applyDocumentCorsHeaders(req, res);

  if (!options.filePath || !fs.existsSync(options.filePath)) {
    res.status(404).json({ error: 'Original invoice document file not found on disk.' });
    return { ok: false, status: 404, error: 'Original invoice document file not found on disk.' };
  }

  const stat = fs.statSync(options.filePath);
  const totalBytes = stat.size;
  if (!stat.isFile() || totalBytes <= 0) {
    res.status(422).json({ error: 'Original invoice document is empty (0 bytes).' });
    return { ok: false, status: 422, error: 'Original invoice document is empty (0 bytes).' };
  }

  const normalizedMime = String(options.mimeType || 'application/pdf').split(';')[0].trim().toLowerCase();
  const fileBuffer = fs.readFileSync(options.filePath);

  if (normalizedMime === 'application/pdf' && !isLikelyValidPdfBuffer(fileBuffer)) {
    res.status(422).json({
      error: 'Original invoice document failed %PDF- signature verification (file may be corrupted).',
    });
    return {
      ok: false,
      status: 422,
      error: 'Original invoice document failed %PDF- signature verification.',
    };
  }

  const actualSha256 = sha256Hex(fileBuffer);
  const expectedClean = String(options.expectedSha256 || '').trim().toLowerCase();
  if (expectedClean && expectedClean.length === 64 && actualSha256 !== expectedClean) {
    res.status(422).json({
      error: 'Original invoice document SHA-256 integrity check failed.',
    });
    return {
      ok: false,
      status: 422,
      error: 'Original invoice document SHA-256 integrity check failed.',
    };
  }

  const safeDisplayName = sanitizeHeaderFileName(options.displayFileName);
  res.setHeader('Content-Type', normalizedMime || 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    buildContentDispositionHeader(options.downloadMode, safeDisplayName)
  );
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Document-Sha256', actualSha256);
  res.setHeader('X-Original-Filename', encodeURIComponent(safeDisplayName));

  const parsedRange = parseHttpByteRange(req.headers.range, totalBytes);
  if (parsedRange && !parsedRange.ok) {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${totalBytes}`);
    res.end();
    return { ok: false, status: 416, error: 'Requested byte range is not satisfiable.' };
  }

  if (parsedRange && parsedRange.ok) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalBytes}`);
    res.setHeader('Content-Length', String(parsedRange.chunkLength));
    if (req.method === 'HEAD') {
      res.end();
      return { ok: true, status: 206, sizeBytes: parsedRange.chunkLength, sha256: actualSha256 };
    }
    res.end(fileBuffer.subarray(parsedRange.start, parsedRange.end + 1));
    return { ok: true, status: 206, sizeBytes: parsedRange.chunkLength, sha256: actualSha256 };
  }

  res.status(200);
  res.setHeader('Content-Length', String(totalBytes));
  if (req.method === 'HEAD') {
    res.end();
    return { ok: true, status: 200, sizeBytes: totalBytes, sha256: actualSha256 };
  }
  res.end(fileBuffer);
  return { ok: true, status: 200, sizeBytes: totalBytes, sha256: actualSha256 };
}
