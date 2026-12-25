// End-to-end Cloudinary upload test against the local backend.
// Mimics exactly what directCloudinaryUpload does in the browser:
// POST /uploads/sign -> multipart POST to Cloudinary -> POST /uploads/finalize
const fs = require('fs');
const path = require('path');
const API = 'http://localhost:5000/api';
const TOKEN = process.argv[2];

const testFile = async (filePath, resourceType, finWidth = null, finHeight = null) => {
  const file = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);

  const signRes = await fetch(`${API}/uploads/sign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ resourceType }),
  });
  const signData = await signRes.json();
  if (!signRes.ok) throw new Error(`sign failed ${signRes.status}: ${JSON.stringify(signData)}`);
  const { upload } = signData;
  console.log(`[${resourceType}] sign ok -> ${upload.uploadUrl}`);

  const form = new FormData();
  form.append('file', new Blob([file]), fileName);
  for (const [k, v] of Object.entries(upload.params)) form.append(k, String(v));

  const upRes = await fetch(upload.uploadUrl, { method: 'POST', body: form });
  const upData = await upRes.json();
  if (!upRes.ok) throw new Error(`cloudinary upload failed ${upRes.status}: ${JSON.stringify(upData).slice(0, 300)}`);
  console.log(`[${resourceType}] cloudinary ok -> public_id=${upData.public_id} bytes=${upData.bytes}`);

  const finRes = await fetch(`${API}/uploads/finalize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({
      publicId: upData.public_id,
      resourceType,
      duration: resourceType === 'video' ? 2 : null,
      width: finWidth,
      height: finHeight,
    }),
  });
  const finData = await finRes.json();
  if (!finRes.ok) throw new Error(`finalize failed ${finRes.status}: ${JSON.stringify(finData)}`);
  console.log(`[${resourceType}] finalize ok`);
  console.log(`  mediaUrl:    ${finData.mediaUrl}`);
  console.log(`  thumbnailUrl:${finData.thumbnailUrl}`);
  console.log(`  duration=${finData.duration} ${finData.width}x${finData.height}`);

  // verify delivery URLs actually serve
  for (const [label, url] of [['media', finData.mediaUrl], ['thumb', finData.thumbnailUrl]]) {
    if (!url) continue;
    const r = await fetch(url, { method: 'GET' });
    console.log(`  ${label} fetch: HTTP ${r.status}, ${r.headers.get('content-type')}`);
  }
};

(async () => {
  await testFile('scripts/tmp-test/test-video.mp4', 'video', 640, 360);
  await testFile('scripts/tmp-test/test-image.png', 'image');
})().catch((e) => { console.error('TEST FAILED:', e.message, e.cause ? `(${e.cause.code || ''} ${e.cause.message || ''})` : ''); process.exit(1); });
