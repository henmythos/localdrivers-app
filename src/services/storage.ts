import { apiClient } from './apiClient';
import { authService } from './auth';

export interface StorageUploadResult {
  url: string;
  key: string;
  bucket: string;
  uploadedAt: string;
}

function blobToDataUrl(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read selected file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

export const storageService = {
  // Real authenticated upload via /api/upload -> Cloudflare R2
  async uploadFile(
    file: File | Blob,
    folder: 'driver-photos' | 'driver-documents' | 'verification'
  ): Promise<StorageUploadResult> {
    const dataUrl = await blobToDataUrl(file);
    const headers = await authService.getActorAuthHeaders();
    const res = await apiClient.post<{
      success: boolean;
      url?: string;
      key?: string;
      bucket?: string;
      uploadedAt?: string;
      error?: string;
    }>(
      '/api/upload',
      { dataUrl, folder },
      { headers, fallbackErrorMessage: 'Document upload failed. Please try again.' }
    );

    if (res.success && res.data?.url) {
      return {
        url: res.data.url,
        key: res.data.key || `${folder}/${Date.now()}.jpg`,
        bucket: res.data.bucket || 'localdrivers',
        uploadedAt: res.data.uploadedAt || new Date().toISOString(),
      };
    }

    throw new Error(res.error || res.data?.error || 'Failed to upload document to storage.');
  },
};
