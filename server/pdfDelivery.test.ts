import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import {
  buildContentDispositionHeader,
  deriveStableSigningSecret,
  parseHttpByteRange,
  sanitizeHeaderFileName,
  streamVerifiedDocumentResponse,
} from './pdfDelivery.ts';
import { isLikelyValidPdfBuffer, sha256Hex } from './storageVault.ts';

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: Buffer | null = null;
  let jsonBody: unknown = null;

  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return res;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      }
      return res;
    },
  } as unknown as Response;

  return {
    res,
    get statusCode() {
      return statusCode;
    },
    headers,
    get body() {
      return body;
    },
    get jsonBody() {
      return jsonBody;
    },
  };
}

test('deriveStableSigningSecret prefers explicit env secret and stays deterministic across restarts', () => {
  const explicit = deriveStableSigningSecret({
    envSecret: 'prod-secret-0123456789abcdef',
    projectId: 'dawrfaege',
    firestoreDatabaseId: 'db1',
  });
  assert.equal(explicit, 'prod-secret-0123456789abcdef');

  const fallbackA = deriveStableSigningSecret({
    envSecret: '',
    projectId: 'dawrfaege',
    firestoreDatabaseId: 'ai-studio-c6deeda0-a786-4da7-82b8-2453878a21a2',
    appId: '1:937251732734:web:deed2fb0b470a080fc39af',
  });
  const fallbackB = deriveStableSigningSecret({
    envSecret: undefined,
    projectId: 'dawrfaege',
    firestoreDatabaseId: 'ai-studio-c6deeda0-a786-4da7-82b8-2453878a21a2',
    appId: '1:937251732734:web:deed2fb0b470a080fc39af',
  });
  assert.equal(fallbackA, fallbackB);
  assert.equal(fallbackA.length, 64);
});

test('parseHttpByteRange handles full range, open-ended, suffix, clamping, and 416 invalid ranges', () => {
  assert.equal(parseHttpByteRange(undefined, 1000), null);
  assert.deepEqual(parseHttpByteRange('bytes=0-99', 1000), {
    ok: true,
    start: 0,
    end: 99,
    chunkLength: 100,
  });
  assert.deepEqual(parseHttpByteRange('bytes=900-', 1000), {
    ok: true,
    start: 900,
    end: 999,
    chunkLength: 100,
  });
  assert.deepEqual(parseHttpByteRange('bytes=-128', 1000), {
    ok: true,
    start: 872,
    end: 999,
    chunkLength: 128,
  });
  assert.deepEqual(parseHttpByteRange('bytes=500-5000', 1000), {
    ok: true,
    start: 500,
    end: 999,
    chunkLength: 500,
  });
  assert.deepEqual(parseHttpByteRange('bytes=1500-2000', 1000), {
    ok: false,
    unsatisfied: true,
    totalBytes: 1000,
  });
  assert.deepEqual(parseHttpByteRange('bytes=500-100', 1000), {
    ok: false,
    unsatisfied: true,
    totalBytes: 1000,
  });
});

test('sanitizeHeaderFileName and Content-Disposition preserve readable filename with parentheses safely', () => {
  const safe = sanitizeHeaderFileName('2503270024GHTRID_3731431077-invoice (1).pdf');
  assert.equal(safe, '2503270024GHTRID_3731431077-invoice (1).pdf');
  const cd = buildContentDispositionHeader(false, safe);
  assert.match(cd, /^inline; filename="2503270024GHTRID_3731431077-invoice__1_\.pdf"; filename\*=UTF-8''/);
});

test('Affected production original invoice PDF (inv_mxzur5rm_kfeh8i0j) streams 200 OK, 206 Partial Content, and exact SHA-256', () => {
  const vaultPdf = path.resolve(process.cwd(), '.vault/invoices/inv_mxzur5rm_kfeh8i0j/original.pdf');
  const vaultMetaPath = path.resolve(process.cwd(), '.vault/invoices/inv_mxzur5rm_kfeh8i0j/metadata.json');
  assert.equal(fs.existsSync(vaultPdf), true, 'Expected original PDF in local vault');
  const meta = JSON.parse(fs.readFileSync(vaultMetaPath, 'utf8')) as {
    size_bytes: number;
    file_hash: string;
  };
  const diskBytes = fs.readFileSync(vaultPdf);
  assert.equal(diskBytes.length, 673304);
  assert.equal(diskBytes.length, meta.size_bytes);
  assert.equal(isLikelyValidPdfBuffer(diskBytes), true);
  assert.equal(sha256Hex(diskBytes), meta.file_hash);

  // Full HTTP 200 GET
  const mock200 = createMockRes();
  const req200 = { method: 'GET', headers: { origin: 'https://retailpulse.example' } } as unknown as Request;
  const r200 = streamVerifiedDocumentResponse(req200, mock200.res, {
    filePath: vaultPdf,
    mimeType: 'application/pdf',
    displayFileName: '2503270024GHTRID_3731431077-invoice (1).pdf',
    downloadMode: false,
    expectedSha256: meta.file_hash,
  });
  assert.equal(r200.ok, true);
  assert.equal(mock200.statusCode, 200);
  assert.equal(mock200.headers['content-type'], 'application/pdf');
  assert.equal(mock200.headers['content-length'], '673304');
  assert.equal(mock200.headers['accept-ranges'], 'bytes');
  assert.equal(mock200.headers['x-document-sha256'], meta.file_hash);
  assert.ok(mock200.body);
  assert.equal(sha256Hex(mock200.body), meta.file_hash);

  // Partial HTTP 206 Range request (first 65536 bytes)
  const mock206 = createMockRes();
  const req206 = { method: 'GET', headers: { range: 'bytes=0-65535' } } as unknown as Request;
  const r206 = streamVerifiedDocumentResponse(req206, mock206.res, {
    filePath: vaultPdf,
    mimeType: 'application/pdf',
    displayFileName: '2503270024GHTRID_3731431077-invoice (1).pdf',
    downloadMode: false,
    expectedSha256: meta.file_hash,
  });
  assert.equal(r206.ok, true);
  assert.equal(mock206.statusCode, 206);
  assert.equal(mock206.headers['content-range'], 'bytes 0-65535/673304');
  assert.equal(mock206.headers['content-length'], '65536');
  assert.equal(mock206.body?.length, 65536);
  assert.equal(mock206.body?.subarray(0, 5).toString('ascii'), '%PDF-');

  // HEAD request returns headers with no body
  const mockHead = createMockRes();
  const reqHead = { method: 'HEAD', headers: {} } as unknown as Request;
  const rHead = streamVerifiedDocumentResponse(reqHead, mockHead.res, {
    filePath: vaultPdf,
    mimeType: 'application/pdf',
    displayFileName: '2503270024GHTRID_3731431077-invoice (1).pdf',
    downloadMode: false,
    expectedSha256: meta.file_hash,
  });
  assert.equal(rHead.ok, true);
  assert.equal(mockHead.statusCode, 200);
  assert.equal(mockHead.headers['content-length'], '673304');
  assert.equal(mockHead.body, null);

  // Invalid Range returns 416
  const mock416 = createMockRes();
  const req416 = { method: 'GET', headers: { range: 'bytes=9999999-10000000' } } as unknown as Request;
  const r416 = streamVerifiedDocumentResponse(req416, mock416.res, {
    filePath: vaultPdf,
    mimeType: 'application/pdf',
    displayFileName: '2503270024GHTRID_3731431077-invoice (1).pdf',
    downloadMode: false,
    expectedSha256: meta.file_hash,
  });
  assert.equal(r416.ok, false);
  assert.equal(mock416.statusCode, 416);
  assert.equal(mock416.headers['content-range'], 'bytes */673304');
});
