const reasons: Record<string, string> = {
  '4011': '视频渠道授权失败，请联系管理员检查渠道 API Key。',
  '4001': '视频参数或素材校验失败，请按原始提示检查模型、提示词、画质、比例、时长和参考素材。',
  '4002': '视频渠道的上游积分不足，请联系管理员处理。',
  '4293': '视频渠道同时运行的任务已达上限，请等现有任务完成后再试。',
  '4296': '当前服务无法处理这组参考素材，请减少素材数量或缩短参考音视频的总时长后再试。',
  '5001': '上游视频服务暂时异常，请稍后重试。',
};

function textCode(value: unknown) {
  return typeof value === 'string' ? value.trim().match(/^(?:\[|(?:error\s+)?code\s*[:=]?\s*)?(\d{4})\b/i)?.[1] : undefined;
}

export function vividVideoErrorCode(original: string): string | undefined {
  const detail = original.replace(/^VividAI HTTP \d+:\s*/, '').trim();
  let code: unknown;
  try {
    const data = JSON.parse(detail);
    code = data?.error?.code ?? data?.code ?? textCode(data?.error) ?? textCode(data?.msg) ?? textCode(data);
  } catch { /* Some job failures are returned as plain text. */ }
  code ??= textCode(detail);
  return Object.prototype.hasOwnProperty.call(reasons, String(code)) ? String(code) : undefined;
}

export function formatVividVideoError(error: unknown): string {
  const original = error instanceof Error ? error.message : typeof error === 'object' ? JSON.stringify(error) : String(error);
  const code = vividVideoErrorCode(original);
  return code ? `VividAI [${code}] ${reasons[code]}\n${original}` : original;
}

export function vividVideoErrorReason(message: string) {
  const code = message.match(/^VividAI \[(\d{4})\]/)?.[1];
  return code && reasons[code];
}
