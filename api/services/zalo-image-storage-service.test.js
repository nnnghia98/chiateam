const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createZaloImageStorageService,
  decodeImage,
} = require('./zalo-image-storage-service');

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test('zalo image storage validates type/signature and uploads a unique public object', async () => {
  const requests = [];
  const service = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example/',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    createId: () => 'image-id',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return options.method === 'GET'
        ? { ok: true, json: async () => ({ public: true }) }
        : { ok: true };
    },
  });
  const result = await service.uploadImage({
    dataBase64: png,
    contentType: 'image/png',
  });
  assert.equal(
    result.photoUrl,
    'https://supabase.example/storage/v1/object/public/zalo-announcements/announcements/image-id.png'
  );
  assert.equal(requests[1].options.headers['x-upsert'], 'false');
  assert.equal(requests[1].options.body.length, 8);
  assert.throws(
    () => decodeImage({ dataBase64: png, contentType: 'image/jpeg' }),
    { code: 'INVALID_IMAGE_DATA' }
  );
  assert.throws(
    () => decodeImage({ dataBase64: 'not-base64', contentType: 'image/png' }),
    { code: 'INVALID_IMAGE_DATA' }
  );
});

test('zalo image storage rejects missing/private buckets and provider failures', async t => {
  const env = {
    SUPABASE_URL: 'https://supabase.example',
    SUPABASE_SERVICE_ROLE_KEY: 'secret',
  };
  for (const [name, fetchImpl, code] of [
    [
      'missing bucket',
      async () => ({ ok: false }),
      'STORAGE_BUCKET_UNAVAILABLE',
    ],
    [
      'private bucket',
      async () => ({ ok: true, json: async () => ({ public: false }) }),
      'STORAGE_BUCKET_PRIVATE',
    ],
    [
      'provider failure',
      async (url, options) =>
        options.method === 'GET'
          ? { ok: true, json: async () => ({ public: true }) }
          : { ok: false },
      'IMAGE_UPLOAD_FAILED',
    ],
  ]) {
    await t.test(name, async () => {
      const service = createZaloImageStorageService({ env, fetchImpl });
      await assert.rejects(
        service.uploadImage({ dataBase64: png, contentType: 'image/png' }),
        { code }
      );
    });
  }
});

test('zalo image storage converts timeout and unexpected fetch errors to safe failures', async () => {
  const env = {
    SUPABASE_URL: 'https://supabase.example',
    SUPABASE_SERVICE_ROLE_KEY: 'secret',
  };
  const timeoutService = createZaloImageStorageService({
    env,
    timeoutMs: 1,
    fetchImpl: (_url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        );
      }),
  });
  await assert.rejects(
    timeoutService.uploadImage({ dataBase64: png, contentType: 'image/png' }),
    { code: 'IMAGE_UPLOAD_FAILED' }
  );
  const failedService = createZaloImageStorageService({
    env,
    fetchImpl: async () => {
      throw new Error('secret');
    },
  });
  await assert.rejects(
    failedService.uploadImage({ dataBase64: png, contentType: 'image/png' }),
    { code: 'IMAGE_UPLOAD_FAILED' }
  );
});

test('zalo image storage accepts a valid 5 MiB image and rejects decoded bytes above the limit', () => {
  const fiveMiB = Buffer.concat([
    pngBytes,
    Buffer.alloc(5 * 1024 * 1024 - pngBytes.length),
  ]);
  assert.equal(
    decodeImage({
      dataBase64: fiveMiB.toString('base64'),
      contentType: 'image/png',
    }).buffer.length,
    fiveMiB.length
  );
  const tooLarge = Buffer.concat([
    pngBytes,
    Buffer.alloc(5 * 1024 * 1024 - pngBytes.length + 1),
  ]);
  assert.throws(
    () =>
      decodeImage({
        dataBase64: tooLarge.toString('base64'),
        contentType: 'image/png',
      }),
    { code: 'IMAGE_TOO_LARGE' }
  );
});

test('private QR uploads use a private bucket, signed URL and prune expired objects', async () => {
  const requests = [];
  const service = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example/',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
      SUPABASE_QR_STORAGE_BUCKET: 'vietqr-payments',
    },
    createId: () => 'new-id',
    now: () => Date.parse('2027-01-01T00:00:00.000Z'),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/bucket/vietqr-payments') && options.method === 'GET') {
        return { ok: true, status: 200, json: async () => ({ public: false }) };
      }
      if (url.endsWith('/object/list/vietqr-payments')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { name: 'expired.png', created_at: '2026-12-31T23:50:00.000Z' },
            { name: 'past-grace.png', created_at: '2026-12-31T23:53:59.000Z' },
            { name: 'grace.png', created_at: '2026-12-31T23:54:30.000Z' },
            { name: 'valid.png', created_at: '2026-12-31T23:59:00.000Z' },
          ],
        };
      }
      if (options.method === 'DELETE') {
        return { ok: true, status: 200 };
      }
      if (url.includes('/object/sign/vietqr-payments/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            signedURL:
              '/object/sign/vietqr-payments/qr/p1/new-id.png?token=signed-token',
          }),
        };
      }
      if (
        options.method === 'POST' &&
        url.includes('/object/vietqr-payments/qr/p1/new-id.png')
      ) {
        return { ok: true, status: 200 };
      }
      throw new Error(`unexpected request ${options.method} ${url}`);
    },
  });

  const result = await service.uploadPrivateImage(
    { dataBase64: png, contentType: 'image/png' },
    { prefix: 'qr/p1', expiresIn: 300 }
  );

  assert.equal(
    result.photoUrl,
    'https://supabase.example/storage/v1/object/sign/vietqr-payments/qr/p1/new-id.png?token=signed-token'
  );
  assert.equal(result.bucket, 'vietqr-payments');
  assert.equal(result.path, 'qr/p1/new-id.png');
  assert.match(result.expiresAt, /^\d{4}-\d{2}-\d{2}T/);
  const deletion = requests.find(
    request => request.options.method === 'DELETE'
  );
  assert.deepEqual(JSON.parse(deletion.options.body), {
    prefixes: ['qr/p1/expired.png', 'qr/p1/past-grace.png'],
  });
  const signIndex = requests.findIndex(request =>
    request.url.includes('/object/sign/')
  );
  const deleteIndex = requests.findIndex(
    request => request.options.method === 'DELETE'
  );
  assert.ok(signIndex >= 0 && deleteIndex > signIndex);
});

test('private QR uploads reject a public bucket and signing failures clean up', async () => {
  const publicBucket = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ public: true }),
    }),
  });
  await assert.rejects(
    publicBucket.uploadPrivateImage({
      dataBase64: png,
      contentType: 'image/png',
    }),
    { code: 'QR_BUCKET_NOT_PRIVATE' }
  );

  const requests = [];
  const signingFailure = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    createId: () => 'new-id',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/bucket/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => ({ public: false }) };
      }
      if (url.endsWith('/object/list/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (options.method === 'DELETE') {
        return { ok: true, status: 200 };
      }
      if (url.includes('/object/sign/')) {
        return { ok: false, status: 400 };
      }
      if (options.method === 'POST') {
        return { ok: true, status: 200 };
      }
      throw new Error('unexpected request');
    },
  });

  await assert.rejects(
    signingFailure.uploadPrivateImage(
      { dataBase64: png, contentType: 'image/png' },
      { prefix: 'qr/p1' }
    ),
    { code: 'SIGNED_URL_UNAVAILABLE' }
  );
  const deletion = requests.find(
    request => request.options.method === 'DELETE'
  );
  assert.deepEqual(JSON.parse(deletion.options.body), {
    prefixes: ['qr/p1/new-id.png'],
  });
});

test('private QR uploads create a missing private bucket', async () => {
  const requests = [];
  const service = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    createId: () => 'new-id',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/bucket/vietqr-payments') && options.method === 'GET') {
        return { ok: false, status: 404 };
      }
      if (url.endsWith('/storage/v1/bucket') && options.method === 'POST') {
        return { ok: true, status: 200 };
      }
      if (url.endsWith('/object/list/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (url.includes('/object/sign/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            signedURL: '/object/sign/vietqr-payments/qr/p1/new-id.png?token=t',
          }),
        };
      }
      if (options.method === 'POST') return { ok: true, status: 200 };
      throw new Error('unexpected request');
    },
  });

  const result = await service.uploadPrivateImage(
    {
      dataBase64: png,
      contentType: 'image/png',
    },
    { prefix: 'qr/p1' }
  );
  assert.equal(result.bucket, 'vietqr-payments');
  const creation = requests.find(
    request =>
      request.url.endsWith('/storage/v1/bucket') &&
      request.options.method === 'POST'
  );
  assert.equal(JSON.parse(creation.options.body).public, false);
});

test('private QR uploads reject signed URLs with a wrong origin, path or token', async t => {
  const cases = [
    [
      'wrong origin',
      'https://evil.example/storage/v1/object/sign/vietqr-payments/qr/p1/new-id.png?token=t',
    ],
    [
      'wrong object path',
      '/object/sign/vietqr-payments/qr/p1/other.png?token=t',
    ],
    ['missing token', '/object/sign/vietqr-payments/qr/p1/new-id.png?foo=bar'],
  ];

  for (const [name, signedURL] of cases) {
    await t.test(name, async () => {
      const requests = [];
      const service = createZaloImageStorageService({
        env: {
          SUPABASE_URL: 'https://supabase.example',
          SUPABASE_SERVICE_ROLE_KEY: 'secret',
        },
        createId: () => 'new-id',
        fetchImpl: async (url, options) => {
          requests.push({ url, options });
          if (url.endsWith('/bucket/vietqr-payments')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ public: false }),
            };
          }
          if (url.endsWith('/object/list/vietqr-payments')) {
            return { ok: true, status: 200, json: async () => [] };
          }
          if (options.method === 'DELETE') {
            return { ok: true, status: 200 };
          }
          if (url.includes('/object/sign/')) {
            return { ok: true, status: 200, json: async () => ({ signedURL }) };
          }
          if (options.method === 'POST') return { ok: true, status: 200 };
          throw new Error('unexpected request');
        },
      });

      await assert.rejects(
        service.uploadPrivateImage(
          { dataBase64: png, contentType: 'image/png' },
          { prefix: 'qr/p1' }
        ),
        { code: 'SIGNED_URL_INVALID' }
      );
      const deletion = requests.find(
        request => request.options.method === 'DELETE'
      );
      assert.deepEqual(JSON.parse(deletion.options.body), {
        prefixes: ['qr/p1/new-id.png'],
      });
    });
  }
});

test('private QR uploads clean up when the signing request throws', async () => {
  const requests = [];
  const service = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    createId: () => 'new-id',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/bucket/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => ({ public: false }) };
      }
      if (url.endsWith('/object/list/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (options.method === 'DELETE') {
        return { ok: true, status: 200 };
      }
      if (url.includes('/object/sign/')) throw new Error('sign failed');
      if (options.method === 'POST') return { ok: true, status: 200 };
      throw new Error('unexpected request');
    },
  });

  await assert.rejects(
    service.uploadPrivateImage(
      { dataBase64: png, contentType: 'image/png' },
      { prefix: 'qr/p1' }
    ),
    { code: 'IMAGE_UPLOAD_FAILED' }
  );
  const deletion = requests.find(
    request => request.options.method === 'DELETE'
  );
  assert.deepEqual(JSON.parse(deletion.options.body), {
    prefixes: ['qr/p1/new-id.png'],
  });
});

test('private QR uploads clean up after a signing timeout', async () => {
  const requests = [];
  const service = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    createId: () => 'new-id',
    timeoutMs: 20,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/bucket/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => ({ public: false }) };
      }
      if (url.endsWith('/object/list/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (options.method === 'DELETE') {
        return { ok: true, status: 200 };
      }
      if (url.includes('/object/sign/')) {
        return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }
      if (options.method === 'POST') return { ok: true, status: 200 };
      throw new Error('unexpected request');
    },
  });

  await assert.rejects(
    service.uploadPrivateImage(
      { dataBase64: png, contentType: 'image/png' },
      { prefix: 'qr/p1' }
    ),
    { code: 'IMAGE_UPLOAD_FAILED' }
  );
  const deletion = requests.find(
    request => request.options.method === 'DELETE'
  );
  assert.deepEqual(JSON.parse(deletion.options.body), {
    prefixes: ['qr/p1/new-id.png'],
  });
});

test('private QR uploads treat a 400 bucket-not-found body as missing and create it', async () => {
  const requests = [];
  const service = createZaloImageStorageService({
    env: {
      SUPABASE_URL: 'https://supabase.example',
      SUPABASE_SERVICE_ROLE_KEY: 'secret',
    },
    createId: () => 'new-id',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/bucket/vietqr-payments') && options.method === 'GET') {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            statusCode: '404',
            error: 'Bucket not found',
            message: 'Bucket not found',
            code: 'NoSuchBucket',
          }),
        };
      }
      if (url.endsWith('/storage/v1/bucket') && options.method === 'POST') {
        return { ok: true, status: 200 };
      }
      if (url.endsWith('/object/list/vietqr-payments')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      if (url.includes('/object/sign/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            signedURL: '/object/sign/vietqr-payments/qr/p1/new-id.png?token=t',
          }),
        };
      }
      if (options.method === 'POST') return { ok: true, status: 200 };
      throw new Error('unexpected request');
    },
  });

  const result = await service.uploadPrivateImage(
    { dataBase64: png, contentType: 'image/png' },
    { prefix: 'qr/p1' }
  );

  assert.equal(result.bucket, 'vietqr-payments');
  const creation = requests.find(
    request =>
      request.url.endsWith('/storage/v1/bucket') &&
      request.options.method === 'POST'
  );
  assert.equal(JSON.parse(creation.options.body).public, false);
});

test('private QR bucket creation rechecks privacy after a concurrent create', async t => {
  async function runCase(publicValue) {
    let bucketReads = 0;
    const requests = [];
    const service = createZaloImageStorageService({
      env: {
        SUPABASE_URL: 'https://supabase.example',
        SUPABASE_SERVICE_ROLE_KEY: 'secret',
      },
      createId: () => 'new-id',
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        if (
          url.endsWith('/bucket/vietqr-payments') &&
          options.method === 'GET'
        ) {
          bucketReads += 1;
          if (bucketReads === 1) {
            return {
              ok: false,
              status: 400,
              json: async () => ({
                statusCode: '404',
                error: 'Bucket not found',
                code: 'NoSuchBucket',
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ public: publicValue }),
          };
        }
        if (url.endsWith('/storage/v1/bucket') && options.method === 'POST') {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              statusCode: '409',
              error: 'Duplicate',
              message: 'The resource already exists',
            }),
          };
        }
        if (url.endsWith('/object/list/vietqr-payments')) {
          return { ok: true, status: 200, json: async () => [] };
        }
        if (url.includes('/object/sign/')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              signedURL:
                '/object/sign/vietqr-payments/qr/p1/new-id.png?token=t',
            }),
          };
        }
        if (options.method === 'POST') return { ok: true, status: 200 };
        throw new Error('unexpected request');
      },
    });
    return {
      service,
      requests,
      getBucketReads: () => bucketReads,
    };
  }

  await t.test('private bucket is accepted', async () => {
    const { service, getBucketReads } = await runCase(false);
    const result = await service.uploadPrivateImage(
      { dataBase64: png, contentType: 'image/png' },
      { prefix: 'qr/p1' }
    );
    assert.equal(result.bucket, 'vietqr-payments');
    assert.equal(getBucketReads(), 2);
  });

  await t.test('public bucket is rejected after the race', async () => {
    const { service, getBucketReads } = await runCase(true);
    await assert.rejects(
      service.uploadPrivateImage(
        { dataBase64: png, contentType: 'image/png' },
        { prefix: 'qr/p1' }
      ),
      { code: 'QR_BUCKET_NOT_PRIVATE' }
    );
    assert.equal(getBucketReads(), 2);
  });
});
