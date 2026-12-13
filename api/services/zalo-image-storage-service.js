const { randomUUID } = require('node:crypto');

const MAX_ZALO_IMAGE_BYTES = 5 * 1024 * 1024;
const DEFAULT_BUCKET = 'zalo-announcements';
const DEFAULT_QR_BUCKET = 'vietqr-payments';
const DEFAULT_QR_URL_TTL_SECONDS = 300;
const QR_PRUNE_GRACE_MS = 60_000;
const QR_BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
const TYPES = new Map([
  [
    'image/jpeg',
    {
      extension: 'jpg',
      signature: b =>
        b.length > 2 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    },
  ],
  [
    'image/png',
    {
      extension: 'png',
      signature: b =>
        b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    },
  ],
  [
    'image/webp',
    {
      extension: 'webp',
      signature: b =>
        b.length >= 12 &&
        b.subarray(0, 4).toString() === 'RIFF' &&
        b.subarray(8, 12).toString() === 'WEBP',
    },
  ],
]);

function storageError(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function decodeImage({ dataBase64, contentType }) {
  if (typeof dataBase64 !== 'string' || !dataBase64)
    throw storageError('INVALID_IMAGE_DATA');
  let data = dataBase64;
  let type = contentType;
  const match = data.match(/^data:([^;,]+);base64,(.*)$/s);
  if (match) {
    type = match[1];
    data = match[2];
  }
  type =
    typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '';
  const spec = TYPES.get(type);
  if (!spec) throw storageError('INVALID_IMAGE_TYPE');
  if (
    data.length % 4 === 1 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data) ||
    (data.includes('=') && data.indexOf('=') < data.length - 2)
  ) {
    throw storageError('INVALID_IMAGE_DATA');
  }
  const buffer = Buffer.from(data, 'base64');
  if (!buffer.length || buffer.length > MAX_ZALO_IMAGE_BYTES)
    throw storageError(
      buffer.length ? 'IMAGE_TOO_LARGE' : 'INVALID_IMAGE_DATA'
    );
  if (buffer.toString('base64') !== data)
    throw storageError('INVALID_IMAGE_DATA');
  if (!spec.signature(buffer)) throw storageError('INVALID_IMAGE_DATA');
  return { buffer, contentType: type, extension: spec.extension };
}

function required(name, env = process.env) {
  const value = env[name];
  if (!value || !String(value).trim())
    throw storageError('STORAGE_NOT_CONFIGURED');
  return String(value).trim();
}

function objectUrl(base, bucket, path) {
  return `${base.replace(/\/+$/, '')}/storage/v1/object/public/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

function encodedObjectPath(path) {
  return String(path).split('/').map(encodeURIComponent).join('/');
}

function signedUrl(base, signedPath, { bucket, path } = {}) {
  const value = String(signedPath || '').trim();
  if (!value) throw storageError('SIGNED_URL_UNAVAILABLE');

  const baseUrl = new URL(base);
  let url;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    url = new URL(value);
  } else if (value.startsWith('/storage/v1/')) {
    url = new URL(`${base.replace(/\/+$/, '')}${value}`);
  } else if (value.startsWith('/object/')) {
    url = new URL(`${base.replace(/\/+$/, '')}/storage/v1${value}`);
  } else {
    url = new URL(
      `${base.replace(/\/+$/, '')}/storage/v1/${value.replace(/^\/+/, '')}`
    );
  }

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.origin !== baseUrl.origin
  ) {
    throw storageError('SIGNED_URL_INVALID');
  }

  if (bucket && path) {
    const expectedPath = `/storage/v1/object/sign/${encodeURIComponent(
      bucket
    )}/${encodedObjectPath(path)}`;
    if (url.pathname !== expectedPath) {
      throw storageError('SIGNED_URL_INVALID');
    }
  }

  if (!String(url.searchParams.get('token') || '').trim()) {
    throw storageError('SIGNED_URL_INVALID');
  }

  return url.toString();
}

function qrPrefix(prefix) {
  const cleaned = String(prefix || 'qr')
    .split('/')
    .map(segment => segment.replace(/[^A-Za-z0-9_-]/g, ''))
    .filter(Boolean)
    .join('/');
  return cleaned || 'qr';
}

function createZaloImageStorageService({
  fetchImpl = globalThis.fetch,
  env = process.env,
  createId = randomUUID,
  now = Date.now,
  timeoutMs = 15000,
} = {}) {
  if (
    typeof fetchImpl !== 'function' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  )
    throw new TypeError(
      'Image storage requires a fetch function and positive timeout.'
    );

  function privateStorageConfig() {
    const base = required('SUPABASE_URL', env);
    let parsedBase;
    try {
      parsedBase = new URL(base);
    } catch {
      throw storageError('STORAGE_NOT_CONFIGURED');
    }
    if (
      parsedBase.protocol !== 'https:' ||
      parsedBase.username ||
      parsedBase.password ||
      parsedBase.search ||
      parsedBase.hash
    ) {
      throw storageError('STORAGE_NOT_CONFIGURED');
    }
    const key = required('SUPABASE_SERVICE_ROLE_KEY', env);
    const bucket = String(
      env.SUPABASE_QR_STORAGE_BUCKET || DEFAULT_QR_BUCKET
    ).trim();
    if (!QR_BUCKET_PATTERN.test(bucket)) {
      throw storageError('STORAGE_NOT_CONFIGURED');
    }
    return { base: base.replace(/\/+$/, ''), key, bucket };
  }

  async function readJsonBody(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  function isBucketNotFound(response, body) {
    if (response.status === 404) return true;
    if (response.status !== 400) return false;
    return (
      String(body?.statusCode) === '404' ||
      body?.code === 'NoSuchBucket' ||
      /bucket not found/i.test(String(body?.error || body?.message || ''))
    );
  }

  function isBucketAlreadyExists(response, body) {
    if (response.status === 409) return true;
    if (response.status !== 400) return false;
    return (
      String(body?.statusCode) === '409' ||
      /duplicate|already exists/i.test(
        String(body?.error || body?.message || body?.code || '')
      )
    );
  }

  async function readBucket(base, key, bucket, signal) {
    const response = await fetchImpl(
      `${base}/storage/v1/bucket/${encodeURIComponent(bucket)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, apikey: key },
        signal,
        redirect: 'error',
      }
    );
    return { response, body: await readJsonBody(response) };
  }

  async function ensurePrivateBucket({ base, key, bucket, signal }) {
    let probe = await readBucket(base, key, bucket, signal);

    if (isBucketNotFound(probe.response, probe.body)) {
      const created = await fetchImpl(`${base}/storage/v1/bucket`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: bucket,
          name: bucket,
          public: false,
          file_size_limit: MAX_ZALO_IMAGE_BYTES,
          allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
        }),
        signal,
        redirect: 'error',
      });
      if (created.ok) return;

      const createdBody = await readJsonBody(created);
      if (!isBucketAlreadyExists(created, createdBody)) {
        throw storageError('STORAGE_BUCKET_UNAVAILABLE');
      }

      // Another worker created it between the probe and the POST. Re-read and
      // enforce privacy rather than trusting the create response.
      probe = await readBucket(base, key, bucket, signal);
    }

    if (!probe.response.ok) throw storageError('STORAGE_BUCKET_UNAVAILABLE');
    if (!probe.body || probe.body.public !== false) {
      throw storageError('QR_BUCKET_NOT_PRIVATE');
    }
  }

  async function listPrivateObjects({ base, key, bucket, prefix, signal }) {
    const response = await fetchImpl(
      `${base}/storage/v1/object/list/${encodeURIComponent(bucket)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          prefix: `${prefix}/`,
          limit: 100,
          offset: 0,
          sortBy: { column: 'name', order: 'asc' },
        }),
        signal,
        redirect: 'error',
      }
    );
    if (!response.ok) return [];

    let rows;
    try {
      rows = await response.json();
    } catch {
      return [];
    }
    if (!Array.isArray(rows)) return [];

    return rows
      .map(row => {
        const name = row?.name;
        if (typeof name !== 'string' || !name) return null;
        const createdAt = Date.parse(row?.created_at || row?.createdAt || '');
        return {
          path: name.startsWith(`${prefix}/`) ? name : `${prefix}/${name}`,
          createdAt: Number.isFinite(createdAt) ? createdAt : null,
        };
      })
      .filter(Boolean);
  }

  async function deletePrivateObjects({ base, key, bucket, paths, signal }) {
    if (paths.length === 0) return;

    await fetchImpl(`${base}/storage/v1/object/${encodeURIComponent(bucket)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${key}`,
        apikey: key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prefixes: paths }),
      signal,
      redirect: 'error',
    });
  }

  async function withCleanupSignal(callback) {
    const controller = new AbortController();
    const cleanupTimeoutMs = Math.max(100, Math.min(timeoutMs, 2000));
    const timer = setTimeout(() => controller.abort(), cleanupTimeoutMs);

    try {
      return await callback(controller.signal);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async function cleanupExpiredPrefix({
    base,
    key,
    bucket,
    prefix,
    olderThanMs,
    excludePath,
    signal,
  }) {
    const objects = await listPrivateObjects({
      base,
      key,
      bucket,
      prefix,
      signal,
    });
    const currentTime = now();
    const paths = objects
      .filter(
        object =>
          object.path !== excludePath &&
          object.createdAt != null &&
          currentTime - object.createdAt >= olderThanMs
      )
      .map(object => object.path);

    await deletePrivateObjects({ base, key, bucket, paths, signal });
  }

  return Object.freeze({
    async uploadImage(payload) {
      const image = decodeImage(payload);
      const base = required('SUPABASE_URL', env);
      let parsedBase;
      try {
        parsedBase = new URL(base);
      } catch {
        throw storageError('STORAGE_NOT_CONFIGURED');
      }
      if (
        parsedBase.protocol !== 'https:' ||
        parsedBase.username ||
        parsedBase.password ||
        parsedBase.search ||
        parsedBase.hash
      )
        throw storageError('STORAGE_NOT_CONFIGURED');
      const key = required('SUPABASE_SERVICE_ROLE_KEY', env);
      const bucket = String(
        env.SUPABASE_ZALO_STORAGE_BUCKET || DEFAULT_BUCKET
      ).trim();
      const path = `announcements/${createId()}.${image.extension}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        const bucketResponse = await fetchImpl(
          `${base.replace(/\/+$/, '')}/storage/v1/bucket/${encodeURIComponent(bucket)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${key}`, apikey: key },
            signal: controller.signal,
            redirect: 'error',
          }
        );
        if (!bucketResponse.ok)
          throw storageError('STORAGE_BUCKET_UNAVAILABLE');
        const metadata = await bucketResponse.json();
        if (!metadata || metadata.public !== true)
          throw storageError('STORAGE_BUCKET_PRIVATE');
        response = await fetchImpl(
          `${base.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key}`,
              apikey: key,
              'Content-Type': image.contentType,
              'x-upsert': 'false',
            },
            body: image.buffer,
            signal: controller.signal,
            redirect: 'error',
          }
        );
      } catch (error) {
        if (
          ['STORAGE_BUCKET_UNAVAILABLE', 'STORAGE_BUCKET_PRIVATE'].includes(
            error.code
          )
        )
          throw error;
        throw storageError(
          'IMAGE_UPLOAD_FAILED',
          error.name === 'AbortError' ? 'Upload timed out' : 'Upload failed'
        );
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw storageError('IMAGE_UPLOAD_FAILED');
      return { photoUrl: objectUrl(base, bucket, path) };
    },

    async uploadPrivateImage(
      payload,
      { prefix = 'qr', expiresIn = DEFAULT_QR_URL_TTL_SECONDS } = {}
    ) {
      const image = decodeImage(payload);
      const ttl = Math.floor(Number(expiresIn));
      if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 3600) {
        throw new RangeError(
          'QR signed-URL lifetime must be between 1 and 3600 seconds.'
        );
      }

      const { base, key, bucket } = privateStorageConfig();
      const cleanPrefix = qrPrefix(prefix);
      const path = `${cleanPrefix}/${createId()}.${image.extension}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let uploaded = false;
      try {
        await ensurePrivateBucket({
          base,
          key,
          bucket,
          signal: controller.signal,
        });

        const upload = await fetchImpl(
          `${base}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedObjectPath(path)}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${key}`,
              apikey: key,
              'Content-Type': image.contentType,
              'x-upsert': 'false',
            },
            body: image.buffer,
            signal: controller.signal,
            redirect: 'error',
          }
        );
        if (!upload.ok) throw storageError('IMAGE_UPLOAD_FAILED');
        uploaded = true;

        try {
          const sign = await fetchImpl(
            `${base}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedObjectPath(path)}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${key}`,
                apikey: key,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ expiresIn: ttl }),
              signal: controller.signal,
              redirect: 'error',
            }
          );
          if (!sign.ok) throw storageError('SIGNED_URL_UNAVAILABLE');

          let signed = null;
          try {
            signed = await sign.json();
          } catch {
            signed = null;
          }
          const signedPath = signed?.signedURL || signed?.signedUrl;
          if (!signedPath) throw storageError('SIGNED_URL_UNAVAILABLE');

          const photoUrl = signedUrl(base, signedPath, { bucket, path });
          const graceMs = Math.max(QR_PRUNE_GRACE_MS, timeoutMs * 2);

          await withCleanupSignal(signal =>
            cleanupExpiredPrefix({
              base,
              key,
              bucket,
              prefix: cleanPrefix,
              olderThanMs: ttl * 1000 + graceMs,
              excludePath: path,
              signal,
            })
          );

          return {
            photoUrl,
            path,
            bucket,
            expiresAt: new Date(now() + ttl * 1000).toISOString(),
          };
        } catch (error) {
          if (uploaded) {
            await withCleanupSignal(signal =>
              deletePrivateObjects({
                base,
                key,
                bucket,
                paths: [path],
                signal,
              })
            );
          }
          throw error;
        }
      } catch (error) {
        if (error?.code) throw error;
        throw storageError(
          'IMAGE_UPLOAD_FAILED',
          error.name === 'AbortError' ? 'Upload timed out' : 'Upload failed'
        );
      } finally {
        clearTimeout(timer);
      }
    },
  });
}

module.exports = {
  MAX_ZALO_IMAGE_BYTES,
  createZaloImageStorageService,
  decodeImage,
};
