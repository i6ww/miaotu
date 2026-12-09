import { getServerSession } from 'next-auth';
import { NextRequest, NextResponse } from 'next/server';
import { authOptions } from '@/lib/auth';
import { uploadVideoReference, vividVideoSpec } from '@/lib/vivid-video';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!(await getServerSession(authOptions))?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { spec } = await vividVideoSpec(request.nextUrl.searchParams.get('modelId') || '');
    return NextResponse.json(spec);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const mime = request.headers.get('content-type') || '';
    const maxBytes = (mime.startsWith('video/') ? 200 : mime.startsWith('audio/') ? 50 : 15) * 1024 * 1024;
    const reader = request.body?.getReader();
    if (!reader) throw new Error('Missing file');
    let length = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) { await reader.cancel(); throw new Error('Reference file is too large'); }
      chunks.push(value);
    }
    const receipt = await uploadVideoReference(request.nextUrl.searchParams.get('modelId') || '', session.user.id, mime, Buffer.concat(chunks));
    return NextResponse.json({ receipt });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }
}
