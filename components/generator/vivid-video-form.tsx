'use client';
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ImagePlus, Loader2, Sparkles } from 'lucide-react';
import { CustomSelect } from '@/components/ui/select-custom';
import type { SafeVideoModel } from '@/types';
import { videoReferenceLimit, videoReferenceMime, videoReferenceSeconds, videoReferenceTypes, type VideoCapabilities, type VideoReferenceKind } from '@/lib/vivid-video-capabilities';
import { formatVividVideoError } from '@/lib/vivid-video-errors';
import { labelReferences, promptMentions, removeReference, vividPromptLengthIssue, vividReferenceIssue } from '@/lib/vivid-video-mentions';

type Asset = { file: File; url: string; kind: VideoReferenceKind; mime: string; seconds?: number };
const kinds: VideoReferenceKind[] = ['image', 'video', 'audio'];
const labels = { image: '图片', video: '视频', audio: '音频' };
const control = 'rounded-lg border border-border/70 bg-background px-3 py-2 text-sm';

function assetIssue(assets: Asset[], spec: VideoCapabilities) {
  for (const kind of kinds) {
    let count = 0, total = 0;
    for (const asset of assets.filter(item => item.kind === kind)) {
      if (++count > videoReferenceLimit(spec, kind)) return asset.file.name + '：超过当前模型的' + labels[kind] + '数量上限';
      if (kind !== 'image' && asset.seconds === undefined) return asset.file.name + '：正在读取时长';
      if (kind !== 'image' && !asset.seconds) return asset.file.name + '：无法读取素材时长';
      total += asset.seconds || 0;
      const limit = videoReferenceSeconds(spec, kind);
      if (limit && total > limit) return asset.file.name + '：' + labels[kind] + '累计时长超出 ' + (total - limit).toFixed(2) + ' 秒';
    }
  }
  return '';
}

export function VividVideoForm({ model, modelPicker, prompt, setPrompt, onSubmitted }: {
  model?: SafeVideoModel; modelPicker: ReactNode; prompt: string; setPrompt: (value: string) => void;
  onSubmitted: (id: string, prompt: string, model: SafeVideoModel) => void;
}) {
  const [catalog, setCatalog] = useState<{id: string; spec: VideoCapabilities}>();
  const [assets, setAssets] = useState<Asset[]>([]);
  const urls = useRef(new Set<string>());
  const [quality, setQuality] = useState('');
  const [duration, setDuration] = useState('');
  const [ratio, setRatio] = useState('landscape');
  const [error, setError] = useState('');
  const [stage, setStage] = useState('');
  const [reload, setReload] = useState(0);
  const lock = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ start: number; end: number; query: string }>();
  const [activeOption, setActiveOption] = useState(0);
  const [dragging, setDragging] = useState(false);
  const spec = catalog?.id === model?.id ? catalog?.spec : undefined;
  const modelId = model?.id;
  const defaultDuration = model?.defaultDuration;
  const defaultRatio = model?.defaultAspectRatio;
  useEffect(() => {
    if (!modelId) return;
    const abort = new AbortController();
    setCatalog(undefined);
    setError('');
    fetch('/api/generate/vivid-video/references?modelId=' + encodeURIComponent(modelId), { signal: abort.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(formatVividVideoError(data.error));
        if (abort.signal.aborted) return;
        setCatalog({ id: modelId, spec: data });
        setQuality(previous => data.qualities.includes(previous) ? previous : data.qualities[0] || '');
        setDuration(defaultDuration || 'default');
        setRatio(defaultRatio || 'landscape');
      }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [modelId, defaultDuration, defaultRatio, reload]);
  useEffect(() => {
    const registry = urls.current;
    return () => registry.forEach(url => URL.revokeObjectURL(url));
  }, []);
  if (!model) return null;

  const prices = model.durations.filter(item => !spec?.durations.length || spec.durations.includes(Number(item.value.replace(/s$/, ''))));
  const chosen = prices.find(item => item.value === duration) || prices[0];
  const references = labelReferences(assets);
  const issue = vividPromptLengthIssue(prompt) || vividReferenceIssue(prompt, references) || (spec ? assetIssue(assets, spec) : '');
  const options = mention ? references.filter(({ token, alias, asset }) =>
    [token, alias, asset.file.name].some(value => value.toLowerCase().includes(mention.query.toLowerCase()))) : [];
  const selected = Math.min(activeOption, options.length - 1);
  function updateMention(input: HTMLTextAreaElement) {
    const end = input.selectionEnd;
    const match = input.selectionStart === end && input.value.slice(0, end).match(/@([^\s@]*)$/);
    setMention(match && !promptMentions(match[0]).length ? { start: end - match[0].length, end, query: match[1] } : undefined);
    setActiveOption(0);
  }
  function insertMention(token: string) {
    if (!mention) return;
    const caret = mention.start + token.length + 1;
    setPrompt(prompt.slice(0, mention.start) + token + ' ' + prompt.slice(mention.end));
    setMention(undefined);
    requestAnimationFrame(() => { editor.current?.focus(); editor.current?.setSelectionRange(caret, caret); });
  }
  function removeAsset(asset: Asset) {
    const result = removeReference(assets, asset, prompt);
    if (result.prompt === undefined) { setError('请先从提示词中删除 ' + result.blocked); return; }
    setPrompt(result.prompt);
    setMention(undefined);
    setError('');
    setAssets(old => old.filter(item => item !== asset));
    URL.revokeObjectURL(asset.url);
    urls.current.delete(asset.url);
  }
  const accept = spec ? kinds.filter(kind => videoReferenceLimit(spec, kind)).flatMap(kind => videoReferenceTypes[kind]).join(',') : '';
  function addFiles(files: FileList) {
    if (!spec || lock.current) return;
    setError('');
    const added: Asset[] = [];
    for (const file of Array.from(files)) {
      const mime = videoReferenceMime(file.type, file.name);
      const kind = kinds.find(k => videoReferenceTypes[k].includes(mime));
      if (!kind || !videoReferenceLimit(spec, kind)) { setError(file.name + '：当前模型不支持此格式'); continue; }
      if (file.size > ({image:15, audio:50, video:200}[kind]) * 1024 * 1024) { setError(file.name + '：文件过大'); continue; }
      const url = URL.createObjectURL(file);
      urls.current.add(url);
      added.push({ file, url, kind, mime });
    }
    setAssets(old => [...old, ...added]);
  }
  function metadata(url: string, seconds: number) {
    setAssets(old => old.map(asset => asset.url === url ? { ...asset, seconds: Number.isFinite(seconds) ? seconds : 0 } : asset));
  }
  async function submit() {
    if (lock.current || !model || !spec || !chosen || issue || !prompt.trim()) return;
    lock.current = true;
    setError('');
    try {
      const receipts: string[] = [];
      for (const asset of assets) {
        setStage('上传素材 ' + (receipts.length + 1) + '/' + assets.length);
        const response = await fetch('/api/generate/vivid-video/references?modelId=' + encodeURIComponent(model.id), {
          method: 'POST', headers: { 'Content-Type': asset.mime }, body: asset.file,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(asset.file.name + '：' + formatVividVideoError(data.error));
        receipts.push(data.receipt);
      }
      setStage('提交中');
      const response = await fetch('/api/generate/sora', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: model.apiModel, modelId: model.id, prompt, aspectRatio: ratio,
          duration: chosen.value, vividQuality: quality, vividReceipts: receipts }) });
      const data = await response.json();
      if (!response.ok) throw new Error(formatVividVideoError(data.error));
      onSubmitted(data.data.id, prompt, model);
    } catch(e) { setError(e instanceof Error ? e.message : '提交失败'); }
    finally { lock.current = false; setStage(''); }
  }
  return <fieldset disabled={Boolean(stage)} className="space-y-3 p-4">
    {modelPicker}
    <div className="flex items-start gap-3">
      {accept && <button type="button" aria-label="选择参考素材"
        className={'flex h-20 w-24 shrink-0 flex-col items-center justify-center rounded-lg border-2 border-dashed transition-colors focus-visible:ring-2 focus-visible:ring-ring ' +
          (dragging ? 'border-sky-500 bg-sky-500/10' : 'border-border/70 hover:border-border hover:bg-card/60')}
        onClick={() => picker.current?.click()}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
        <ImagePlus aria-hidden className="pointer-events-none mb-1 h-5 w-5 text-foreground/50" />
        <span className="pointer-events-none text-xs text-foreground/70">参考素材</span>
        <span className="pointer-events-none text-[10px] text-foreground/50">点击 / 拖入</span>
      </button>}
      <input hidden type="file" multiple ref={picker} accept={accept} onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
      <div className="relative min-w-0 flex-1">
        <textarea ref={editor} aria-label="视频提示词" rows={3} className={control + ' block min-h-20 w-full resize-y'} value={prompt}
          aria-controls={options.length ? 'vivid-mentions' : undefined}
          aria-activedescendant={options.length ? 'vivid-option-' + selected : undefined}
          onChange={e => { setPrompt(e.target.value); setError(''); updateMention(e.currentTarget); }}
          onSelect={e => updateMention(e.currentTarget)} onBlur={() => setMention(undefined)}
          onKeyDown={e => {
            if (!options.length || e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') { e.preventDefault(); setMention(undefined); }
            if (e.key === 'Enter') { e.preventDefault(); insertMention(options[selected].token); }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const next = (selected + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
              setActiveOption(next);
              document.getElementById('vivid-option-' + next)?.scrollIntoView({ block: 'nearest' });
            }
          }} placeholder="描述主体、动作和镜头，输入 @ 引用参考素材" />
        {options.length > 0 && <div id="vivid-mentions" role="listbox" aria-label="参考素材" className="absolute z-20 mt-1 max-h-52 w-full overflow-auto rounded-lg border bg-card p-1 shadow-lg">
          {options.map(({ asset, token }, index) => <button type="button" key={asset.url} role="option" id={'vivid-option-' + index}
            aria-selected={index === selected} tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => insertMention(token)}
            className={'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted ' + (selected === index ? 'bg-muted' : '')}>
            {asset.kind === 'image' && <img alt="" className="h-8 w-8 rounded object-cover" src={asset.url} />}
            <span className="shrink-0">{token}</span><span className="truncate text-foreground/60">{asset.file.name}</span>
          </button>)}
        </div>}
      </div>
    </div>
    {spec && (accept || assets.length > 0) && <section className="space-y-2">
      <div className="flex flex-wrap gap-3 text-xs text-foreground/70">{kinds.filter(k => videoReferenceLimit(spec,k) > 0).map(kind => {
        const group = assets.filter(item => item.kind === kind), limit = videoReferenceSeconds(spec,kind);
        return <span key={kind}>{labels[kind]} {group.length}/{videoReferenceLimit(spec,kind)}{limit ? ' · ' + Number(group.reduce((n,item) => n + (item.seconds || 0), 0).toFixed(2)) + '/' + limit + ' 秒' : ''}</span>;
      })}</div>
      <div className="flex flex-wrap gap-2 max-h-40 overflow-auto">{references.map(({ asset, token }) => <div key={asset.url} className="w-44 rounded border p-2 text-xs">
        {asset.kind === 'image' ? <img className="h-16 object-contain" alt={asset.file.name} src={asset.url} /> :
          asset.kind === 'audio' ? <audio controls preload="metadata" className="w-full" src={asset.url} onLoadedMetadata={e => metadata(asset.url,e.currentTarget.duration)} onError={() => metadata(asset.url,0)} /> :
          <video controls preload="metadata" className="h-20 w-full" src={asset.url} onLoadedMetadata={e => metadata(asset.url,e.currentTarget.duration)} onError={() => metadata(asset.url,0)} />}
        <div className="font-medium">{token}</div><div className="truncate">{asset.file.name}</div>
        <button type="button"
          className="mt-1 rounded-md bg-red-700 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-red-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500"
          onClick={() => removeAsset(asset)}>
          移除
        </button>
      </div>)}</div>
    </section>}
    <div className="flex flex-col gap-4 border-t border-border/60 pt-4 lg:flex-row lg:items-end">
      <div className="grid w-full grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:flex-wrap sm:gap-5 lg:flex-1">
        {spec && spec.qualities.length > 0 && <div className="min-w-0 sm:w-32">
          <div className="mb-1.5 text-xs font-medium text-foreground/60">画质</div>
          <CustomSelect value={quality} onValueChange={setQuality}
            options={spec.qualities.map(value => ({ value, label: value }))} placeholder="选择画质" disabled={Boolean(stage)} />
        </div>}
        <div className="min-w-0 sm:w-40">
          <div className="mb-1.5 text-xs font-medium text-foreground/60">画面比例</div>
          <CustomSelect value={ratio} onValueChange={setRatio}
            options={[{ value: 'landscape', label: '横屏 16:9' }, { value: 'portrait', label: '竖屏 9:16' }]} disabled={Boolean(stage)} />
        </div>
        {spec && spec.durations.length > 0 && chosen && <div className="min-w-0 sm:w-36">
          <div className="mb-1.5 text-xs font-medium text-foreground/60">视频时长</div>
          <CustomSelect value={chosen.value} onValueChange={setDuration}
            options={prices.map(item => ({ value: item.value, label: item.label }))} disabled={Boolean(stage)} />
        </div>}
      </div>
      <button type="button" className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-700 to-emerald-700 px-6 text-sm font-semibold text-white shadow-md transition-shadow enabled:hover:shadow-lg focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:saturate-50 disabled:opacity-75 sm:ml-auto sm:w-auto"
        disabled={Boolean(stage) || !spec || !chosen || !prompt.trim() || Boolean(issue)} onClick={submit}>
        {stage ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Sparkles aria-hidden className="h-4 w-4" />}
        {stage || ('生成视频 · ' + (chosen?.cost ?? '—') + ' 积分')}
      </button>
    </div>
    {(issue || error) && <p role="alert" className="text-sm text-red-800 dark:text-red-400">{error || issue} {!spec && <button onClick={() => setReload(n => n+1)}>重新读取模型</button>}</p>}
  </fieldset>;
}
