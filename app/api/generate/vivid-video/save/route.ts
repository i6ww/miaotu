import { getServerSession } from 'next-auth';
import { NextResponse } from 'next/server';
import { authOptions } from '@/lib/auth';
import { getGeneration, getUserById, settleVividVideoSave, VideoSettlementConflict, VideoSettlementInsufficientBalance } from '@/lib/db';
import { vividVideoAccess } from '@/lib/vivid-video';
import { vividJob } from '@/lib/vividai';
import { formatVividVideoError } from '@/lib/vivid-video-errors';
import { saveTemporaryVideo } from '@/lib/media-storage';

const active = new Set<string>();

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await request.json();
  const record = await getGeneration(id);
  if (!record || record.userId !== session.user.id || record.type !== 'sora-video') return NextResponse.json({ error: 'Video unavailable' }, { status: 404 });
  if (record.status === 'completed') return NextResponse.json({ success: true });
  const { vividJobId, vividStage, modelId } = record.params;
  if (!modelId || !vividJobId || vividStage !== 'saving' || record.status !== 'failed' || active.has(id)) {
    return NextResponse.json({ error: 'Video is not ready for a save retry' }, { status: 409 });
  }
  active.add(id);
  try {
    if (record.balanceRefunded && record.cost > 0) {
      const user = await getUserById(record.userId);
      if (!user || user.balance < record.cost) throw new VideoSettlementInsufficientBalance();
    }
    const { access } = await vividVideoAccess(modelId);
    const job = await vividJob(access, { jobId: vividJobId }, undefined, 'video');
    const url = await saveTemporaryVideo(id, job.url);
    await settleVividVideoSave(record, { status: 'completed', resultUrl: url });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof VideoSettlementConflict) {
      if ((await getGeneration(id))?.status === 'completed') return NextResponse.json({ success: true });
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof VideoSettlementInsufficientBalance) {
      return NextResponse.json({ error: '\u4f59\u989d\u4e0d\u8db3\uff0c\u91cd\u65b0\u4fdd\u5b58\u9700\u8981 ' + record.cost + ' \u79ef\u5206' }, { status: 402 });
    }
    return NextResponse.json({ error: formatVividVideoError(error) }, { status: 502 });
  } finally { active.delete(id); }
}
