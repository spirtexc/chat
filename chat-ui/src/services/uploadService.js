import { authService } from './auth';

const CHUNK_SIZE = 1024 * 1024; // 1MB chunks

async function calculateHash(file) {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export const uploadService = {
    uploadFile: async (file, userId, onProgress) => {
        try {
            // 1. Calculate Hash
            const hash = await calculateHash(file);

            // 2. Init Upload
            const initRes = await fetch('/api/upload/init', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authService.getAuthHeaders() },
                body: JSON.stringify({
                    filename: file.name,
                    size: file.size,
                    mime: file.type,
                    hash,
                })
            });

            if (!initRes.ok) throw new Error("Failed to init upload");
            const { uploadId, exists, fileId } = await initRes.json();

            if (exists) {
                console.log("[UPLOAD] File exists, skipping upload.");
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
