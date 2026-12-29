import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { uploadService } from '../src/services/uploadService.js';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const content = 'file body';
const file = () => new File([content], 'a.txt', { type: 'text/plain' });
const sha256 = text => createHash('sha256').update(text).digest('hex');

// Answers the upload routes; `proof` decides what the proof route does.
async function upload(proof) {
    const calls = [];
    let inits = 0;
    globalThis.fetch = async (url, options = {}) => {
        const route = url.split('?')[0].replace('/api/upload/', '');
        calls.push(route);
        if (route === 'init') { inits += 1; return Response.json({ uploadId: `u${inits}`, exists: false, proof: { nonce: `n${inits}` } }); }
        if (route === 'proof') {
            assert.deepEqual(JSON.parse(options.body), { uploadId: 'u1', proof: sha256(`n1${content}`) });
            return proof();
        }
        if (route === 'complete') return Response.json({ fileId: `sent-${JSON.parse(options.body).uploadId}` });
        return Response.json({ success: true });
    };
    return { result: await uploadService.uploadFile(file(), 'me', () => {}), calls };
}

test('an accepted proof sends no chunks', async () => {
    const { result, calls } = await upload(() => Response.json({ fileId: 'instant' }));
    assert.equal(result.fileId, 'instant');
    assert.deepEqual(calls, ['init', 'proof']);
});

test('a refused or rate-limited proof uploads in the same session', async () => {
    for (const status of [409, 429]) {
        const { result, calls } = await upload(() => Response.json({ error: 'no' }, { status }));
        assert.equal(result.fileId, 'sent-u1');
        assert.deepEqual(calls, ['init', 'proof', 'chunk', 'complete']);
    }
});

test('a failed proof request starts a new upload so the send is not lost', async () => {
    for (const proof of [() => { throw new TypeError('network'); }, () => Response.json({}, { status: 503 })]) {
        const { result, calls } = await upload(proof);
        assert.equal(result.fileId, 'sent-u2');
        assert.deepEqual(calls, ['init', 'proof', 'init', 'chunk', 'complete']);
    }
});
