export type VideoReferenceKind = 'image' | 'video' | 'audio';

export interface VideoCapabilities {
  qualities: string[];
  durations: number[];
  durationMode?: string;
  refImages: number;
  refVideos: number;
  refAudios: number;
  refVideoSeconds?: number;
  refAudioSeconds?: number;
}

export const videoReferenceTypes = {
  image: ['image/png', 'image/jpeg', 'image/webp'],
  video: ['video/mp4', 'video/webm', 'video/quicktime'],
  audio: ['audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/m4a'],
};

export function videoReferenceLimit(model: VideoCapabilities, kind: VideoReferenceKind) {
  return { image: model.refImages, video: model.refVideos, audio: model.refAudios }[kind];
}

export function videoReferenceSeconds(model: VideoCapabilities, kind: VideoReferenceKind) {
  return kind === 'video' ? model.refVideoSeconds : kind === 'audio' ? model.refAudioSeconds : undefined;
}

export function videoReferenceMime(mime: string, filename: string) {
  if (mime === 'audio/x-m4a') return 'audio/m4a';
  if (mime === 'audio/wave') return 'audio/wav';
  if (mime) return mime;
  const suffix = filename.split('.').pop()?.toLowerCase() || '';
  const types: Record<string,string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', wav: 'audio/wav', m4a: 'audio/m4a' };
  return types[suffix] || '';
}
