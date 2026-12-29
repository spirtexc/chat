import { authService } from './auth.js';

const CHUNK_SIZE = 1024 * 1024; // 1MB chunks

async function sha256Hex(buffer) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function initUpload(file, hash) {
    const res = await fetch('/api/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authService.getAuthHeaders() },
        body: JSON.stringify({ filename: file.name, size: file.size, mime: file.type, hash })
    });
    if (!res.ok) throw new Error("Failed to init upload");
    return res.json();
}

// Instant upload: proves we hold the file so the server can skip the transfer.
// Returns the new file ID, or null when the file has to be sent; `lost` means
// the upload session can no longer be relied on.
async function tryProof(uploadId, nonce, buffer) {
    try {
        const prefix = new TextEncoder().encode(nonce);
        const data = new Uint8Array(prefix.length + buffer.byteLength);
        data.set(prefix);
        data.set(new Uint8Array(buffer), prefix.length);
        const res = await fetch('/api/upload/proof', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authService.getAuthHeaders() },
            body: JSON.stringify({ uploadId, proof: await sha256Hex(data) })
        });
        if (res.ok) return { fileId: (await res.json()).fileId };
        // Refused or rate limited: the same session still accepts chunks.
        return { fileId: null, lost: res.status !== 409 && res.status !== 429 };
    } catch {
        return { fileId: null, lost: true };
    }
}

export const uploadService = {
    uploadFile: async (file, userId, onProgress) => {
        try {
            // 1. Calculate Hash
            const buffer = await file.arrayBuffer();
            const hash = await sha256Hex(buffer);

            // 2. Init Upload
            let { uploadId, exists, fileId, proof } = await initUpload(file, hash);

            if (!exists && proof) {
                const result = await tryProof(uploadId, proof.nonce, buffer);
                if (result.fileId) { exists = true; fileId = result.fileId; }
                else if (result.lost) ({ uploadId, exists, fileId } = await initUpload(file, hash));
            }

            // An older server answers init itself with the existing file.
            if (exists) {
                onProgress(100);
                return { fileId, alreadyExists: true };
            }

            // 3. Upload Chunks
            const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            for (let i = 0; i < totalChunks; i++) {
                const start = i * CHUNK_SIZE;
                const end = Math.min(start + CHUNK_SIZE, file.size);
                const chunk = file.slice(start, end);

                const chunkRes = await fetch(`/api/upload/chunk?uploadId=${uploadId}&chunkIndex=${i}`, {
                    method: 'POST',
                    headers: authService.getAuthHeaders(),
                    body: chunk
                });

                if (!chunkRes.ok) throw new Error(`Failed to upload chunk ${i}`);

                const progress = Math.round(((i + 1) / totalChunks) * 100);
                onProgress(progress);
            }

            // 4. Complete
            const completeRes = await fetch('/api/upload/complete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authService.getAuthHeaders() },
                body: JSON.stringify({ uploadId })
            });

            if (!completeRes.ok) throw new Error("Failed to complete upload");
            const result = await completeRes.json();

            return { fileId: result.fileId, alreadyExists: false };

        } catch (error) {
            console.error("Upload error:", error);
            throw error;
        }
    }
};
