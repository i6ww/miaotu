import type { VideoReferenceKind } from './vivid-video-capabilities';

const prefixes = { image: '\u53c2\u8003\u56fe', video: '\u53c2\u8003\u89c6\u9891', audio: '\u53c2\u8003\u97f3\u9891' };
const pattern = /@(?:\u53c2\u8003(?:\u56fe|\u89c6\u9891|\u97f3\u9891)|image|video|audio)\d+/g;

export function promptMentions(prompt: string): string[] {
  return prompt.match(pattern) ?? [];
}

const maxPromptCodePoints = 5000;

export function vividPromptLengthIssue(prompt: string): string {
  const length = Array.from(prompt.trim()).length;
  return length > maxPromptCodePoints
    ? '\u63d0\u793a\u8bcd\u6700\u591a ' + maxPromptCodePoints + ' \u4e2a\u5b57\u7b26\uff0c\u5f53\u524d ' + length + ' \u4e2a\u3002'
    : '';
}

export function vividReferenceIssue(prompt: string, references: { token: string; alias: string }[]): string {
  const valid = new Set(references.flatMap(({ token, alias }) => [token, alias]));
  const missing = promptMentions(prompt).find(token => !valid.has(token));
  return missing ? '\u8bf7\u6dfb\u52a0\u5bf9\u5e94\u7d20\u6750\u6216\u5220\u9664\u5f15\u7528 ' + missing : '';
}

export function labelReferences<T extends { kind: VideoReferenceKind }>(assets: T[]) {
  const counts = { image: 0, video: 0, audio: 0 };
  return assets.map(asset => {
    const index = ++counts[asset.kind];
    return { asset, token: '@' + prefixes[asset.kind] + index, alias: '@' + asset.kind + index };
  });
}

export function removeReference<T extends { kind: VideoReferenceKind }>(assets: T[], removed: T, prompt: string) {
  const before = labelReferences(assets);
  const after = labelReferences(assets.filter(asset => asset !== removed));
  const replacements = new Map<string, string>();
  const used = new Set(promptMentions(prompt));
  for (const entry of before) {
    const next = after.find(item => item.asset === entry.asset);
    if (!next) {
      if (used.has(entry.token) || used.has(entry.alias)) return { blocked: entry.token };
    } else {
      replacements.set(entry.token, next.token);
      replacements.set(entry.alias, next.alias);
    }
  }
  return { prompt: prompt.replace(pattern, token => replacements.get(token) ?? token) };
}
