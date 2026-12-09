import { setTimeout as delay } from 'node:timers/promises';
import { vividVideoErrorCode } from './vivid-video-errors';
import { fetchExternalBuffer } from './safe-fetch';
import { detectAudioDurationSeconds, detectVideoDurationSeconds } from './audio-duration';

type Kind = 'image' | 'video';
type ReferenceKind = Kind | 'audio';

export interface VividModel {
  id: string;
  kind: Kind;
  qualities: string[];
  durationMode?: string;
  durations: number[];
  refImages: number;
  refVideos: number;
  refAudios: number;
  refVideoSeconds: number;
  refAudioSeconds: number;
}

type Access = { baseUrl: string; apiKey: string };
type Generation = {
  kind: Kind;
  model: string;
  prompt: string;
  quality?: string;
  ratio: string;
  duration?: string;
  images?: { mimeType: string; data: string }[];
  videos?: string[];
  audios?: string[];
  onJob?: (id: string) => Promise<void>;
};

function endpoint(access: Access, path: string) {
  return access.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/' + path;
}

async function api(access: Access, path: string, signal: AbortSignal, body?: object) {
  const response = await fetch(endpoint(access, path), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + access.apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, signal, redirect: 'error', cache: 'no-store',
  });
  if (!response.ok) throw new VividHttpError(response.status, await response.text());
  return response;
}

class VividHttpError extends Error {
  constructor(readonly status: number, detail: string) { super('VividAI HTTP ' + status + ': ' + detail); }
}
class JobFailure extends Error {}

function checkVideoError(kind: Kind, payload: { code?: unknown; error?: unknown } | null) {
  if (kind === 'video' && (payload?.error || /^[1-9]\d{3}$/.test(String(payload?.code)))) {
    throw new JobFailure(JSON.stringify(payload));
  }
}

export async function vividModels(access: Access, kind: Kind): Promise<VividModel[]> {
  const response = await api(access, 'models', AbortSignal.timeout(30000));
  const rows = await response.json();
  checkVideoError(kind, rows);
  if (!Array.isArray(rows)) throw new Error('Invalid VividAI model catalog');
  return rows.filter(row => row?.kind === kind && typeof row.id === 'string').map(row => {
    const rule = row.duration;
    let durations: number[] = [];
    if (rule?.mode === 'options' && Array.isArray(rule.options)) {
      durations = rule.options.filter((n: number) => Number.isSafeInteger(n) && n > 0);
    } else if (rule?.mode === 'range' && Number.isSafeInteger(rule.min) && Number.isSafeInteger(rule.max)
      && rule.min > 0 && rule.max >= rule.min && rule.max - rule.min <= 3600) {
      durations = Array.from({ length: rule.max - rule.min + 1 }, (_, i) => rule.min + i);
    } else if (rule) throw new Error('Invalid VividAI duration rule for ' + row.id);
    return {
      id: row.id, kind, durations, durationMode: rule?.mode, qualities: Array.isArray(row.qualities) ? row.qualities : [],
      refImages: row.refImages || 0, refVideos: row.refVideos || 0, refAudios: row.refAudios || 0,
      refVideoSeconds: row.refVideoSeconds || 0, refAudioSeconds: row.refAudioSeconds || 0,
    };
  });
}

async function upload(access: Access, kind: ReferenceKind, mime: string, bytes: Buffer, signal: AbortSignal, generationKind: Kind = 'image') {
  const ticket = await (await api(access, 'uploads', signal, { kind, mime })).json();
  checkVideoError(generationKind, ticket);
  if (!ticket.key || new URL(ticket.url).protocol !== 'https:') throw new Error('Invalid VividAI upload ticket');
  const response = await fetch(ticket.url, {
    method: 'PUT', headers: { 'Content-Type': mime }, body: new Uint8Array(bytes), signal, redirect: 'error',
  });
  if (!response.ok) throw new VividHttpError(response.status, await response.text());
  return ticket.key as string;
}

async function* lines(response: Response) {
  if (!response.body) throw new Error('Empty VividAI response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const parts = pending.split('\n');
      pending = parts.pop() || '';
      for (const line of parts) if (line.trim()) yield JSON.parse(line);
      if (done) break;
    }
    if (pending.trim()) yield JSON.parse(pending);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function vividJob(access: Access, body: object, onJob?: Generation['onJob'], kind: Kind = 'image') {
  const signal = AbortSignal.timeout(20 * 60_000);
  let jobId = '';
  while (true) {
    signal.throwIfAborted();
    try {
      const response = await api(access, 'generate', signal, jobId ? { jobId } : body);
      for await (const event of lines(response)) {
        if (!jobId && typeof event.jobId === 'string' && event.jobId) {
          jobId = event.jobId;
          try {
            await onJob?.(jobId);
          } catch (error) {
            throw new JobFailure('Could not record VividAI job ' + jobId + ': ' + String(error));
          }
        }
        checkVideoError(kind, event);
        if (event.error || event.status === 'failed') {
          throw new JobFailure(typeof event.error === 'string' ? event.error : JSON.stringify(event));
        }
        if (event.status === 'succeeded') {
          if (!jobId || typeof event.result !== 'string' || !event.result) throw new JobFailure('Invalid VividAI result');
          return { jobId, url: event.result };
        }
      }
      if (!jobId) throw new Error('VividAI stream ended before jobId');
    } catch (error) {
      if (!jobId || error instanceof JobFailure || (error instanceof VividHttpError &&
        ((kind === 'video' && vividVideoErrorCode(error.message)) ||
        (error.status < 500 && error.status !== 429 && error.status !== 408)))) throw error;
    }
    await delay(1500, undefined, { signal });
  }
}

export async function generateVivid(access: Access, input: Generation) {
  const model = (await vividModels(access, input.kind)).find(item => item.id === input.model);
  if (!model) throw new Error('Unknown VividAI model: ' + input.model);
  const quality = input.quality || model.qualities[0];
  if (quality && !model.qualities.includes(quality)) throw new Error('Unsupported VividAI quality: ' + quality);
  const ratios = input.kind === 'image' ? ['1:1','3:2','2:3','3:4','4:3','16:9','9:16','21:9'] : ['16:9','9:16'];
  if (!ratios.includes(input.ratio)) throw new Error('Unsupported VividAI ratio: ' + input.ratio);
  const duration = model.durations.length ? Number((input.duration || String(model.durations[0])).replace(/s$/, '')) : undefined;
  if (duration !== undefined && !model.durations.includes(duration)) throw new Error('Unsupported VividAI duration: ' + duration);
  const images = input.images || [], videos = input.videos || [], audios = input.audios || [];
  if (images.length > model.refImages || videos.length > model.refVideos || audios.length > model.refAudios) {
    throw new Error('VividAI reference count exceeds the model limit');
  }
  const signal = AbortSignal.timeout(5 * 60_000);
  const refs: string[] = [];
  for (const image of images) {
    if (!image.mimeType.startsWith('image/')) throw new Error('Invalid reference image MIME type');
    refs.push(await upload(access, 'image', image.mimeType, Buffer.from(image.data.replace(/^data:[^,]+;base64,/i, ''), 'base64'), signal));
  }
  for (const kind of ['video','audio'] as const) {
    const limit = kind === 'video' ? model.refVideoSeconds : model.refAudioSeconds;
    let total = 0;
    for (const url of kind === 'video' ? videos : audios) {
      const { buffer, contentType } = await fetchExternalBuffer(url, { maxBytes: 128 * 1024 * 1024, timeoutMs: 60000 });
      const mime = contentType.split(';')[0].trim().toLowerCase();
      if (kind === 'audio' && !['audio/wav','audio/x-wav','audio/mp4','audio/x-m4a'].includes(mime)) throw new Error('VividAI requires WAV or M4A audio');
      if (kind === 'video' && !mime.startsWith('video/')) throw new Error('Invalid reference video MIME type');
      if (limit) {
        const seconds = (kind === 'video' ? detectVideoDurationSeconds : detectAudioDurationSeconds)(buffer, mime, url);
        total += seconds || 0;
        if (!seconds || total > limit) throw new Error('Invalid VividAI reference ' + kind + ' duration (limit ' + limit + 's)');
      }
      refs.push(await upload(access, kind, mime, buffer, signal));
    }
  }
  return vividJob(access, { model: model.id, prompt: input.prompt, quality, ratio: input.ratio, duration, refs }, input.onJob, input.kind);
}

export async function vividImageData(url: string) {
  const { buffer, contentType } = await fetchExternalBuffer(url, { maxBytes: 32 * 1024 * 1024, timeoutMs: 120000 });
  const type = contentType.split(';')[0];
  const mime = type === 'application/octet-stream' ? 'image/png' : type;
  if (!mime.startsWith('image/')) throw new Error('Invalid VividAI image MIME type: ' + mime);
  return 'data:' + mime + ';base64,' + buffer.toString('base64');
}

export { upload as uploadVividReference };
