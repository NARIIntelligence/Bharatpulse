// Lightweight Firestore REST v1 Client using the verified Firebase ID Token
// Works seamlessly on Google-hosted projects (Zero IAM required) while enforcing firestore.rules

export interface FsConfig {
  projectId: string;
  databaseId: string;
}

export type FsValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FsValue[] } }
  | { mapValue: { fields?: Record<string, FsValue> } };

export interface FsDocument {
  name?: string;
  fields?: Record<string, FsValue>;
  createTime?: string;
  updateTime?: string;
}

export function fsValueType(val: FsValue | undefined): string {
  if (!val) return '<absent>';
  if ('nullValue' in val) return 'nullValue';
  if ('booleanValue' in val) return 'booleanValue';
  if ('integerValue' in val) return 'integerValue';
  if ('doubleValue' in val) return 'doubleValue';
  if ('timestampValue' in val) return 'timestampValue';
  if ('stringValue' in val) return 'stringValue';
  if ('arrayValue' in val) return 'arrayValue';
  if ('mapValue' in val) return 'mapValue';
  return 'unknown';
}

export function toFsValue(val: unknown): FsValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { doubleValue: 0 };
    if (Number.isInteger(val) && Math.abs(val) <= 9007199254740991) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return val.length === 0
      ? { arrayValue: {} }
      : { arrayValue: { values: val.map((item) => toFsValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FsValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFsValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFsValue(val: FsValue | undefined): unknown {
  if (!val) return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((v) => fromFsValue(v));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return undefined;
}

export function fromFsDoc<T = Record<string, unknown>>(doc: FsDocument): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = fromFsValue(v);
  }
  return out as T;
}

function baseDocsUrl(cfg: FsConfig): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    cfg.projectId
  )}/databases/${encodeURIComponent(cfg.databaseId)}/documents`;
}

function docResourceName(cfg: FsConfig, collection: string, docId: string): string {
  return `projects/${cfg.projectId}/databases/${cfg.databaseId}/documents/${collection}/${docId}`;
}

export async function fsGetRawDoc(
  cfg: FsConfig,
  idToken: string,
  collection: string,
  docId: string
): Promise<FsDocument | null> {
  const url = `${baseDocsUrl(cfg)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    const txt = (await resp.text()).replace(/\s+/g, ' ').trim();
    throw new Error(`Firestore GET ${collection}/${docId} failed (${resp.status}): ${txt.slice(0, 480)}`);
  }
  return (await resp.json()) as FsDocument;
}

export async function fsGetDoc<T = Record<string, unknown>>(
  cfg: FsConfig,
  idToken: string,
  collection: string,
  docId: string
): Promise<T | null> {
  const doc = await fsGetRawDoc(cfg, idToken, collection, docId);
  return doc ? fromFsDoc<T>(doc) : null;
}

export interface FsWhereFilter {
  field: string;
  value: string | number | boolean;
}

export async function fsRunQuery<T = Record<string, unknown>>(
  cfg: FsConfig,
  idToken: string,
  collectionId: string,
  filters: FsWhereFilter[] = [],
  limitCount = 200
): Promise<T[]> {
  const url = `${baseDocsUrl(cfg)}:runQuery`;
  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId }],
    limit: limitCount,
  };

  if (filters.length === 1) {
    structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: filters[0].field },
        op: 'EQUAL',
        value: toFsValue(filters[0].value),
      },
    };
  } else if (filters.length > 1) {
    structuredQuery.where = {
      compositeFilter: {
        op: 'AND',
        filters: filters.map((f) => ({
          fieldFilter: {
            field: { fieldPath: f.field },
            op: 'EQUAL',
            value: toFsValue(f.value),
          },
        })),
      },
    };
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!resp.ok) {
    const txt = (await resp.text()).replace(/\s+/g, ' ').trim();
    throw new Error(`Firestore query ${collectionId} failed (${resp.status}): ${txt.slice(0, 480)}`);
  }
  const rows = (await resp.json()) as Array<{ document?: FsDocument }>;
  return rows.filter((r) => Boolean(r.document)).map((r) => fromFsDoc<T>(r.document!));
}

export async function fsCommitSetDoc(
  cfg: FsConfig,
  idToken: string,
  collection: string,
  docId: string,
  data: Record<string, unknown>,
  serverTimestampFields: string[] = ['created_at', 'updated_at']
): Promise<void> {
  const fields: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined && !serverTimestampFields.includes(k)) {
      fields[k] = toFsValue(v);
    }
  }
  const name = docResourceName(cfg, collection, docId);
  const url = `${baseDocsUrl(cfg)}:commit`;
  const write: Record<string, unknown> = {
    update: { name, fields },
  };
  if (serverTimestampFields.length > 0) {
    write.updateTransforms = serverTimestampFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));
  }
  const body = { writes: [write] };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const txt = (await resp.text()).replace(/\s+/g, ' ').trim();
    throw new Error(`Firestore CREATE ${collection}/${docId} failed (${resp.status}): ${txt.slice(0, 480)}`);
  }
}

export async function fsCommitUpdateDoc(
  cfg: FsConfig,
  idToken: string,
  collection: string,
  docId: string,
  updates: Record<string, unknown>,
  serverTimestampFields: string[] = ['updated_at']
): Promise<void> {
  const fields: Record<string, FsValue> = {};
  const fieldPaths: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined && !serverTimestampFields.includes(k)) {
      fields[k] = toFsValue(v);
      fieldPaths.push(k);
    }
  }
  const name = docResourceName(cfg, collection, docId);
  const url = `${baseDocsUrl(cfg)}:commit`;
  const write: Record<string, unknown> = {
    update: { name, fields },
    currentDocument: { exists: true },
  };
  if (fieldPaths.length > 0) {
    write.updateMask = { fieldPaths };
  }
  if (serverTimestampFields.length > 0) {
    write.updateTransforms = serverTimestampFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));
  }
  const body = { writes: [write] };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const txt = (await resp.text()).replace(/\s+/g, ' ').trim();
    throw new Error(`Firestore UPDATE ${collection}/${docId} failed (${resp.status}): ${txt.slice(0, 480)}`);
  }
}

export async function fsDeleteDoc(
  cfg: FsConfig,
  idToken: string,
  collection: string,
  docId: string
): Promise<void> {
  const url = `${baseDocsUrl(cfg)}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`;
  const resp = await fetch(url, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (resp.status === 404) return;
  if (!resp.ok) {
    const txt = (await resp.text()).replace(/\s+/g, ' ').trim();
    throw new Error(`Firestore DELETE ${collection}/${docId} failed (${resp.status}): ${txt.slice(0, 480)}`);
  }
}

export interface FsAtomicWrite {
  collection: string;
  docId: string;
  data: Record<string, unknown>;
  mode: 'create' | 'update' | 'upsert';
  serverTimestampFields?: string[];
}

export function isFirestorePreconditionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('ALREADY_EXISTS') ||
    msg.includes('FAILED_PRECONDITION') ||
    msg.includes('(409)') ||
    msg.includes('(400)') && msg.includes('already exists')
  );
}

/**
 * Executes multiple Firestore writes in a single atomic REST :commit request.
 * Writes with mode: 'create' enforce currentDocument: { exists: false } so
 * simultaneous uploads racing on the same identity key NEVER create duplicates.
 */
export async function fsCommitAtomicWrites(
  cfg: FsConfig,
  idToken: string,
  atomicWrites: FsAtomicWrite[]
): Promise<void> {
  if (atomicWrites.length === 0) return;

  const writes = atomicWrites.map((item) => {
    const tsFields =
      item.serverTimestampFields ??
      (item.mode === 'update' ? ['updated_at'] : ['created_at', 'updated_at']);
    const fields: Record<string, FsValue> = {};
    const fieldPaths: string[] = [];

    for (const [k, v] of Object.entries(item.data)) {
      if (v !== undefined && !tsFields.includes(k)) {
        fields[k] = toFsValue(v);
        fieldPaths.push(k);
      }
    }

    const write: Record<string, unknown> = {
      update: {
        name: docResourceName(cfg, item.collection, item.docId),
        fields,
      },
    };

    if (item.mode === 'create') {
      write.currentDocument = { exists: false };
    } else if (item.mode === 'update') {
      write.currentDocument = { exists: true };
      if (fieldPaths.length > 0) {
        write.updateMask = { fieldPaths };
      }
    }

    if (tsFields.length > 0) {
      write.updateTransforms = tsFields.map((fieldPath) => ({
        fieldPath,
        setToServerValue: 'REQUEST_TIME',
      }));
    }

    return write;
  });

  const resp = await fetch(`${baseDocsUrl(cfg)}:commit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ writes }),
  });

  if (!resp.ok) {
    const txt = (await resp.text()).replace(/\s+/g, ' ').trim();
    throw new Error(`Firestore ATOMIC_COMMIT failed (${resp.status}): ${txt.slice(0, 480)}`);
  }
}
