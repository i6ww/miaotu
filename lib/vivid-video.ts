import { createHmac, timingSafeEqual } from 'node:crypto';
import { getVideoModelWithChannel } from './db';
import { detectAudioDurationSeconds, detectVideoDurationSeconds } from './audio-duration';
import { vividModels, uploadVividReference } from './vividai';
import { videoReferenceLimit, videoReferenceSeconds, videoReferenceTypes, type VideoReferenceKind, type VideoCapabilities } from './vivid-video-capabilities';

export async function vividVideoAccess(modelId: string) {
  const config = await getVideoModelWithChannel(modelId);
  if (!config || config.channel.type !== 'vividai' || !config.channel.enabled || !config.model.enabled) throw new Error('Video model unavailable');
  const { model, channel } = config;
  const access = { baseUrl: model.baseUrl || channel.baseUrl, apiKey: (model.apiKey || channel.apiKey || '').split(',')[0].trim() };
  if (!access.baseUrl || !access.apiKey) throw new Error('Missing VividAI video credentials');
  return { model, access };
}

export async function vividVideoSpec(modelId: string) {
  const { model, access } = await vividVideoAccess(modelId);
  const spec = (await vividModels(access, 'video')).find(entry => entry.id === model.apiModel);
  if (!spec) throw new Error('Video model missing from VividAI catalog');
  return { model, access, spec };
}

type Receipt = { user: string; model: string; key: string; kind: VideoReferenceKind; seconds: number; expires: number };

function signature(payload: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('Missing upload signing secret');
  return createHmac('sha256', secret).update('vivid-video-upload:' + payload).digest();
}

export async function uploadVideoReference(modelId: string, user: string, mime: string, bytes: Buffer) {
  const { access, spec } = await vividVideoSpec(modelId);
  const kind = (Object.keys(videoReferenceTypes) as VideoReferenceKind[]).find(k => videoReferenceTypes[k].includes(mime));
  if (!kind || !videoReferenceLimit(spec, kind)) throw new Error('Unsupported reference type');
  const seconds = kind === 'video' ? detectVideoDurationSeconds(bytes, mime) : kind === 'audio' ? detectAudioDurationSeconds(bytes, mime) : 0;
  const limit = videoReferenceSeconds(spec, kind);
  if (seconds === null || (kind !== 'image' && seconds <= 0) || (limit && seconds > limit)) throw new Error('Invalid reference duration');
  const key = await uploadVividReference(access, kind, mime, bytes, AbortSignal.timeout(120000), 'video');
  const receipt: Receipt = { user, model: modelId, key, kind, seconds, expires: Date.now() + 20 * 60000 };
  const payload = Buffer.from(JSON.stringify(receipt)).toString('base64url');
  return payload + '.' + signature(payload).toString('base64url');
}

export function verifyVideoReferences(tokens: unknown, model: string, user: string, spec: VideoCapabilities) {
  if (!Array.isArray(tokens) || tokens.length > spec.refImages + spec.refVideos + spec.refAudios) throw new Error('Invalid reference count');
  const counts = { image: 0, video: 0, audio: 0 }, seconds = { ...counts };
  return tokens.map(token => {
    if (typeof token !== 'string' || token.length > 8192) throw new Error('Invalid upload receipt');
    const [payload, mac] = token.split('.');
    const received = Buffer.from(mac || '', 'base64url'), expected = signature(payload);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new Error('Invalid upload signature');
    const ref: Receipt = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (ref.model !== model || ref.user !== user || ref.expires < Date.now()) throw new Error('Upload expired or does not belong to this model');
    const kind = ref.kind;
    counts[kind]++;
    seconds[kind] += ref.seconds;
    const limit = videoReferenceSeconds(spec, kind);
    if (counts[kind] > videoReferenceLimit(spec, kind) || (limit && seconds[kind] > limit)) throw new Error('Reference limit exceeded: ' + kind);
    return { kind, key: ref.key };
  });
}
